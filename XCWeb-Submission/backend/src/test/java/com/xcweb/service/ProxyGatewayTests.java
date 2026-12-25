package com.xcweb.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.xcweb.config.XcWebProperties;
import com.xcweb.dto.ChatCompletionRequest;
import com.xcweb.security.AuthPrincipal;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.core.io.buffer.DefaultDataBufferFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.ExchangeFunction;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class ProxyGatewayTests {

    private ChatStreamService createService(XcWebProperties props) {
        ObjectMapper mapper = new ObjectMapper();
        ModelService modelService = new ModelService(props, new JdbcTemplate());
        return new ChatStreamService(
                props,
                modelService,
                null,
                WebClient.builder().build(),
                new JdbcTemplate(),
                mapper
        );
    }

    @Test
    @DisplayName("Proxy-API 动态令牌应按 {timestamp}.{deviceId}.{hmacSha256Hex} 实时生成")
    void testGenerateProxyDynamicToken() throws Exception {
        XcWebProperties props = new XcWebProperties();
        props.getLlm().getProxy().setDeviceId("xcweb-node-01");
        ChatStreamService service = createService(props);

        AuthPrincipal principal = new AuthPrincipal(7L, "dev", "dev@xcweb.local", null, null, "dev", 0L);
        String deviceId = service.buildDeviceId(principal);
        assertEquals("xcweb-node-01:user:7", deviceId);
        assertFalse(deviceId.matches(".*\\s+.*"));
        assertTrue(deviceId.length() <= 128);

        String secret = "test-proxy-secret-key-2026";
        String token = service.generateProxyDynamicToken(secret, deviceId);
        String[] parts = token.split("\\.");
        assertEquals(3, parts.length);
        assertTrue(parts[0].matches("\\d{13}"));
        assertEquals(deviceId, parts[1]);
        assertTrue(parts[2].matches("[0-9a-f]{64}"));

        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        String expectedSig = HexFormat.of().formatHex(
                mac.doFinal((parts[0] + ":" + parts[1]).getBytes(StandardCharsets.UTF_8))
        );
        assertEquals(expectedSig, parts[2]);
    }

    @Test
    @DisplayName("Proxy-API deviceId 应过滤空白符并截断至 128 字符")
    void testBuildDeviceIdSanitizationAndTruncation() {
        XcWebProperties props = new XcWebProperties();
        props.getLlm().getProxy().setDeviceId("xcweb node 01");
        ChatStreamService service = createService(props);

        String longGuest = "g".repeat(200);
        AuthPrincipal principal = new AuthPrincipal(null, null, null, longGuest, null, "guest", 0L);
        String deviceId = service.buildDeviceId(principal);

        assertEquals(128, deviceId.length());
        assertFalse(deviceId.matches(".*\\s+.*"));
        assertTrue(deviceId.startsWith("xcweb_node_01:guest:"));
    }

    @Test
    @DisplayName("Proxy-API 错误响应解析应精准映射 401/400/429 错误码与提示")
    void testParseProxyGatewayErrors() {
        XcWebProperties props = new XcWebProperties();
        ChatStreamService service = createService(props);

        WebClientResponseException ex401 = WebClientResponseException.create(
                HttpStatus.UNAUTHORIZED.value(),
                "Unauthorized",
                HttpHeaders.EMPTY,
                "{\"error\":{\"code\":\"invalid_token_signature\",\"message\":\"bad sig\"}}".getBytes(StandardCharsets.UTF_8),
                StandardCharsets.UTF_8
        );
        ChatStreamService.ProxyGatewayException p401 = service.parseProxyGatewayError(401, ex401);
        assertEquals("invalid_token_signature", p401.getErrorCode());
        assertTrue(p401.getUserMessage().contains("PROXY_TOKEN_SECRET"));

        WebClientResponseException ex400 = WebClientResponseException.create(
                HttpStatus.BAD_REQUEST.value(),
                "Bad Request",
                HttpHeaders.EMPTY,
                "{\"error\":{\"code\":\"context_length_exceeded\",\"message\":\"too long\"}}".getBytes(StandardCharsets.UTF_8),
                StandardCharsets.UTF_8
        );
        ChatStreamService.ProxyGatewayException p400 = service.parseProxyGatewayError(400, ex400);
        assertEquals("context_length_exceeded", p400.getErrorCode());
        assertTrue(p400.getUserMessage().contains("精简对话"));

        WebClientResponseException ex429 = WebClientResponseException.create(
                HttpStatus.TOO_MANY_REQUESTS.value(),
                "Too Many Requests",
                HttpHeaders.EMPTY,
                "{\"error\":{\"code\":\"daily_token_quota_exceeded\",\"message\":\"quota exceeded\"}}".getBytes(StandardCharsets.UTF_8),
                StandardCharsets.UTF_8
        );
        ChatStreamService.ProxyGatewayException p429 = service.parseProxyGatewayError(429, ex429);
        assertEquals("daily_token_quota_exceeded", p429.getErrorCode());
        assertTrue(p429.getUserMessage().contains("今日 Token 配额"));
    }

    @Test
    @DisplayName("环境变量存在 DeepSeek API Key 时应优先直连官方接口且不被代理网关覆盖")
    void testEnvApiKeyTakesPriorityOverProxyGateway() {
        XcWebProperties props = new XcWebProperties();
        props.getLlm().getProxy().setTokenSecret("proxy-secret-should-not-win");
        props.getLlm().getProxy().setBaseUrl("https://deepseekaiapi.caypt.com/v1");

        XcWebProperties.PresetModel preset = new XcWebProperties.PresetModel();
        preset.setId("deepseek-flash");
        preset.setName("DeepSeek");
        preset.setProvider("DeepSeek");
        preset.setEnabled(true);
        props.getLlm().getModels().add(preset);

        XcWebProperties.ProviderConfig dsCfg = new XcWebProperties.ProviderConfig();
        dsCfg.setBaseUrl("https://deepseekaiapi.caypt.com/v1");
        dsCfg.setApiKey("sk-env-priority-key");
        props.getLlm().getProviders().put("deepseek", dsCfg);

        ModelService modelService = new ModelService(props, new JdbcTemplate());
        ModelService.EffectiveModelConfig cfg = modelService.getEffectiveModelConfig("deepseek-flash");
        assertEquals("sk-env-priority-key", cfg.getApiKey());
        assertEquals("https://api.deepseek.com/v1", cfg.getBaseUrl());
        assertFalse(modelService.isProxyGatewayUrl(cfg.getBaseUrl()));
    }

    @Test
    @DisplayName("Proxy-API 网关 URL 识别应覆盖默认与自定义域名")
    void testIsProxyGatewayUrl() {
        XcWebProperties props = new XcWebProperties();
        ModelService modelService = new ModelService(props, new JdbcTemplate());
        assertTrue(modelService.isProxyGatewayUrl("https://deepseekaiapi.caypt.com/v1"));
        assertTrue(modelService.isProxyGatewayUrl("https://deepseekaiapi.caypt.com/proxy/deepseek/v1"));
        assertFalse(modelService.isProxyGatewayUrl("https://api.deepseek.com/v1"));
    }

    @Test
    @DisplayName("默认 max_tokens 应提升至 8192 并精简思考阶段约束，防止 DeepSeek 在思考中耗尽配额")
    void testResolveMaxTokensAndCompactThinkingPrompt() {
        XcWebProperties props = new XcWebProperties();
        ChatStreamService service = createService(props);

        ChatCompletionRequest req = new ChatCompletionRequest();
        req.setModel("deepseek-flash");
        req.setEnableThinking(true);
        req.setEnableCardMode(true);
        ChatCompletionRequest.ChatMessageDto userMsg = new ChatCompletionRequest.ChatMessageDto();
        userMsg.setRole("user");
        userMsg.setContent("帮我推荐几个缓解久坐肩颈疲劳的 5 分钟办公室拉伸动作");
        req.setMessages(java.util.List.of(userMsg));

        int deepseekMax = service.resolveMaxTokens(req, "deepseek-flash", "DeepSeek", "https://deepseekaiapi.caypt.com/v1");
        assertEquals(8192, deepseekMax);

        int zhipuMax = service.resolveMaxTokens(req, "glm-4-flash", "ZhipuAI", "https://open.bigmodel.cn/api/paas/v4");
        assertEquals(4095, zhipuMax);

        req.setMaxTokens(6144);
        assertEquals(6144, service.resolveMaxTokens(req, "deepseek-flash", "DeepSeek", "https://deepseekaiapi.caypt.com/v1"));

        var upstreamMessages = service.buildUpstreamMessages(req);
        String systemPrompt = String.valueOf(upstreamMessages.get(0).get("content"));
        assertTrue(systemPrompt.length() < 1300, "精简后系统提示词长度应控制在合理范围，当前为 " + systemPrompt.length());
        assertTrue(systemPrompt.contains("严禁在思考内编写 CSS/HTML/JS 代码草案"));
    }

    @Test
    @DisplayName("真实上游开启 Agent 与端侧 RAG 时应推送实测 agent_step，并在中途异常时透传 interrupted")
    @SuppressWarnings("unchecked")
    void testRealUpstreamAgentStepsAndInterruptedPropagation() {
        XcWebProperties props = new XcWebProperties();
        props.getLlm().getProxy().setTokenSecret("test-proxy-secret-key-2026");

        XcWebProperties.PresetModel preset = new XcWebProperties.PresetModel();
        preset.setId("deepseek-flash");
        preset.setName("DeepSeek");
        preset.setProvider("DeepSeek");
        preset.setSupportsThinking(true);
        preset.setEnabled(true);
        props.getLlm().getModels().add(preset);

        XcWebProperties.ProviderConfig deepseekCfg = new XcWebProperties.ProviderConfig();
        deepseekCfg.setBaseUrl("https://deepseekaiapi.caypt.com/v1");
        props.getLlm().getProviders().put("deepseek", deepseekCfg);

        String sseChunk1 = "data: {\"choices\":[{\"delta\":{\"content\":\"前段正文\"}}]}\n\n";
        DataBuffer buf1 = DefaultDataBufferFactory.sharedInstance.wrap(sseChunk1.getBytes(StandardCharsets.UTF_8));
        Flux<DataBuffer> interruptedFlux = Flux.just(buf1)
                .concatWith(Mono.delay(Duration.ofMillis(60))
                        .flatMap(ignored -> Mono.error(new RuntimeException("simulated upstream reset"))));

        ExchangeFunction interruptedExchange = request -> Mono.just(
                ClientResponse.create(HttpStatus.OK)
                        .header(HttpHeaders.CONTENT_TYPE, MediaType.TEXT_EVENT_STREAM_VALUE)
                        .body(interruptedFlux)
                        .build()
        );

        ObjectMapper mapper = new ObjectMapper();
        ModelService modelService = new ModelService(props, new JdbcTemplate());
        ChatStreamService service = new ChatStreamService(
                props,
                modelService,
                null,
                WebClient.builder().exchangeFunction(interruptedExchange).build(),
                new JdbcTemplate(),
                mapper
        );

        ChatCompletionRequest req = new ChatCompletionRequest();
        req.setModel("deepseek-flash");
        req.setEnableAgent(true);
        ChatCompletionRequest.ChatMessageDto userMsg = new ChatCompletionRequest.ChatMessageDto();
        userMsg.setRole("user");
        userMsg.setContent("测试实测 Agent 时间轴");
        req.setMessages(List.of(userMsg));

        ChatCompletionRequest.RagChunkDto ragChunk = new ChatCompletionRequest.RagChunkDto();
        ragChunk.setIndex(1);
        ragChunk.setDocName("XCWeb_2026_技术白皮书.md");
        ragChunk.setContent("XCWeb 使用三层隔离沙箱保护安全。");
        ragChunk.setScore(0.95);
        req.setRagContext(List.of(ragChunk));

        List<String> eventNames = new ArrayList<>();
        List<Map<String, Object>> eventPayloads = new ArrayList<>();
        AuthPrincipal principal = new AuthPrincipal(9L, "tester", "t@xcweb.local", null, null, "user", 0L);

        boolean ok = service.streamFromUpstream(
                (name, payload) -> {
                    eventNames.add(name);
                    eventPayloads.add((Map<String, Object>) payload);
                },
                () -> {},
                principal,
                "127.0.0.1",
                req,
                "req-test-1",
                "deepseek-flash",
                "DeepSeek",
                120,
                System.currentTimeMillis()
        );

        assertTrue(ok);
        assertTrue(eventNames.contains("meta"));
        assertTrue(eventNames.contains("agent_step"));
        long agentCount = eventNames.stream().filter("agent_step"::equals).count();
        assertEquals(4, agentCount, "包含 RAG 与合成收尾的真实上游链路应输出 4 个实测 Agent 步骤");

        int doneIdx = eventNames.lastIndexOf("done");
        assertTrue(doneIdx >= 0);
        assertEquals("interrupted", eventPayloads.get(doneIdx).get("finishReason"));
    }

    @Test
    @DisplayName("DeepSeek 视觉多模态：保留 user 图片块与 file_id，剔除 assistant 图片并限制 Token 估算")
    void testDeepSeekVisionMultimodalAndRouting() {
        XcWebProperties props = new XcWebProperties();
        XcWebProperties.ProviderConfig dsCfg = new XcWebProperties.ProviderConfig();
        dsCfg.setBaseUrl("https://api.deepseek.com");
        dsCfg.setApiKey("sk-test-direct");
        props.getLlm().getProviders().put("deepseek", dsCfg);
        ObjectMapper mapper = new ObjectMapper();
        ModelService modelService = new ModelService(props, new JdbcTemplate());
        ChatStreamService streamService = new ChatStreamService(
                props, modelService, null, WebClient.builder().build(), new JdbcTemplate(), mapper
        );
        QuotaService quotaService = new QuotaService(new JdbcTemplate(), props);

        String validPng = "data:image/png;base64," + "A".repeat(4096);
        ChatCompletionRequest req = new ChatCompletionRequest();
        req.setModel("deepseek-flash");

        ChatCompletionRequest.ChatMessageDto userMsg = new ChatCompletionRequest.ChatMessageDto(
                "user",
                List.of(
                        Map.of("type", "text", "text", "请分析这张截图"),
                        Map.of("type", "image_url", "image_url", Map.of("url", validPng, "detail", "high")),
                        Map.of("type", "image_url", "image_url", Map.of("url", "data:image/svg+xml;base64,PHN2Zz4=")),
                        Map.of("type", "file", "file_id", "file-api-123456"),
                        Map.of("type", "file", "file_id", "file-api-conflict", "file_data", "AAAA")
                )
        );
        ChatCompletionRequest.ChatMessageDto assistantMsg = new ChatCompletionRequest.ChatMessageDto(
                "assistant",
                List.of(
                        Map.of("type", "text", "text", "这是分析结果"),
                        Map.of("type", "image_url", "image_url", Map.of("url", validPng))
                )
        );
        req.setMessages(List.of(userMsg, assistantMsg));

        List<Map<String, Object>> upstream = streamService.buildUpstreamMessages(req);
        assertEquals(3, upstream.size()); // system + user + assistant

        Object userContent = upstream.get(1).get("content");
        assertInstanceOf(List.class, userContent);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> userBlocks = (List<Map<String, Object>>) userContent;
        assertEquals(3, userBlocks.size(), "应过滤 SVG 图片及 file_id/file_data 冲突块");
        assertEquals("text", userBlocks.get(0).get("type"));
        assertEquals("image_url", userBlocks.get(1).get("type"));
        assertEquals("file", userBlocks.get(2).get("type"));

        Object assistantContent = upstream.get(2).get("content");
        assertInstanceOf(String.class, assistantContent, "assistant 消息必须剥离图片避免上游 400");
        assertEquals("这是分析结果", assistantContent);

        // Token 估算不应按 4096 base64 字符暴涨
        int estTokens = quotaService.estimateContextTokens(req);
        assertTrue(estTokens > 1500 && estTokens < 2000, "估算 Token 应接近 1024(high)+512(file)+文本，实际: " + estTokens);
    }

    @Test
    @DisplayName("直连官方 DeepSeek 携带图片时应保留/升级为 deepseek-flash 而非改写为 deepseek-chat")
    void testDirectOfficialDeepSeekPreservesFlashForVision() {
        XcWebProperties props = new XcWebProperties();
        XcWebProperties.ProviderConfig dsCfg = new XcWebProperties.ProviderConfig();
        dsCfg.setBaseUrl("https://api.deepseek.com");
        dsCfg.setApiKey("sk-test-direct");
        props.getLlm().getProviders().put("deepseek", dsCfg);
        XcWebProperties.PresetModel chatPreset = new XcWebProperties.PresetModel();
        chatPreset.setId("deepseek-chat");
        chatPreset.setName("DeepSeek Chat");
        chatPreset.setProvider("DeepSeek");
        chatPreset.setEnabled(true);
        props.getLlm().setModels(List.of(chatPreset));
        ObjectMapper mapper = new ObjectMapper();
        java.util.concurrent.atomic.AtomicReference<String> capturedBody = new java.util.concurrent.atomic.AtomicReference<>("");

        ExchangeFunction captureExchange = clientRequest -> {
            capturedBody.set(clientRequest.body().toString());
            DataBuffer buf = new DefaultDataBufferFactory().wrap(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"识别成功\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
                            .getBytes(StandardCharsets.UTF_8)
            );
            return Mono.just(ClientResponse.create(HttpStatus.OK)
                    .header(HttpHeaders.CONTENT_TYPE, MediaType.TEXT_EVENT_STREAM_VALUE)
                    .body(Flux.just(buf))
                    .build());
        };

        ModelService modelService = new ModelService(props, new JdbcTemplate());
        ChatStreamService streamService = new ChatStreamService(
                props,
                modelService,
                null,
                WebClient.builder().exchangeFunction(captureExchange).build(),
                new JdbcTemplate(),
                mapper
        );

        ChatCompletionRequest req = new ChatCompletionRequest();
        req.setModel("deepseek-chat");
        req.setMessages(List.of(new ChatCompletionRequest.ChatMessageDto(
                "user",
                List.of(
                        Map.of("type", "text", "text", "图中有什么"),
                        Map.of("type", "image_url", "image_url", Map.of("url", "https://example.com/demo.png"))
                )
        )));

        List<Map<String, Object>> metaEvents = new ArrayList<>();
        boolean ok = streamService.streamFromUpstream(
                (name, payload) -> {
                    if ("meta".equals(name)) {
                        @SuppressWarnings("unchecked")
                        Map<String, Object> m = (Map<String, Object>) payload;
                        metaEvents.add(m);
                    }
                },
                () -> {},
                new AuthPrincipal(1L, "tester", "t@xcweb.local", null, null, "user", 0L),
                "127.0.0.1",
                req,
                "req-vision-1",
                "deepseek-chat",
                "DeepSeek",
                520,
                System.currentTimeMillis()
        );
        assertTrue(ok);
        assertFalse(metaEvents.isEmpty());
        assertEquals("deepseek-flash", metaEvents.get(0).get("model"));
    }

    @Test
    @DisplayName("独立 Skills 注册表应按渐进式策略加载并隔离三层系统提示词")
    void testSkillRegistryProgressiveDisclosureAndPromptLayering() {
        SkillRegistryService registry = new SkillRegistryService();
        List<String> ids = registry.getAllSkills().stream()
                .map(SkillRegistryService.SkillDefinition::id)
                .toList();
        assertTrue(ids.contains("markdown_format"));
        assertTrue(ids.contains("code_block_protocol"));
        assertTrue(ids.contains("html_card"));
        assertTrue(ids.contains("html_page"));
        assertTrue(ids.contains("ask_user"));

        // 普通问候只常驻轻量目录与 markdown_format，不注入重型卡片/网页/提问/代码全文
        List<String> greetingActive = registry.resolveActivatedSkills("你好", true).stream()
                .map(SkillRegistryService.SkillDefinition::id)
                .toList();
        assertTrue(greetingActive.contains("markdown_format"));
        assertFalse(greetingActive.contains("code_block_protocol"));
        assertFalse(greetingActive.contains("html_card"));
        assertFalse(greetingActive.contains("html_page"));
        assertFalse(greetingActive.contains("ask_user"));

        // 程序代码关键词触发 code_block_protocol Level 2 与 Level 3 tags.md 参考文档
        String cppSkillPrompt = registry.buildSkillInstructions("chat", "请用 C++ 写个快速排序算法", true, List.of(), List.of());
        assertTrue(cppSkillPrompt.contains("程序代码标注规范"));
        assertTrue(cppSkillPrompt.contains("tags.md"));

        // 卡片模式开启且命中卡片触发词时加载 html_card；关闭时不加载
        List<String> cardActiveOn = registry.resolveActivatedSkills("帮我做个拉伸动作清单", true).stream()
                .map(SkillRegistryService.SkillDefinition::id)
                .toList();
        assertTrue(cardActiveOn.contains("html_card"));
        List<String> cardActiveOff = registry.resolveActivatedSkills("帮我做个拉伸动作清单", false).stream()
                .map(SkillRegistryService.SkillDefinition::id)
                .toList();
        assertFalse(cardActiveOff.contains("html_card"));

        // 明确要求完整网页时按需加载 html_page；@ask_user 显式触发 ask_user
        List<String> pageActive = registry.resolveActivatedSkills("帮我写一个完整网页仪表盘", true).stream()
                .map(SkillRegistryService.SkillDefinition::id)
                .toList();
        assertTrue(pageActive.contains("html_page"));
        List<String> askActive = registry.resolveActivatedSkills("@ask_user 帮我挑电脑", true).stream()
                .map(SkillRegistryService.SkillDefinition::id)
                .toList();
        assertTrue(askActive.contains("ask_user"));

        // 三层装配：旧版平台大文本被去重过滤，用户简短个性化偏好追加在平台层之后
        XcWebProperties props = new XcWebProperties();
        ChatStreamService streamService = createService(props);
        ChatCompletionRequest req = new ChatCompletionRequest();
        req.setModel("deepseek-flash");
        req.setEnableThinking(true);
        req.setEnableCardMode(true);
        req.setMessages(List.of(
                new ChatCompletionRequest.ChatMessageDto("system", "【输出形态自主取舍原则】旧版冗余全文"),
                new ChatCompletionRequest.ChatMessageDto("system", "请用简洁英文回答"),
                new ChatCompletionRequest.ChatMessageDto("user", "你好")
        ));
        var upstream = streamService.buildUpstreamMessages(req);
        assertEquals(3, upstream.size());
        assertEquals("system", upstream.get(0).get("role"));
        assertTrue(String.valueOf(upstream.get(0).get("content")).contains("可用内置 Skills"));
        assertEquals("system", upstream.get(1).get("role"));
        assertEquals("请用简洁英文回答", upstream.get(1).get("content"));
        assertEquals("user", upstream.get(2).get("role"));

        // Level 3 参考文档按需加载：普通清单不加载 patterns.md，复杂计时器触发加载 patterns.md
        String lightCardPrompt = registry.buildSkillInstructions("chat", "帮我做个拉伸动作清单", true, List.of(), List.of());
        assertTrue(lightCardPrompt.contains("Skill: 透明分体式微卡片"));
        assertFalse(lightCardPrompt.contains("patterns.md"));
        String deepCardPrompt = registry.buildSkillInstructions("chat", "帮我做个番茄钟计时器", true, List.of(), List.of());
        assertTrue(deepCardPrompt.contains("patterns.md"));

        // 治理权限：用户禁用可选技能 html_card 生效，但试图禁用 locked 技能 markdown_format 必须被忽略
        List<String> governed = registry.resolveActivatedSkills("chat", "帮我做个番茄钟计时器", true, List.of("html_card", "markdown_format")).stream()
                .map(SkillRegistryService.SkillDefinition::id)
                .toList();
        assertFalse(governed.contains("html_card"));
        assertTrue(governed.contains("markdown_format"));

        // Subagent 作用域隔离：ui_studio 仅加载 ui_studio_patch 与 operations.md，绝不混入主对话 html_card
        ChatCompletionRequest studioReq = new ChatCompletionRequest();
        studioReq.setScope("ui_studio");
        studioReq.setModel("deepseek-flash");
        studioReq.setMessages(List.of(
                new ChatCompletionRequest.ChatMessageDto("system", "你是 XCWeb UI Studio 专业前端页面精修 Agent"),
                new ChatCompletionRequest.ChatMessageDto("user", "优化卡片间距")
        ));
        var studioUpstream = streamService.buildUpstreamMessages(studioReq);
        assertEquals(2, studioUpstream.size());
        String studioSys = String.valueOf(studioUpstream.get(0).get("content"));
        assertTrue(studioSys.contains("scope=ui_studio"));
        assertTrue(studioSys.contains("ui_studio_patch"));
        assertTrue(studioSys.contains("operations.md"));
        assertFalse(studioSys.contains("html_card"));
        assertFalse(studioSys.contains("markdown_format"));

        // 空响应体 401 不得再误报为 invalid_token_signature
        org.springframework.web.reactive.function.client.WebClientResponseException empty401 =
                org.springframework.web.reactive.function.client.WebClientResponseException.create(
                        401, "Unauthorized", org.springframework.http.HttpHeaders.EMPTY,
                        new byte[0], StandardCharsets.UTF_8);
        ChatStreamService.ProxyGatewayException parsed = streamService.parseProxyGatewayError(401, empty401);
        assertEquals("proxy_unauthorized_401", parsed.getErrorCode());
        assertTrue(parsed.getUserMessage().contains("无 JSON 错误体"));
    }
}
