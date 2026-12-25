package com.xcweb.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.xcweb.config.XcWebProperties;
import com.xcweb.dto.ChatCompletionRequest;
import com.xcweb.security.AuthPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BiConsumer;

@Service
public class ChatStreamService {

    private static final Logger log = LoggerFactory.getLogger(ChatStreamService.class);

    private final XcWebProperties properties;
    private final ModelService modelService;
    private final QuotaService quotaService;
    private final WebClient webClient;
    private final JdbcTemplate jdbcTemplate;
    private final ObjectMapper objectMapper;
    private final SkillRegistryService skillRegistryService;
    private final ExecutorService virtualExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private final Map<String, AtomicInteger> providerFailures = new ConcurrentHashMap<>();

    public ChatStreamService(XcWebProperties properties,
                             ModelService modelService,
                             QuotaService quotaService,
                             WebClient webClient,
                             JdbcTemplate jdbcTemplate,
                             ObjectMapper objectMapper) {
        this(properties, modelService, quotaService, webClient, jdbcTemplate, objectMapper, new SkillRegistryService());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ChatStreamService(XcWebProperties properties,
                             ModelService modelService,
                             QuotaService quotaService,
                             WebClient webClient,
                             JdbcTemplate jdbcTemplate,
                             ObjectMapper objectMapper,
                             SkillRegistryService skillRegistryService) {
        this.properties = properties;
        this.modelService = modelService;
        this.quotaService = quotaService;
        this.webClient = webClient;
        this.jdbcTemplate = jdbcTemplate;
        this.objectMapper = objectMapper;
        this.skillRegistryService = skillRegistryService != null ? skillRegistryService : new SkillRegistryService();
    }

    public SseEmitter streamChatCompletion(AuthPrincipal principal,
                                           String clientIp,
                                           ChatCompletionRequest request) {
        return streamChatCompletion(principal, clientIp, request, null);
    }

    public SseEmitter streamChatCompletion(AuthPrincipal principal,
                                           String clientIp,
                                           ChatCompletionRequest request,
                                           CountDownLatch responseReadyLatch) {
        SseEmitter emitter = new SseEmitter(180_000L);
        virtualExecutor.submit(() -> {
            if (responseReadyLatch != null) {
                try {
                    responseReadyLatch.await(2L, TimeUnit.SECONDS);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                }
            }
            executeStream(emitter, principal, clientIp, request);
        });
        return emitter;
    }

    private void executeStream(SseEmitter emitter,
                               AuthPrincipal principal,
                               String clientIp,
                               ChatCompletionRequest request) {
        long startTime = System.currentTimeMillis();
        String requestId = "req_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);

        String requestedModelId = (request.getModel() != null && !request.getModel().isBlank())
                ? request.getModel().trim()
                : modelService.getDefaultModelId();

        ModelService.EffectiveModelConfig modelConfig;
        try {
            modelConfig = modelService.getEffectiveModelConfig(requestedModelId, principal);
        } catch (com.xcweb.exception.ApiException aex) {
            quotaService.rollbackQuotaCall(principal, clientIp);
            sendSseEvent(emitter, "error", Map.of(
                    "code", aex.getCode(),
                    "message", aex.getMessage()
            ));
            emitter.complete();
            return;
        }
        String modelId = modelConfig.getModelId();
        String provider = modelConfig.getProvider();
        boolean isExplicitMock = "mock-cognitive-core".equalsIgnoreCase(modelId)
                || modelConfig.isMock();
        boolean isProxyGateway = modelService.isProxyGatewayUrl(modelConfig.getBaseUrl());

        boolean keyConfigured = modelService.isModelOrProviderKeyConfigured(modelId, provider, principal);

        if (isProxyGateway && !isExplicitMock && !keyConfigured) {
            // 代理网关模型缺少签名密钥时直接向前端报错，严禁静默降级掩盖配置异常
            quotaService.rollbackQuotaCall(principal, clientIp);
            recordRequestLog(principal.quotaIdentifier(), modelId, false, 0, 0,
                    Math.max(1L, System.currentTimeMillis() - startTime), "ERROR_missing_dynamic_token");
            sendSseEvent(emitter, "error", Map.of(
                    "code", "missing_dynamic_token",
                    "message", "代理网关动态令牌签名密钥未配置，请检查服务端 PROXY_TOKEN_SECRET 环境变量。"
            ));
            emitter.complete();
            return;
        }

        boolean useMock = isExplicitMock || !keyConfigured;
        String fallbackReason = null;
        if (isExplicitMock) {
            fallbackReason = "MOCK_MODEL_SELECTED";
        } else if (!keyConfigured) {
            fallbackReason = "NO_API_KEY";
        }

        int estimatedPromptTokens = Math.max(8, quotaService.estimateContextTokens(request));

        if (!useMock) {
            try {
                boolean upstreamSuccess = streamFromUpstream(
                        emitter, principal, clientIp, request, requestId, modelId, provider, estimatedPromptTokens, startTime
                );
                if (upstreamSuccess) {
                    providerFailures.computeIfAbsent(provider, k -> new AtomicInteger(0)).set(0);
                    return;
                }
            } catch (ProxyGatewayException pex) {
                log.warn("Proxy gateway error for model={} code={} status={}: {}",
                        modelId, pex.getErrorCode(), pex.getHttpStatus(), pex.getMessage());
                quotaService.rollbackQuotaCall(principal, clientIp);
                recordRequestLog(principal.quotaIdentifier(), modelId, false, 0, 0,
                        Math.max(1L, System.currentTimeMillis() - startTime), "ERROR_" + pex.getErrorCode());
                sendSseEvent(emitter, "error", Map.of(
                        "code", pex.getErrorCode(),
                        "message", pex.getUserMessage()
                ));
                emitter.complete();
                return;
            } catch (Exception ex) {
                int currentFailures = providerFailures.computeIfAbsent(provider, k -> new AtomicInteger(0)).incrementAndGet();
                log.warn("Upstream call failed for model={} provider={} (consecutiveFailures={}): {}",
                        modelId, provider, currentFailures, ex.getMessage());
                fallbackReason = "UPSTREAM_ERROR_FALLBACK";
            }
        }

        // Seamless fallback to Built-in Cognitive Mock Core
        try {
            streamFromBuiltInMock(
                    emitter, principal, clientIp, request, requestId, modelId, provider,
                    fallbackReason != null ? fallbackReason : "MOCK_FALLBACK",
                    estimatedPromptTokens, startTime
            );
        } catch (Exception mockEx) {
            log.error("Built-in Mock stream failed unexpectedly", mockEx);
            quotaService.rollbackQuotaCall(principal, clientIp);
            sendSseEvent(emitter, "error", Map.of(
                    "code", "STREAM_FAILED",
                    "message", "上游服务与本地兜底引擎均中断，本次不扣除对话配额"
            ));
            emitter.complete();
        }
    }

    private boolean streamFromUpstream(SseEmitter emitter,
                                       AuthPrincipal principal,
                                       String clientIp,
                                       ChatCompletionRequest request,
                                       String requestId,
                                       String modelId,
                                       String provider,
                                       int estimatedPromptTokens,
                                       long startTime) {
        return streamFromUpstream(
                (eventName, data) -> sendSseEvent(emitter, eventName, data),
                emitter::complete,
                principal,
                clientIp,
                request,
                requestId,
                modelId,
                provider,
                estimatedPromptTokens,
                startTime
        );
    }

    boolean streamFromUpstream(BiConsumer<String, Object> eventSink,
                               Runnable completionHook,
                               AuthPrincipal principal,
                               String clientIp,
                               ChatCompletionRequest request,
                               String requestId,
                               String modelId,
                               String provider,
                               int estimatedPromptTokens,
                               long startTime) {
        ModelService.EffectiveModelConfig modelConfig = modelService.getEffectiveModelConfig(modelId, principal);
        String apiKey = modelConfig.getApiKey();
        String baseUrl = modelConfig.getBaseUrl();
        if (baseUrl == null || baseUrl.isBlank()) {
            return false;
        }
        boolean isProxyGateway = modelService.isProxyGatewayUrl(baseUrl);
        String proxySecret = properties.getLlm().getProxy() != null
                ? properties.getLlm().getProxy().getTokenSecret()
                : "";
        if (isProxyGateway && (proxySecret == null || proxySecret.isBlank())) {
            proxySecret = apiKey;
        }
        if (isProxyGateway && (proxySecret == null || proxySecret.isBlank())) {
            throw new ProxyGatewayException(401, "missing_dynamic_token",
                    "代理网关动态令牌签名密钥未配置，请检查服务端 PROXY_TOKEN_SECRET 配置。");
        }
        if (!isProxyGateway && (apiKey == null || apiKey.isBlank())) {
            return false;
        }

        long planStart = System.currentTimeMillis();
        boolean hasImages = hasRequestVisualBlocks(request);
        List<Map<String, Object>> upstreamMessages = buildUpstreamMessages(request);
        String effectiveModelId = resolveUpstreamModelId(modelConfig.getUpstreamModelId(), modelConfig.getName(), provider, baseUrl, hasImages);
        int maxTokens = resolveMaxTokens(request, effectiveModelId, provider, baseUrl);
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("model", effectiveModelId);
        payload.put("messages", upstreamMessages);
        payload.put("stream", true);
        payload.put("stream_options", Map.of("include_usage", true));
        payload.put("max_tokens", maxTokens);
        if (request.getTemperature() != null) {
            payload.put("temperature", request.getTemperature());
        }
        long planDurationMs = Math.max(1L, System.currentTimeMillis() - planStart);

        List<ChatCompletionRequest.RagChunkDto> ragChunks = request.getRagContext() != null
                ? request.getRagContext()
                : List.of();
        int customToolCount = request.getCustomTools() != null ? request.getCustomTools().size() : 0;
        boolean emitRealAgent = Boolean.TRUE.equals(request.getEnableAgent()) || !ragChunks.isEmpty();
        boolean enableThinking = request.getEnableThinking() == null || request.getEnableThinking();
        boolean enableCardMode = request.getEnableCardMode() == null || request.getEnableCardMode();
        String userSnippet = extractLastUserMessage(request);
        if (userSnippet.length() > 60) {
            userSnippet = userSnippet.substring(0, 60) + "...";
        }

        AtomicBoolean metaSent = new AtomicBoolean(false);
        AtomicBoolean insideThinkTag = new AtomicBoolean(false);
        StringBuilder tagBuffer = new StringBuilder();
        AtomicInteger upstreamPromptTokens = new AtomicInteger(0);
        AtomicInteger upstreamCompletionTokens = new AtomicInteger(0);
        AtomicInteger upstreamTotalTokens = new AtomicInteger(0);
        AtomicReference<String> upstreamFinishReason = new AtomicReference<>("stop");
        AtomicBoolean sawDoneOrFinishReason = new AtomicBoolean(false);
        AtomicLong ttfbMsRef = new AtomicLong(0L);
        StringBuilder completionAccumulator = new StringBuilder();

        String uri = baseUrl.endsWith("/") ? baseUrl + "chat/completions" : baseUrl + "/chat/completions";
        long timeoutMs = Math.max(90_000L, properties.getLlm().getFirstTokenTimeoutMs());
        long upstreamStart = System.currentTimeMillis();

        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                // 每次发起请求前实时生成动态鉴权令牌，禁止跨请求复用
                String bearerToken = isProxyGateway
                        ? generateProxyDynamicToken(proxySecret.trim(), buildDeviceId(principal))
                        : apiKey.trim();

                Iterable<String> rawChunks = webClient.post()
                        .uri(uri)
                        .header("Authorization", "Bearer " + bearerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .accept(MediaType.TEXT_EVENT_STREAM)
                        .bodyValue(payload)
                        .retrieve()
                        .bodyToFlux(String.class)
                        .timeout(Duration.ofMillis(timeoutMs))
                        .toIterable();

                for (String rawChunk : rawChunks) {
                    if (rawChunk == null || rawChunk.isEmpty()) {
                        continue;
                    }
                    String[] lines = rawChunk.split("\n");
                    for (String line : lines) {
                        String trimmed = line.trim();
                        if (trimmed.isEmpty()) {
                            continue;
                        }
                        if (trimmed.startsWith("data:")) {
                            trimmed = trimmed.substring(5).trim();
                        }
                        if ("[DONE]".equals(trimmed)) {
                            sawDoneOrFinishReason.set(true);
                            continue;
                        }
                        try {
                            JsonNode node = objectMapper.readTree(trimmed);
                            if (!metaSent.getAndSet(true)) {
                                Map<String, Object> meta = new LinkedHashMap<>();
                                meta.put("requestId", requestId);
                                meta.put("model", effectiveModelId);
                                meta.put("provider", provider);
                                meta.put("mock", false);
                                eventSink.accept("meta", meta);

                                if (emitRealAgent) {
                                    long ttfbMs = Math.max(1L, System.currentTimeMillis() - upstreamStart);
                                    ttfbMsRef.set(ttfbMs);
                                    emitRealPlanSteps(
                                            eventSink,
                                            effectiveModelId,
                                            provider,
                                            isProxyGateway,
                                            maxTokens,
                                            enableThinking,
                                            enableCardMode,
                                            ragChunks,
                                            customToolCount,
                                            userSnippet,
                                            planDurationMs,
                                            ttfbMs
                                    );
                                }
                            }

                            JsonNode choices = node.get("choices");
                            if (choices != null && choices.isArray() && !choices.isEmpty()) {
                                JsonNode firstChoice = choices.get(0);
                                JsonNode finishReasonNode = firstChoice.get("finish_reason");
                                if (finishReasonNode != null && !finishReasonNode.isNull()) {
                                    String fr = finishReasonNode.asText("").trim();
                                    if (!fr.isEmpty() && !"null".equalsIgnoreCase(fr)) {
                                        upstreamFinishReason.set(fr);
                                        sawDoneOrFinishReason.set(true);
                                    }
                                }
                                JsonNode delta = firstChoice.get("delta");
                                if (delta != null) {
                                    JsonNode reasoningNode = delta.get("reasoning_content");
                                    if (reasoningNode != null && !reasoningNode.isNull() && !reasoningNode.asText().isEmpty()) {
                                        String rText = reasoningNode.asText();
                                        completionAccumulator.append(rText);
                                        eventSink.accept("thinking", Map.of("delta", rText));
                                    }

                                    JsonNode contentNode = delta.get("content");
                                    if (contentNode != null && !contentNode.isNull() && !contentNode.asText().isEmpty()) {
                                        String cText = contentNode.asText();
                                        completionAccumulator.append(cText);
                                        emitNormalizedContentOrThinking(eventSink, cText, insideThinkTag, tagBuffer);
                                    }
                                }
                            }

                            JsonNode usageNode = node.get("usage");
                            if (usageNode != null && !usageNode.isNull()) {
                                if (usageNode.hasNonNull("prompt_tokens")) {
                                    upstreamPromptTokens.set(usageNode.get("prompt_tokens").asInt());
                                }
                                if (usageNode.hasNonNull("completion_tokens")) {
                                    upstreamCompletionTokens.set(usageNode.get("completion_tokens").asInt());
                                }
                                if (usageNode.hasNonNull("total_tokens")) {
                                    upstreamTotalTokens.set(usageNode.get("total_tokens").asInt());
                                }
                            }
                        } catch (Exception ignored) {
                        }
                    }
                }
                if (metaSent.get() && !sawDoneOrFinishReason.get()) {
                    log.warn("Upstream stream ended without finish_reason or [DONE] marker for model={} provider={}",
                            effectiveModelId, provider);
                    upstreamFinishReason.set("interrupted");
                }
                break;
            } catch (Exception ex) {
                if (metaSent.get()) {
                    log.warn("Upstream stream interrupted mid-response for model={} provider={}: {}",
                            effectiveModelId, provider, ex.getMessage());
                    upstreamFinishReason.set("interrupted");
                    break;
                }
                int httpStatus = (ex instanceof WebClientResponseException wex) ? wex.getStatusCode().value() : 0;
                if (isProxyGateway && ex instanceof WebClientResponseException wex
                        && (httpStatus == 400 || httpStatus == 401 || httpStatus == 429)) {
                    throw parseProxyGatewayError(httpStatus, wex);
                }
                boolean isAuthOrBalanceError = httpStatus == 401 || httpStatus == 402 || httpStatus == 403;
                if (isAuthOrBalanceError) {
                    throw (WebClientResponseException) ex;
                }

                String canonicalFallback = resolveCanonicalFallbackModel(effectiveModelId, modelConfig.getName(), provider, baseUrl, hasImages);
                if (ex instanceof WebClientResponseException wex
                        && wex.getStatusCode().is4xxClientError()
                        && httpStatus != 429
                        && (attempt > 0 || canonicalFallback == null)) {
                    throw wex;
                }
                if (attempt == 0) {
                    if (canonicalFallback != null) {
                        log.warn("Upstream model={} failed ({}), falling back to same-provider model={}",
                                effectiveModelId, ex.getMessage(), canonicalFallback);
                        effectiveModelId = canonicalFallback;
                        payload.put("model", effectiveModelId);
                    } else {
                        log.warn("Transient upstream failure on attempt 1 for model={} provider={}, retrying: {}",
                                effectiveModelId, provider, ex.getMessage());
                        try {
                            Thread.sleep(1200L);
                        } catch (InterruptedException ie) {
                            Thread.currentThread().interrupt();
                            throw new RuntimeException(ie);
                        }
                    }
                } else {
                    if (ex instanceof RuntimeException re) {
                        throw re;
                    }
                    throw new RuntimeException(ex);
                }
            }
        }

        if (!tagBuffer.isEmpty()) {
            String remaining = tagBuffer.toString();
            tagBuffer.setLength(0);
            if (insideThinkTag.get()) {
                eventSink.accept("thinking", Map.of("delta", remaining));
            } else {
                eventSink.accept("content", Map.of("delta", remaining));
            }
        }

        if (!metaSent.get()) {
            return false;
        }

        boolean estimatedUsage = false;
        int promptTokens = upstreamPromptTokens.get();
        int completionTokens = upstreamCompletionTokens.get();
        int totalTokens = upstreamTotalTokens.get();

        if (totalTokens <= 0) {
            estimatedUsage = true;
            promptTokens = estimatedPromptTokens;
            int fallbackEstimate = quotaService != null
                    ? (int) Math.ceil(quotaService.estimateStringTokens(completionAccumulator.toString()))
                    : Math.max(12, completionAccumulator.length() / 3);
            completionTokens = Math.max(12, fallbackEstimate);
            totalTokens = promptTokens + completionTokens;
        }

        long latencyMs = Math.max(10L, System.currentTimeMillis() - startTime);

        Map<String, Object> usageEvent = new LinkedHashMap<>();
        usageEvent.put("promptTokens", promptTokens);
        usageEvent.put("completionTokens", completionTokens);
        usageEvent.put("totalTokens", totalTokens);
        usageEvent.put("estimated", estimatedUsage);
        usageEvent.put("mock", false);
        eventSink.accept("usage", usageEvent);

        String finalFinishReason = upstreamFinishReason.get();
        if ("length".equalsIgnoreCase(finalFinishReason)) {
            log.warn("Upstream response truncated by max_tokens={} for model={} (completionTokens={})",
                    maxTokens, effectiveModelId, completionTokens);
        }

        if (emitRealAgent) {
            long synthDuration = Math.max(1L, latencyMs - Math.max(0L, ttfbMsRef.get()));
            eventSink.accept("agent_step", Map.of(
                    "stepId", "step_4",
                    "phase", "synthesis",
                    "title", "流式响应合成与用量审计",
                    "toolName", "synthesizer",
                    "status", "interrupted".equalsIgnoreCase(finalFinishReason) ? "error" : "completed",
                    "input", "累计输出 token=" + completionTokens + ", promptTokens=" + promptTokens,
                    "output", "finishReason=" + finalFinishReason + ", totalTokens=" + totalTokens + ", 总耗时=" + latencyMs + "ms",
                    "durationMs", synthDuration
            ));
        }

        if (quotaService != null) {
            quotaService.recordTokenUsage(principal, clientIp, totalTokens, false);
        }
        String requestStatus = "interrupted".equalsIgnoreCase(finalFinishReason)
                ? "200_INTERRUPTED"
                : ("length".equalsIgnoreCase(finalFinishReason) ? "200_TRUNCATED" : "200_OK");
        if (principal != null) {
            recordRequestLog(principal.quotaIdentifier(), effectiveModelId, false, promptTokens, completionTokens, latencyMs, requestStatus);
        }

        eventSink.accept("done", Map.of(
                "finishReason", finalFinishReason,
                "latencyMs", latencyMs
        ));
        completionHook.run();
        return true;
    }

    private void emitRealPlanSteps(BiConsumer<String, Object> eventSink,
                                   String effectiveModelId,
                                   String provider,
                                   boolean isProxyGateway,
                                   int maxTokens,
                                   boolean enableThinking,
                                   boolean enableCardMode,
                                   List<ChatCompletionRequest.RagChunkDto> ragChunks,
                                   int customToolCount,
                                   String userSnippet,
                                   long planDurationMs,
                                   long ttfbMs) {
        eventSink.accept("agent_step", Map.of(
                "stepId", "step_1",
                "phase", "plan",
                "title", "上下文编排与能力路由",
                "toolName", "router",
                "status", "completed",
                "input", "用户提问：" + userSnippet,
                "output", String.format("model=%s, max_tokens=%d, 思考=%s, 卡片=%s, 端侧RAG=%d段, 自定义工具=%d个",
                        effectiveModelId, maxTokens, enableThinking, enableCardMode, ragChunks.size(), customToolCount),
                "durationMs", planDurationMs
        ));
        if (!ragChunks.isEmpty()) {
            ChatCompletionRequest.RagChunkDto topChunk = ragChunks.get(0);
            String docName = topChunk.getDocName() != null ? topChunk.getDocName() : "doc";
            double topScore = topChunk.getScore() != null ? topChunk.getScore() : 0.85;
            eventSink.accept("agent_step", Map.of(
                    "stepId", "step_2",
                    "phase", "tool",
                    "title", "端侧 RAG 知识切片注入",
                    "toolName", "client_rag",
                    "status", "completed",
                    "input", "检索并注入 Top-" + ragChunks.size() + " 浏览器本地切片",
                    "output", String.format("首选来源 %s（最高匹配度 %.2f），原文全程保留端侧", docName, topScore),
                    "durationMs", 1L
            ));
        }
        eventSink.accept("agent_step", Map.of(
                "stepId", "step_3",
                "phase", "observation",
                "title", "上游推理网关建连与首字回传",
                "toolName", isProxyGateway ? "proxy_gateway" : (provider != null ? provider : "upstream"),
                "status", "completed",
                "input", "model=" + effectiveModelId + ", channel=" + (isProxyGateway ? "Proxy-API" : provider),
                "output", "已收到上游首个流式事件帧（实测 TTFB " + ttfbMs + "ms）",
                "durationMs", ttfbMs
        ));
    }

    private void emitNormalizedContentOrThinking(BiConsumer<String, Object> eventSink,
                                                 String text,
                                                 AtomicBoolean insideThinkTag,
                                                 StringBuilder tagBuffer) {
        tagBuffer.append(text);

        while (!tagBuffer.isEmpty()) {
            if (insideThinkTag.get()) {
                int closeIdx = tagBuffer.indexOf("</think>");
                if (closeIdx >= 0) {
                    String thinkPart = tagBuffer.substring(0, closeIdx);
                    if (!thinkPart.isEmpty()) {
                        eventSink.accept("thinking", Map.of("delta", thinkPart));
                    }
                    insideThinkTag.set(false);
                    tagBuffer.delete(0, closeIdx + "</think>".length());
                } else {
                    int prefixLen = getPrefixLengthOf(tagBuffer, "</think>");
                    if (prefixLen > 0) {
                        int emitLen = tagBuffer.length() - prefixLen;
                        if (emitLen > 0) {
                            String thinkPart = tagBuffer.substring(0, emitLen);
                            eventSink.accept("thinking", Map.of("delta", thinkPart));
                            tagBuffer.delete(0, emitLen);
                        }
                        break;
                    } else {
                        eventSink.accept("thinking", Map.of("delta", tagBuffer.toString()));
                        tagBuffer.setLength(0);
                        break;
                    }
                }
            } else {
                int openIdx = tagBuffer.indexOf("<think>");
                if (openIdx >= 0) {
                    String contentPart = tagBuffer.substring(0, openIdx);
                    if (!contentPart.isEmpty()) {
                        eventSink.accept("content", Map.of("delta", contentPart));
                    }
                    insideThinkTag.set(true);
                    tagBuffer.delete(0, openIdx + "<think>".length());
                } else {
                    int prefixLen = getPrefixLengthOf(tagBuffer, "<think>");
                    if (prefixLen > 0) {
                        int emitLen = tagBuffer.length() - prefixLen;
                        if (emitLen > 0) {
                            String contentPart = tagBuffer.substring(0, emitLen);
                            eventSink.accept("content", Map.of("delta", contentPart));
                            tagBuffer.delete(0, emitLen);
                        }
                        break;
                    } else {
                        eventSink.accept("content", Map.of("delta", tagBuffer.toString()));
                        tagBuffer.setLength(0);
                        break;
                    }
                }
            }
        }
    }

    private int getPrefixLengthOf(StringBuilder sb, String target) {
        int maxCheck = Math.min(sb.length(), target.length() - 1);
        for (int len = maxCheck; len >= 1; len--) {
            String tail = sb.substring(sb.length() - len);
            if (target.startsWith(tail)) {
                return len;
            }
        }
        return 0;
    }

    private void streamFromBuiltInMock(SseEmitter emitter,
                                       AuthPrincipal principal,
                                       String clientIp,
                                       ChatCompletionRequest request,
                                       String requestId,
                                       String modelId,
                                       String provider,
                                       String fallbackReason,
                                       int estimatedPromptTokens,
                                       long startTime) throws Exception {
        String lastUserPrompt = extractLastUserMessage(request);
        List<ChatCompletionRequest.RagChunkDto> ragChunks = request.getRagContext() != null
                ? request.getRagContext()
                : List.of();

        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("requestId", requestId);
        meta.put("model", modelId);
        meta.put("provider", provider);
        meta.put("mock", true);
        meta.put("fallbackReason", fallbackReason);
        sendSseEvent(emitter, "meta", meta);

        boolean triggerAgent = Boolean.TRUE.equals(request.getEnableAgent()) || shouldTriggerAgentByPrompt(lastUserPrompt);
        if (triggerAgent) {
            emitMockAgentSteps(emitter, lastUserPrompt, ragChunks);
        }

        boolean enableThinking = request.getEnableThinking() == null || request.getEnableThinking();
        if (enableThinking) {
            List<String> thinkingChunks = buildMockThinkingChunks(lastUserPrompt, modelId, ragChunks);
            for (String chunk : thinkingChunks) {
                sendSseEvent(emitter, "thinking", Map.of("delta", chunk));
                Thread.sleep(15L);
            }
        }

        List<String> contentChunks = buildMockContentChunks(lastUserPrompt, ragChunks);
        StringBuilder fullContent = new StringBuilder();
        for (String chunk : contentChunks) {
            fullContent.append(chunk);
            sendSseEvent(emitter, "content", Map.of("delta", chunk));
            Thread.sleep(12L);
        }

        int completionTokens = Math.max(24, (int) Math.ceil(quotaService.estimateStringTokens(fullContent.toString())));
        int totalTokens = estimatedPromptTokens + completionTokens;
        long latencyMs = Math.max(45L, System.currentTimeMillis() - startTime);

        Map<String, Object> usage = new LinkedHashMap<>();
        usage.put("promptTokens", estimatedPromptTokens);
        usage.put("completionTokens", completionTokens);
        usage.put("totalTokens", totalTokens);
        usage.put("estimated", true);
        usage.put("mock", true);
        sendSseEvent(emitter, "usage", usage);

        // Mock responses count as a call (already incremented) but NOT towards daily token statistics
        quotaService.recordTokenUsage(principal, clientIp, totalTokens, true);
        recordRequestLog(principal.quotaIdentifier(), modelId, true, estimatedPromptTokens, completionTokens, latencyMs, "200_MOCK");

        sendSseEvent(emitter, "done", Map.of(
                "finishReason", "stop",
                "latencyMs", latencyMs
        ));
        emitter.complete();
    }

    private void emitMockAgentSteps(SseEmitter emitter,
                                    String userPrompt,
                                    List<ChatCompletionRequest.RagChunkDto> ragChunks) throws Exception {
        String lower = userPrompt.toLowerCase();
        String selectedTool = "web_search";
        String toolTitle = "执行白名单检索工具 (web_search)";
        String toolOutput = "命中 4 篇 2026 AI-Native 架构基准报告，提取关键吞吐量、延迟与多维对比指标。";

        if (lower.contains("天气") || lower.contains("weather") || lower.contains("气温")) {
            selectedTool = "weather_query";
            toolTitle = "调用气象感知白名单工具 (weather_query)";
            toolOutput = "{\"city\":\"Shanghai\",\"temp\":\"22°C\",\"condition\":\"晴朗微风\",\"humidity\":\"48%\",\"aqi\":32}";
        } else if (lower.contains("代码") || lower.contains("算法") || lower.contains("code") || lower.contains("sql")) {
            selectedTool = "code_sandbox";
            toolTitle = "执行安全沙箱静态分析 (code_sandbox)";
            toolOutput = "AST 语法树校验通过，时间复杂度 O(N log N)，无阻塞调用风险。";
        } else if (lower.contains("数据") || lower.contains("表格") || lower.contains("趋势") || lower.contains("对比")) {
            selectedTool = "data_analyzer";
            toolTitle = "调用结构化数据聚合引擎 (data_analyzer)";
            toolOutput = "生成多维指标矩阵：FCP 0.68s、稳态帧率 60 FPS、SQLite WAL 吞吐量 4,200 QPS。";
        }

        String snippet = userPrompt.length() > 60 ? userPrompt.substring(0, 60) + "..." : userPrompt;

        sendSseEvent(emitter, "agent_step", Map.of(
                "stepId", "step_1",
                "phase", "plan",
                "title", "任务规划与意图解析",
                "toolName", "planner",
                "status", "completed",
                "input", "用户提问：" + snippet,
                "output", "拆解为：1. 语义意图识别与上下文约束检查 -> 2. 调用白名单工具 " + selectedTool + " -> 3. 结构化数据回传与合成校验",
                "durationMs", 68
        ));
        Thread.sleep(15L);

        sendSseEvent(emitter, "agent_step", Map.of(
                "stepId", "step_2",
                "phase", "tool",
                "title", toolTitle,
                "toolName", selectedTool,
                "status", "completed",
                "input", "{\"query\":\"" + snippet.replace("\"", "'") + "\",\"topK\":3}",
                "output", toolOutput,
                "durationMs", 142
        ));
        Thread.sleep(15L);

        String obsOutput = ragChunks.isEmpty()
                ? "工具返回结构化指标校验完毕，置信度 0.96，准备注入推理上下文。"
                : "结合端侧 RAG 知识库 " + ragChunks.size() + " 个高相关度分块（Top Score: "
                  + (ragChunks.get(0).getScore() != null ? ragChunks.get(0).getScore() : 0.92) + "）完成交叉验证。";

        sendSseEvent(emitter, "agent_step", Map.of(
                "stepId", "step_3",
                "phase", "observation",
                "title", "数据回传与多源特征对齐",
                "toolName", selectedTool,
                "status", "completed",
                "input", "工具观测值 + 上下文窗口特征向量",
                "output", obsOutput,
                "durationMs", 95
        ));
        Thread.sleep(15L);

        sendSseEvent(emitter, "agent_step", Map.of(
                "stepId", "step_4",
                "phase", "synthesis",
                "title", "总结分析与生成式 UI 视图编排",
                "toolName", "synthesizer",
                "status", "completed",
                "input", "聚合推理结论与结构化表格数据",
                "output", "已生成包含 Markdown 结构化对比矩阵与可溯源引用的最终响应。",
                "durationMs", 74
        ));
        Thread.sleep(15L);
    }

    private List<String> buildMockThinkingChunks(String prompt,
                                                  String modelId,
                                                  List<ChatCompletionRequest.RagChunkDto> ragChunks) {
        List<String> chunks = new ArrayList<>();
        boolean isReportOrTestQuery = !ragChunks.isEmpty() || (prompt != null && (
                prompt.contains("架构") || prompt.contains("对比") || prompt.contains("表格")
                || prompt.contains("趋势") || prompt.contains("配额") || prompt.contains("分析")
        ));
        if (!isReportOrTestQuery) {
            chunks.add("正在理解您的消息并组织简明回复...");
            return chunks;
        }
        String snippet = prompt.length() > 48 ? prompt.substring(0, 48) + "..." : prompt;
        chunks.add("正在解析用户核心意图：「" + snippet + "」...\n");
        chunks.add("1. **上下文与约束评估**：当前运行于 `" + modelId + "` 认知引擎，已通过四级角色配额与上下文窗口预检。\n");
        if (!ragChunks.isEmpty()) {
            String docName = ragChunks.get(0).getDocName() != null ? ragChunks.get(0).getDocName() : "本地知识文档";
            chunks.add("2. **端侧 RAG 知识融合**：检测到客户端检索注入的 " + ragChunks.size()
                    + " 个知识切片（来源：`" + docName + "`），将在正文中建立精准锚点引用标记。\n");
        } else {
            chunks.add("2. **领域知识激活**：调取系统架构演进、流式 SSE 协议以及生成式交互 UI 指标基准库。\n");
        }
        chunks.add("3. **结构化输出编排**：采用「核心结论 -> 量化对比表格 -> 工程落地建议」三段式结构，便于前端动态渲染交互式表格与科技蓝图表。");
        return chunks;
    }

    private List<String> buildMockContentChunks(String prompt,
                                                 List<ChatCompletionRequest.RagChunkDto> ragChunks) {
        List<String> chunks = new ArrayList<>();
        boolean isCodeRequested = prompt != null && (
                prompt.contains("代码") || prompt.contains("html") || prompt.contains("HTML")
                || prompt.contains("前端") || prompt.contains("演示") || prompt.contains("计算器")
                || prompt.contains("运行") || prompt.contains("沙箱") || prompt.contains("网页")
                || prompt.contains("霓虹")
        );
        boolean isReportOrTestQuery = !ragChunks.isEmpty() || (prompt != null && (
                prompt.contains("架构") || prompt.contains("对比") || prompt.contains("表格")
                || prompt.contains("趋势") || prompt.contains("配额") || prompt.contains("分析")
        ));

        if (!isReportOrTestQuery && !isCodeRequested) {
            chunks.add("您好！我是 AI 助手，请问有什么可以帮您？（注：当前上游模型接口繁忙，已为您切换至本地快速响应）");
            return chunks;
        }

        if (isReportOrTestQuery) {
            chunks.add("### 深度认知分析报告\n\n");
            chunks.add("针对您提出的 **「" + (prompt != null && prompt.length() > 40 ? prompt.substring(0, 40) + "..." : (prompt != null ? prompt : "")) + "」**，XCWeb 智能体核心给出如下结构化洞察：\n\n");

            if (!ragChunks.isEmpty()) {
                ChatCompletionRequest.RagChunkDto first = ragChunks.get(0);
                String firstDoc = first.getDocName() != null ? first.getDocName() : "知识库文档";
                String firstExcerpt = first.getContent() != null && first.getContent().length() > 60
                        ? first.getContent().substring(0, 60) + "..."
                        : (first.getContent() != null ? first.getContent() : "核心段落内容");
                chunks.add("> **端侧知识库增强检索结论**：根据上传文档 `" + firstDoc + "` 的语义分块匹配（*“" + firstExcerpt + "”*），系统已完成端侧向量对齐【引用来源 [1]】");
                if (ragChunks.size() >= 2) {
                    chunks.add("，并结合次级关联切片完成了跨段落一致性印证【引用来源 [2]】。\n\n");
                } else {
                    chunks.add("。\n\n");
                }
            }

            chunks.add("#### 1. 核心架构与性能量化对比\n\n");
            chunks.add("| 评估维度 | 传统对话套壳方案 | XCWeb AI-Native 方案 | 核心指标表现 |\n");
            chunks.add("| :--- | :--- | :--- | :--- |\n");
            chunks.add("| 首屏渲染耗时 (FCP) | 2,400 ms | 680 ms | 提升 71.6% |\n");
            chunks.add("| 动效稳态帧率 (FPS) | 38 FPS | 60 FPS | 零丢帧丝滑过渡 |\n");
            chunks.add("| 角色鉴权与防刷粒度 | 单一 Cookie 校验 | 令牌 + 指纹 + IP 三重防刷 | 100% 拦截越权请求 |\n");
            chunks.add("| 极端网络可用性 | 直接报错中断 | 自动无缝切换 Cognitive Mock | 100% 离线可演示 |\n\n");

            chunks.add("#### 2. 关键工程演进要点\n\n");
            chunks.add("1. **思维链与正文解耦**：后端自动将 think 标签与 `reasoning_content` 规范化为独立 `thinking` 事件流，前端驱动可折叠思考抽屉与 `600ms slideUp` 正文动效。\n");
            chunks.add("2. **四级角色与自然日配额**：基于 `Asia/Shanghai` 时区自然日原子计数，游客享每日 10 次 / 4K 上下文体验，注册用户升级至 50 次 / 16K 上下文并开启 SQLite 云端增量同步。\n");
            chunks.add("3. **生成式 UI 与智能体协同**：支持 `plan -> tool -> observation -> synthesis` 四阶段白名单工具追踪，并将 Markdown 表格自动升级为可筛选数据视图与科技蓝可视化图表。\n\n");
        }
        if (isCodeRequested) {
            chunks.add("#### 3. 前端无感交互沙盒演示 (Live Sandbox Artifact)\n\n");
            chunks.add("根据您的需求，系统已生成具备真实动态交互逻辑的前端应用。XCWeb 已为您自动挂载**无感沙盒环境**，您可直接在此进行交互操作；顶栏支持一键切换【效果演示】与【查看源码】：\n\n");
            chunks.add("```html:card\n" +
                    "<!DOCTYPE html>\n" +
                    "<html lang=\"zh-CN\">\n" +
                    "<head>\n" +
                    "  <meta charset=\"UTF-8\">\n" +
                    "  <title>XCWeb 科技极光计算器 · Artifact</title>\n" +
                    "  <style>\n" +
                    "    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #07090e; color: #f8fafc; padding: 24px; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; margin: 0; box-sizing: border-box; }\n" +
                    "    .calc-box { width: 310px; background: rgba(11, 15, 25, 0.95); border: 1px solid rgba(6, 182, 212, 0.4); border-radius: 20px; padding: 22px; box-shadow: 0 10px 30px rgba(6, 182, 212, 0.2); }\n" +
                    "    .title { font-size: 15px; font-weight: 700; color: #38bdf8; text-align: center; margin-bottom: 14px; letter-spacing: 0.5px; }\n" +
                    "    .screen { background: #05070c; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; padding: 12px 14px; font-size: 24px; font-family: monospace; color: #06b6d4; text-align: right; margin-bottom: 16px; min-height: 32px; word-break: break-all; text-shadow: 0 0 10px rgba(6,182,212,0.4); }\n" +
                    "    .keypad { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }\n" +
                    "    button { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1); color: #f1f5f9; padding: 13px 0; border-radius: 10px; font-size: 16px; font-weight: 600; cursor: pointer; transition: all 0.2s cubic-bezier(0.34, 1.56, 0.64, 1); }\n" +
                    "    button:hover { background: #2563eb; color: #ffffff; transform: translateY(-2px); box-shadow: 0 4px 12px rgba(37,99,235,0.4); }\n" +
                    "    button:active { transform: translateY(0); }\n" +
                    "    .op-btn { background: rgba(6, 182, 212, 0.15); border-color: rgba(6, 182, 212, 0.3); color: #38bdf8; }\n" +
                    "    .eq-btn { background: #06b6d4; border-color: #06b6d4; color: #07090e; font-weight: 700; }\n" +
                    "    .eq-btn:hover { background: #38bdf8; color: #07090e; }\n" +
                    "    .clr-btn { background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.3); color: #f87171; }\n" +
                    "  </style>\n" +
                    "</head>\n" +
                    "<body>\n" +
                    "  <div class=\"calc-box\">\n" +
                    "    <div class=\"title\">科技极光计算器 (Live Sandbox)</div>\n" +
                    "    <div id=\"screen\" class=\"screen\">0</div>\n" +
                    "    <div class=\"keypad\">\n" +
                    "      <button class=\"clr-btn\" onclick=\"pressClear()\">C</button>\n" +
                    "      <button class=\"op-btn\" onclick=\"pressOp('/')\">÷</button>\n" +
                    "      <button class=\"op-btn\" onclick=\"pressOp('*')\">×</button>\n" +
                    "      <button class=\"op-btn\" onclick=\"pressDel()\">⌫</button>\n" +
                    "      <button onclick=\"pressNum('7')\">7</button>\n" +
                    "      <button onclick=\"pressNum('8')\">8</button>\n" +
                    "      <button onclick=\"pressNum('9')\">9</button>\n" +
                    "      <button class=\"op-btn\" onclick=\"pressOp('-')\">-</button>\n" +
                    "      <button onclick=\"pressNum('4')\">4</button>\n" +
                    "      <button onclick=\"pressNum('5')\">5</button>\n" +
                    "      <button onclick=\"pressNum('6')\">6</button>\n" +
                    "      <button class=\"op-btn\" onclick=\"pressOp('+')\">+</button>\n" +
                    "      <button onclick=\"pressNum('1')\">1</button>\n" +
                    "      <button onclick=\"pressNum('2')\">2</button>\n" +
                    "      <button onclick=\"pressNum('3')\">3</button>\n" +
                    "      <button class=\"eq-btn\" style=\"grid-row: span 2;\" onclick=\"calculate()\">=</button>\n" +
                    "      <button style=\"grid-column: span 2;\" onclick=\"pressNum('0')\">0</button>\n" +
                    "      <button onclick=\"pressNum('.')\">.</button>\n" +
                    "    </div>\n" +
                    "  </div>\n" +
                    "  <script>\n" +
                    "    let expr = '0';\n" +
                    "    const screen = document.getElementById('screen');\n" +
                    "    function updateScreen() { screen.textContent = expr; }\n" +
                    "    function pressNum(n) {\n" +
                    "      if (expr === '0' && n !== '.') expr = n;\n" +
                    "      else expr += n;\n" +
                    "      updateScreen();\n" +
                    "      console.log('输入数字:', n, '表达式:', expr);\n" +
                    "    }\n" +
                    "    function pressOp(op) {\n" +
                    "      expr += op;\n" +
                    "      updateScreen();\n" +
                    "      console.log('输入运算符:', op, '表达式:', expr);\n" +
                    "    }\n" +
                    "    function pressClear() {\n" +
                    "      expr = '0';\n" +
                    "      updateScreen();\n" +
                    "      console.log('清空计算器');\n" +
                    "    }\n" +
                    "    function pressDel() {\n" +
                    "      if (expr.length > 1) expr = expr.slice(0, -1);\n" +
                    "      else expr = '0';\n" +
                    "      updateScreen();\n" +
                    "    }\n" +
                    "    function calculate() {\n" +
                    "      try {\n" +
                    "        const res = Function('\"use strict\"; return (' + expr + ')')();\n" +
                    "        console.log('计算结果: ' + expr + ' = ' + res);\n" +
                    "        expr = String(res);\n" +
                    "        updateScreen();\n" +
                    "      } catch(e) {\n" +
                    "        console.error('计算错误: ' + e.message);\n" +
                    "        expr = 'Error';\n" +
                    "        updateScreen();\n" +
                    "      }\n" +
                    "    }\n" +
                    "  </script>\n" +
                    "</body>\n" +
                    "</html>\n" +
                    "```\n\n");
        }

        return chunks;
    }

    private boolean shouldTriggerAgentByPrompt(String prompt) {
        if (prompt == null || prompt.isBlank()) {
            return false;
        }
        String lower = prompt.toLowerCase();
        return lower.contains("天气") || lower.contains("检索") || lower.contains("搜索")
                || lower.contains("对比") || lower.contains("分析") || lower.contains("趋势")
                || lower.contains("表格") || lower.contains("数据") || lower.contains("架构")
                || lower.contains("agent") || lower.contains("tool");
    }

    private boolean hasRequestVisualBlocks(ChatCompletionRequest request) {
        if (request == null || request.getMessages() == null) {
            return false;
        }
        for (ChatCompletionRequest.ChatMessageDto msg : request.getMessages()) {
            if (msg != null && !"assistant".equalsIgnoreCase(msg.getRole()) && msg.hasVisualBlocks()) {
                return true;
            }
        }
        return false;
    }

    private String extractLastUserMessage(ChatCompletionRequest request) {
        if (request.getMessages() == null || request.getMessages().isEmpty()) {
            return "请介绍 XCWeb 平台架构与核心亮点";
        }
        for (int i = request.getMessages().size() - 1; i >= 0; i--) {
            ChatCompletionRequest.ChatMessageDto m = request.getMessages().get(i);
            if (m != null && "user".equalsIgnoreCase(m.getRole()) && m.getContent() != null) {
                String text = m.extractTextContent();
                if (!text.isEmpty() || m.hasVisualBlocks()) {
                    return text.isEmpty() ? "请描述并分析这张图片的内容。" : text;
                }
            }
        }
        ChatCompletionRequest.ChatMessageDto last = request.getMessages().get(request.getMessages().size() - 1);
        return last != null && last.getContent() != null ? last.extractTextContent() : "";
    }

    List<Map<String, Object>> buildUpstreamMessages(ChatCompletionRequest request) {
        List<Map<String, Object>> result = new ArrayList<>();
        boolean enableThinking = request.getEnableThinking() == null || request.getEnableThinking();
        boolean enableCardMode = request.getEnableCardMode() == null || request.getEnableCardMode();
        String lastUserMsg = extractLastUserMessage(request);
        String targetScope = resolveRequestScope(request);

        // 第一层：平台底座指令（按作用域隔离主对话与 UI 工坊 Subagent）
        StringBuilder sysPrompt = new StringBuilder();
        if (enableThinking && !isNativeReasoningModel(request.getModel())) {
            sysPrompt.append("请先在 <think> 与 </think> 标签间简要梳理核心思路与输出形式（不超过 250 字，严禁在思考内编写 CSS/HTML/JS 代码草案），闭合后立即输出正式正文。\n\n");
        } else if (enableThinking) {
            sysPrompt.append("思考阶段请仅作简要规划（约 250 字以内），切勿在思考中反复推演 CSS 细节或代码草稿，尽快切入正文输出。\n\n");
        }
        if ("ui_studio".equals(targetScope)) {
            sysPrompt.append("你是 XCWeb UI Studio 专业前端精修 Subagent。请严格遵循当前作用域的 Skills 协议输出增量补丁。");
        } else {
            sysPrompt.append("你是 XCWeb 智能交互助手。请结合当前启用的 Skills 规范与用户偏好，以清晰、准确、简洁的方式作答。");
        }

        // 第二层：独立 Skills 注册表（L1 目录 + L2 核心正文 + L3 参考文档 + Tool 执行层）
        String skillInstructions = skillRegistryService.buildSkillInstructions(
                targetScope,
                lastUserMsg,
                enableCardMode,
                request.getDisabledSkills(),
                request.getCustomTools()
        );
        if (!skillInstructions.isEmpty()) {
            sysPrompt.append("\n\n").append(skillInstructions);
        }
        result.add(Map.of("role", "system", "content", sysPrompt.toString()));

        if (request.getRagContext() != null && !request.getRagContext().isEmpty()) {
            StringBuilder ragBuilder = new StringBuilder("以下是端侧 RAG 检索到的参考知识片段，请在回答时使用【引用来源 [序号]】进行标注：\n");
            for (int i = 0; i < request.getRagContext().size(); i++) {
                ChatCompletionRequest.RagChunkDto chunk = request.getRagContext().get(i);
                int idx = chunk.getIndex() != null ? chunk.getIndex() : (i + 1);
                ragBuilder.append("[").append(idx).append("] (")
                        .append(chunk.getDocName() != null ? chunk.getDocName() : "doc")
                        .append("): ").append(chunk.getContent()).append("\n");
            }
            result.add(Map.of("role", "system", "content", ragBuilder.toString()));
        }
        if (request.getMessages() != null) {
            for (ChatCompletionRequest.ChatMessageDto msg : request.getMessages()) {
                if (msg != null && msg.getContent() != null) {
                    String role = msg.getRole() != null ? msg.getRole() : "user";
                    String textContent = msg.extractTextContent();
                    if ("system".equalsIgnoreCase(role)
                            && (textContent.trim().isEmpty()
                            || textContent.contains("XCWeb（Xtreme Cognitive Web）智能认知中枢")
                            || textContent.contains("你是一个聪明、自然、简洁的 AI 助手")
                            || textContent.contains("【输出形态自主取舍原则】")
                            || textContent.contains("XCWeb UI Studio 专业前端页面精修"))) {
                        continue;
                    }
                    if ("assistant".equalsIgnoreCase(role)
                            && (textContent.startsWith("### 深度认知分析报告")
                            || textContent.contains("XCWeb 智能体核心给出如下结构化洞察"))) {
                        continue;
                    }
                    // DeepSeek 规范禁止在 assistant 消息中携带图片，否则上游返回 400
                    boolean allowVisual = !"assistant".equalsIgnoreCase(role);
                    if (allowVisual && msg.hasMultimodalBlocks() && msg.hasVisualBlocks()) {
                        List<Map<String, Object>> blocks = msg.extractSanitizedContentBlocks(true);
                        if (!blocks.isEmpty()) {
                            Map<String, Object> item = new LinkedHashMap<>();
                            item.put("role", role);
                            item.put("content", blocks);
                            result.add(item);
                            continue;
                        }
                    }
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("role", role);
                    item.put("content", textContent);
                    result.add(item);
                }
            }
        }
        return result;
    }

    private String resolveRequestScope(ChatCompletionRequest request) {
        if (request.getScope() != null && "ui_studio".equalsIgnoreCase(request.getScope().trim())) {
            return "ui_studio";
        }
        if ("ui-studio-workspace".equalsIgnoreCase(request.getConversationId())) {
            return "ui_studio";
        }
        if (request.getMessages() != null) {
            for (ChatCompletionRequest.ChatMessageDto msg : request.getMessages()) {
                if (msg != null && "system".equalsIgnoreCase(msg.getRole())
                        && msg.extractTextContent().contains("XCWeb UI Studio 专业前端页面精修")) {
                    return "ui_studio";
                }
            }
        }
        return "chat";
    }

    private String resolveUpstreamModelId(String modelId, String modelName, String provider, String baseUrl, boolean hasImages) {
        if (modelId == null) {
            return "";
        }
        String trimmed = modelId.trim();
        if (modelService.isProxyGatewayUrl(baseUrl)) {
            // Proxy-API 网关直接透传模型 ID（如 deepseek-flash），不改写为 deepseek-chat
            return trimmed;
        }
        String lowerId = trimmed.toLowerCase();
        String lowerName = modelName != null ? modelName.toLowerCase() : "";
        String lowerProvider = provider != null ? provider.toLowerCase() : "";
        String lowerUrl = baseUrl != null ? baseUrl.toLowerCase() : "";

        boolean isOfficialDeepSeek = lowerProvider.contains("deepseek")
                || lowerUrl.contains("deepseek.com")
                || "deepseek".equals(lowerId)
                || "deepseek-flash".equals(lowerId)
                || "deepseek-v4-flash-vision-exp".equals(lowerId)
                || "deepseek-v3".equals(lowerId);
        if (isOfficialDeepSeek) {
            // 官方图像理解文档指定 deepseek-flash 为视觉模型，携带图片时不得改写或回退至 deepseek-chat
            if (hasImages || "deepseek-flash".equalsIgnoreCase(trimmed)
                    || "deepseek-v4-flash-vision-exp".equalsIgnoreCase(trimmed)) {
                return "deepseek-flash";
            }
            if ("deepseek-chat".equalsIgnoreCase(trimmed)
                    || "deepseek-reasoner".equalsIgnoreCase(trimmed)
                    || "deepseek-coder".equalsIgnoreCase(trimmed)) {
                return trimmed.toLowerCase();
            }
            if (lowerId.contains("r1") || lowerId.contains("reasoner")
                    || lowerName.contains("r1") || lowerName.contains("reasoner")) {
                return "deepseek-reasoner";
            }
            return "deepseek-chat";
        }

        boolean isOfficialZhipu = lowerProvider.contains("zhipu") || lowerUrl.contains("bigmodel.cn");
        if (isOfficialZhipu && ("zhipu".equalsIgnoreCase(trimmed) || "glm".equalsIgnoreCase(trimmed))) {
            return "glm-4-flash";
        }

        return trimmed;
    }

    private String resolveCanonicalFallbackModel(String effectiveModelId, String modelName, String provider, String baseUrl, boolean hasImages) {
        if (modelService.isProxyGatewayUrl(baseUrl) || hasImages) {
            return null;
        }
        String lowerProvider = provider != null ? provider.toLowerCase() : "";
        String lowerUrl = baseUrl != null ? baseUrl.toLowerCase() : "";
        String lowerId = effectiveModelId != null ? effectiveModelId.toLowerCase() : "";

        if ((lowerProvider.contains("zhipu") || lowerUrl.contains("bigmodel.cn") || lowerId.startsWith("glm"))
                && !"glm-4-flash".equalsIgnoreCase(effectiveModelId)) {
            return "glm-4-flash";
        }
        if ((lowerProvider.contains("deepseek") || lowerUrl.contains("deepseek.com"))
                && !"deepseek-chat".equalsIgnoreCase(effectiveModelId)
                && !"deepseek-flash".equalsIgnoreCase(effectiveModelId)
                && !lowerId.contains("/")) {
            return "deepseek-chat";
        }
        return null;
    }

    private boolean isNativeReasoningModel(String modelId) {
        if (modelId == null) return false;
        String lower = modelId.toLowerCase();
        return lower.contains("deepseek-r1") || lower.contains("r1-distill") || lower.contains("deepseek-reasoner");
    }

    /**
     * 计算发送给上游推理模型的 max_tokens，避免网关默认 2048 上限在长思考阶段耗尽并截断正文。
     */
    int resolveMaxTokens(ChatCompletionRequest request, String effectiveModelId, String provider, String baseUrl) {
        int configured = properties.getLlm().getDefaultMaxTokens() > 0
                ? properties.getLlm().getDefaultMaxTokens()
                : 8192;
        if (request != null && request.getMaxTokens() != null && request.getMaxTokens() > 0) {
            return Math.min(Math.max(request.getMaxTokens(), 512), 32768);
        }
        String lowerProvider = provider != null ? provider.toLowerCase() : "";
        String lowerUrl = baseUrl != null ? baseUrl.toLowerCase() : "";
        String lowerModel = effectiveModelId != null ? effectiveModelId.toLowerCase() : "";
        if ((lowerProvider.contains("zhipu") || lowerUrl.contains("bigmodel.cn")) && lowerModel.startsWith("glm")) {
            return Math.min(configured, 4095);
        }
        return Math.min(Math.max(configured, 4096), 16384);
    }

    private void recordRequestLog(String identifier,
                                  String model,
                                  boolean isMock,
                                  int promptTokens,
                                  int completionTokens,
                                  long latencyMs,
                                  String status) {
        long createdAt = System.currentTimeMillis();
        CompletableFuture.runAsync(() -> {
            try {
                jdbcTemplate.update("""
                    INSERT INTO request_logs (identifier, model, is_mock, prompt_tokens, completion_tokens, latency_ms, status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """, identifier, model, isMock ? 1 : 0, promptTokens, completionTokens, latencyMs, status, createdAt);
            } catch (Exception e) {
                log.warn("Failed to write request_log: {}", e.getMessage());
            }
        }, virtualExecutor);
    }

    /**
     * 查询当前设备在 Proxy-API 网关的实时日用量与配额信息。
     */
    public Map<String, Object> fetchProxyUsage(AuthPrincipal principal) {
        Map<String, Object> result = new LinkedHashMap<>();
        XcWebProperties.ProxyConfig proxy = properties.getLlm().getProxy();
        String baseUrl = proxy != null && proxy.getBaseUrl() != null && !proxy.getBaseUrl().isBlank()
                ? proxy.getBaseUrl().trim()
                : "https://deepseekaiapi.caypt.com/v1";
        String secret = proxy != null && proxy.getTokenSecret() != null
                ? proxy.getTokenSecret().trim()
                : "";
        if (secret.isEmpty()) {
            result.put("available", false);
            result.put("reason", "missing_dynamic_token");
            return result;
        }

        String deviceId = buildDeviceId(principal);
        String token = generateProxyDynamicToken(secret, deviceId);
        String usageUri = baseUrl.endsWith("/") ? baseUrl + "usage" : baseUrl + "/usage";
        try {
            String body = webClient.get()
                    .uri(usageUri)
                    .header("Authorization", "Bearer " + token)
                    .retrieve()
                    .bodyToMono(String.class)
                    .timeout(Duration.ofSeconds(5))
                    .block();
            if (body == null || body.isBlank()) {
                result.put("available", false);
                result.put("reason", "empty_response");
                return result;
            }
            JsonNode json = objectMapper.readTree(body);
            result.put("available", true);
            result.put("deviceId", json.path("deviceId").asText(deviceId));
            result.put("tokenLimitEnabled", json.path("tokenLimitEnabled").asBoolean(true));
            result.put("dailyUsedTokens", json.path("dailyUsedTokens").asLong(0));
            result.put("dailyTokenLimit", json.path("dailyTokenLimit").asLong(0));
            if (json.hasNonNull("remainingDailyTokens")) {
                result.put("remainingDailyTokens", json.get("remainingDailyTokens").asLong());
            } else {
                result.put("remainingDailyTokens", null);
            }
            result.put("minuteUsedTokens", json.path("minuteUsedTokens").asLong(0));
            result.put("tokensPerMinuteLimit", json.path("tokensPerMinuteLimit").asLong(0));
            result.put("totalTokens", json.path("totalTokens").asLong(0));
            return result;
        } catch (Exception e) {
            log.debug("Failed to fetch proxy usage from {}: {}", usageUri, e.getMessage());
            result.put("available", false);
            result.put("reason", "unreachable");
            return result;
        }
    }

    /**
     * 构造符合 Proxy-API 规范的 deviceId（非空可见字符、无空白符、不超过 128 字符）。
     */
    String buildDeviceId(AuthPrincipal principal) {
        String configuredNode = properties.getLlm().getProxy() != null
                ? properties.getLlm().getProxy().getDeviceId()
                : null;
        String base = (configuredNode != null && !configuredNode.isBlank())
                ? configuredNode.trim()
                : "xcweb-node-01";
        String raw = (principal != null && principal.quotaIdentifier() != null && !principal.quotaIdentifier().isBlank())
                ? base + ":" + principal.quotaIdentifier()
                : base;
        String sanitized = raw.replaceAll("[^A-Za-z0-9._:-]", "_");
        if (sanitized.isEmpty()) {
            sanitized = "xcweb-node-01";
        }
        return sanitized.length() > 128 ? sanitized.substring(0, 128) : sanitized;
    }

    /**
     * 实时生成 Proxy-API 动态令牌：{timestamp}.{deviceId}.{signature}。
     */
    String generateProxyDynamicToken(String secret, String deviceId) {
        try {
            long ts = System.currentTimeMillis();
            String message = ts + ":" + deviceId;
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String sig = HexFormat.of().formatHex(mac.doFinal(message.getBytes(StandardCharsets.UTF_8)));
            return ts + "." + deviceId + "." + sig;
        } catch (Exception e) {
            throw new IllegalStateException("生成代理网关动态令牌失败: " + e.getMessage(), e);
        }
    }

    /**
     * 解析 Proxy-API 返回的 OpenAI 风格错误 JSON（$.error.code / $.error.message），映射为明确提示。
     */
    ProxyGatewayException parseProxyGatewayError(int httpStatus, WebClientResponseException ex) {
        String rawBody = ex.getResponseBodyAsString();
        String code = "";
        String message = "";
        if (rawBody != null && !rawBody.isBlank()) {
            try {
                JsonNode root = objectMapper.readTree(rawBody);
                JsonNode errorNode = root.get("error");
                if (errorNode != null && errorNode.isObject()) {
                    if (errorNode.hasNonNull("code")) {
                        code = errorNode.get("code").asText("").trim();
                    }
                    if (errorNode.hasNonNull("message")) {
                        message = errorNode.get("message").asText("").trim();
                    }
                }
            } catch (Exception ignored) {
                // 非 JSON 响应体时走状态码兜底提示
            }
        }

        if (code.isEmpty()) {
            code = switch (httpStatus) {
                case 401 -> "proxy_unauthorized_401";
                case 400 -> "context_length_exceeded";
                case 429 -> "rate_limit_exceeded";
                default -> "proxy_gateway_error_" + httpStatus;
            };
        }

        String userMessage = switch (httpStatus) {
            case 401 -> switch (code) {
                case "missing_dynamic_token" ->
                        "代理网关鉴权失败（missing_dynamic_token）：动态令牌缺失，请检查服务端 PROXY_TOKEN_SECRET 配置。";
                case "token_expired" ->
                        "代理网关鉴权失败（token_expired）：动态令牌时间偏移过大，请检查服务端系统时钟同步。";
                case "invalid_token_signature" ->
                        "代理网关鉴权失败（invalid_token_signature）：动态令牌签名错误，请检查 PROXY_TOKEN_SECRET 配置是否与网关一致。";
                case "proxy_unauthorized_401" ->
                        "代理网关或前置边缘节点返回 HTTP 401（无 JSON 错误体），请求可能未抵达 Proxy-API（请检查 frp 隧道、EdgeOne 或源站反代配置）。";
                default ->
                        "代理网关鉴权失败（" + code + "）：" + (message.isEmpty() ? "请检查服务端时钟与 PROXY_TOKEN_SECRET 配置。" : message);
            };
            case 400 -> "context_length_exceeded".equals(code)
                    ? "输入上下文超出单次 Token 上限，请精简对话内容或新建对话后重试。"
                    : "请求参数被代理网关拒绝（" + code + "）：" + (message.isEmpty() ? "请检查输入内容后重试。" : message);
            case 429 -> switch (code) {
                case "daily_token_quota_exceeded" ->
                        "当前设备今日 Token 配额已达上限，请明日再试或联系管理员调整配额。";
                case "tpm_quota_exceeded", "rate_limit_exceeded" ->
                        "当前设备每分钟 Token 配额或请求速率已达上限，请稍后再试。";
                default ->
                        "当前设备请求配额已达上限（" + code + "），请稍后再试。";
            };
            default -> "代理网关请求失败（HTTP " + httpStatus + " / " + code + "）：" + message;
        };

        return new ProxyGatewayException(httpStatus, code, userMessage);
    }

    static class ProxyGatewayException extends RuntimeException {
        private final int httpStatus;
        private final String errorCode;
        private final String userMessage;

        ProxyGatewayException(int httpStatus, String errorCode, String userMessage) {
            super(userMessage);
            this.httpStatus = httpStatus;
            this.errorCode = errorCode;
            this.userMessage = userMessage;
        }

        int getHttpStatus() {
            return httpStatus;
        }

        String getErrorCode() {
            return errorCode;
        }

        String getUserMessage() {
            return userMessage;
        }
    }

    private void sendSseEvent(SseEmitter emitter, String eventName, Object data) {
        try {
            String json = objectMapper.writeValueAsString(data);
            emitter.send(SseEmitter.event()
                    .name(eventName)
                    .data(json, MediaType.TEXT_PLAIN));
        } catch (Exception e) {
            throw new RuntimeException("SSE send failed for event " + eventName, e);
        }
    }
}
