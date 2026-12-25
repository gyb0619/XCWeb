package com.xcweb.service;

import com.xcweb.config.XcWebProperties;
import com.xcweb.exception.ApiException;
import com.xcweb.security.AuthPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

@Service
public class ModelService {

    private static final Logger log = LoggerFactory.getLogger(ModelService.class);
    private static final String ENV_CIPHER_PREFIX = "ENC_ENV:";
    private static final String DB_CIPHER_PREFIX = "ENC_DB_V1:";
    private static final String OFFICIAL_DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";
    // 主工程保留代理网关默认路由；独立上交版置为 true 以优先使用环境变量直连密钥
    private static final boolean ENV_KEY_OVERRIDES_PROXY = false;

    private final XcWebProperties properties;
    private final JdbcTemplate jdbcTemplate;
    private final SecureRandom secureRandom = new SecureRandom();
    private final Map<String, Map<String, String>> detectedEnvKeyVault = new ConcurrentHashMap<>();
    private final HttpClient probeHttpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(4))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();

    public ModelService(XcWebProperties properties, JdbcTemplate jdbcTemplate) {
        this.properties = properties;
        this.jdbcTemplate = jdbcTemplate;
    }

    private SecretKeySpec getEnvEncryptionKey() throws Exception {
        String secret = properties.getSecurity() != null && properties.getSecurity().getJwtSecret() != null
                ? properties.getSecurity().getJwtSecret()
                : "xcweb-default-env-vault-secret";
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(secret.getBytes(StandardCharsets.UTF_8));
        return new SecretKeySpec(hash, "AES");
    }

    /**
     * 获取模型 API Key 落盘加密密钥：优先使用独立环境变量 XCWEB_DATA_KEY，未配置时域分离派生。
     */
    private SecretKeySpec getDbDataEncryptionKey() throws Exception {
        XcWebProperties.Security sec = properties.getSecurity();
        String dataKey = sec != null && sec.getDataEncryptionKey() != null ? sec.getDataEncryptionKey().trim() : "";
        String material;
        if (!dataKey.isEmpty()) {
            material = dataKey;
        } else {
            String jwt = sec != null && sec.getJwtSecret() != null ? sec.getJwtSecret() : "xcweb-default-data-secret";
            material = jwt + "|xcweb-model-api-key-v1";
        }
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(material.getBytes(StandardCharsets.UTF_8));
        return new SecretKeySpec(hash, "AES");
    }

    public String encryptDbApiKey(String modelId, String plainKey) {
        if (plainKey == null || plainKey.isBlank()) {
            return "";
        }
        String trimmed = plainKey.trim();
        if (trimmed.startsWith(DB_CIPHER_PREFIX)) {
            return trimmed;
        }
        try {
            byte[] iv = new byte[12];
            secureRandom.nextBytes(iv);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, getDbDataEncryptionKey(), new GCMParameterSpec(128, iv));
            if (modelId != null && !modelId.isBlank()) {
                cipher.updateAAD(modelId.getBytes(StandardCharsets.UTF_8));
            }
            byte[] encrypted = cipher.doFinal(trimmed.getBytes(StandardCharsets.UTF_8));
            byte[] combined = new byte[iv.length + encrypted.length];
            System.arraycopy(iv, 0, combined, 0, iv.length);
            System.arraycopy(encrypted, 0, combined, iv.length, encrypted.length);
            return DB_CIPHER_PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(combined);
        } catch (Exception e) {
            throw new IllegalStateException("加密模型 API Key 失败: " + e.getMessage(), e);
        }
    }

    public String decryptDbApiKey(String modelId, String storedValue) {
        if (storedValue == null || storedValue.isBlank()) {
            return "";
        }
        String trimmed = storedValue.trim();
        if (!trimmed.startsWith(DB_CIPHER_PREFIX)) {
            // 兼容历史明文记录，下次保存时自动升级为 ENC_DB_V1 密文
            return trimmed;
        }
        try {
            byte[] combined = Base64.getUrlDecoder().decode(trimmed.substring(DB_CIPHER_PREFIX.length()));
            if (combined.length <= 12) {
                return "";
            }
            byte[] iv = Arrays.copyOfRange(combined, 0, 12);
            byte[] cipherBytes = Arrays.copyOfRange(combined, 12, combined.length);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getDbDataEncryptionKey(), new GCMParameterSpec(128, iv));
            if (modelId != null && !modelId.isBlank()) {
                cipher.updateAAD(modelId.getBytes(StandardCharsets.UTF_8));
            }
            return new String(cipher.doFinal(cipherBytes), StandardCharsets.UTF_8).trim();
        } catch (Exception e) {
            log.warn("Failed decrypting stored api_key for model={}: {}", modelId, e.getMessage());
            return "";
        }
    }

    public String encryptTempEnvKey(String varName, String plainKey) {
        if (plainKey == null || plainKey.isBlank()) {
            return "";
        }
        try {
            byte[] iv = new byte[12];
            secureRandom.nextBytes(iv);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, getEnvEncryptionKey(), new GCMParameterSpec(128, iv));
            if (varName != null && !varName.isBlank()) {
                cipher.updateAAD(varName.getBytes(StandardCharsets.UTF_8));
            }
            byte[] encrypted = cipher.doFinal(plainKey.trim().getBytes(StandardCharsets.UTF_8));
            byte[] combined = new byte[iv.length + encrypted.length];
            System.arraycopy(iv, 0, combined, 0, iv.length);
            System.arraycopy(encrypted, 0, combined, iv.length, encrypted.length);
            String token = Base64.getUrlEncoder().withoutPadding().encodeToString(combined);
            return ENV_CIPHER_PREFIX + varName + ":" + token;
        } catch (Exception e) {
            throw new IllegalStateException("加密临时系统环境变量失败: " + e.getMessage(), e);
        }
    }

    public String decryptTempEnvKeyIfNeeded(String rawValue) {
        if (rawValue == null) {
            return "";
        }
        String trimmed = rawValue.trim();
        if (!trimmed.startsWith(ENV_CIPHER_PREFIX)) {
            return trimmed;
        }
        String rest = trimmed.substring(ENV_CIPHER_PREFIX.length());
        int sepIdx = rest.indexOf(':');
        if (sepIdx <= 0 || sepIdx >= rest.length() - 1) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ENV_TOKEN", "加密环境变量令牌格式无效，请重新读取系统环境变量");
        }
        String varName = rest.substring(0, sepIdx);
        String payload = rest.substring(sepIdx + 1);
        try {
            byte[] combined = Base64.getUrlDecoder().decode(payload);
            if (combined.length <= 12) {
                throw new IllegalArgumentException("Ciphertext too short");
            }
            byte[] iv = Arrays.copyOfRange(combined, 0, 12);
            byte[] cipherBytes = Arrays.copyOfRange(combined, 12, combined.length);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getEnvEncryptionKey(), new GCMParameterSpec(128, iv));
            cipher.updateAAD(varName.getBytes(StandardCharsets.UTF_8));
            byte[] plainBytes = cipher.doFinal(cipherBytes);
            return new String(plainBytes, StandardCharsets.UTF_8).trim();
        } catch (Exception e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ENV_TOKEN", "解密临时环境变量「" + varName + "」失败，请重新点击授权读取系统变量");
        }
    }

    private boolean canImportEnv(AuthPrincipal principal) {
        if (isAdmin(principal)) {
            return true;
        }
        return isFormalUser(principal) && properties.getLlm() != null && properties.getLlm().isAllowUserEnvImport();
    }

    private String resolveAndAssertEnvTokenBaseUrl(String rawApiKey, String baseUrl, AuthPrincipal principal) {
        if (rawApiKey == null || !rawApiKey.trim().startsWith(ENV_CIPHER_PREFIX)) {
            return baseUrl;
        }
        if (isAdmin(principal)) {
            return baseUrl;
        }
        if (!canImportEnv(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "当前公网多用户模式仅允许管理员使用服务端环境变量加密令牌");
        }
        String rest = rawApiKey.trim().substring(ENV_CIPHER_PREFIX.length());
        int sepIdx = rest.indexOf(':');
        if (sepIdx <= 0) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ENV_TOKEN", "加密环境变量令牌格式无效，请重新读取系统环境变量");
        }
        String varName = rest.substring(0, sepIdx);
        EnvProviderMeta meta = inferProviderMeta(varName);
        String cleanBase = baseUrl != null ? baseUrl.trim() : "";
        if (cleanBase.isEmpty()) {
            return meta.baseUrl();
        }
        String targetHost = extractHost(cleanBase);
        String officialHost = extractHost(meta.baseUrl());
        String envOverrideKey = varName.toUpperCase().replaceAll("_API_KEY$", "_BASE_URL");
        String envOverrideBase = System.getenv(envOverrideKey);
        String envOverrideHost = envOverrideBase != null ? extractHost(envOverrideBase) : "";
        boolean matchesOfficial = !officialHost.isEmpty() && targetHost.equalsIgnoreCase(officialHost);
        boolean matchesOverride = !envOverrideHost.isEmpty() && targetHost.equalsIgnoreCase(envOverrideHost);
        if (!matchesOfficial && !matchesOverride) {
            String hint = !officialHost.isEmpty()
                    ? "接口地址必须匹配对应服务商官方域名（" + officialHost + "）"
                    : "未知服务商的环境变量密钥需先配置对应的 " + envOverrideKey + " 才可供普通用户使用";
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL",
                    "使用系统环境变量密钥时，" + hint);
        }
        return cleanBase;
    }

    public Map<String, Object> getCachedEncryptedEnvKeysResponse() {
        return getCachedEncryptedEnvKeysResponse(null);
    }

    public Map<String, Object> getCachedEncryptedEnvKeysResponse(AuthPrincipal principal) {
        if (principal != null && !canImportEnv(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "当前公网多用户模式仅允许管理员读取服务器环境变量");
        }
        List<Map<String, String>> list = new ArrayList<>(detectedEnvKeyVault.values());
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("authorized", !list.isEmpty());
        resp.put("encryptedEnvKeys", list);
        return resp;
    }

    public static class EffectiveModelConfig {
        private final String modelId;
        private final String upstreamModelId;
        private final String name;
        private final String provider;
        private final String baseUrl;
        private final String apiKey;
        private final boolean isMock;
        private final boolean supportsThinking;
        private final Long ownerUserId;

        public EffectiveModelConfig(String modelId, String name, String provider, String baseUrl, String apiKey, boolean isMock, boolean supportsThinking) {
            this(modelId, modelId, name, provider, baseUrl, apiKey, isMock, supportsThinking, null);
        }

        public EffectiveModelConfig(String modelId, String upstreamModelId, String name, String provider, String baseUrl, String apiKey, boolean isMock, boolean supportsThinking, Long ownerUserId) {
            this.modelId = modelId;
            this.upstreamModelId = (upstreamModelId != null && !upstreamModelId.isBlank()) ? upstreamModelId.trim() : modelId;
            this.name = name;
            this.provider = provider;
            this.baseUrl = baseUrl;
            this.apiKey = apiKey;
            this.isMock = isMock;
            this.supportsThinking = supportsThinking;
            this.ownerUserId = ownerUserId;
        }

        public String getModelId() {
            return modelId;
        }

        public String getUpstreamModelId() {
            return upstreamModelId;
        }

        public String getName() {
            return name;
        }

        public String getProvider() {
            return provider;
        }

        public String getBaseUrl() {
            return baseUrl;
        }

        public String getApiKey() {
            return apiKey;
        }

        public boolean isMock() {
            return isMock;
        }

        public boolean isSupportsThinking() {
            return supportsThinking;
        }

        public Long getOwnerUserId() {
            return ownerUserId;
        }
    }

    private boolean isAdmin(AuthPrincipal principal) {
        return principal != null && "admin".equalsIgnoreCase(principal.role());
    }

    private boolean isFormalUser(AuthPrincipal principal) {
        return principal != null && !principal.isGuest() && principal.userId() != null;
    }

    private boolean canViewModel(Long ownerUserId, AuthPrincipal principal) {
        if (ownerUserId == null) {
            return true;
        }
        if (isAdmin(principal)) {
            return true;
        }
        return isFormalUser(principal) && ownerUserId.equals(principal.userId());
    }

    private boolean canModifyModel(Long ownerUserId, AuthPrincipal principal) {
        if (isAdmin(principal)) {
            return true;
        }
        return isFormalUser(principal) && ownerUserId != null && ownerUserId.equals(principal.userId());
    }

    private Long asLongOrNull(Object val) {
        return val instanceof Number n ? n.longValue() : null;
    }

    public static String maskApiKey(String raw) {
        if (raw == null || raw.isBlank()) {
            return "";
        }
        String trimmed = raw.trim();
        if (trimmed.length() <= 8) {
            return "****";
        }
        return trimmed.substring(0, 3) + "****" + trimmed.substring(trimmed.length() - 4);
    }

    public boolean isProviderKeyConfigured(String provider) {
        if ("BuiltInMock".equalsIgnoreCase(provider)) {
            return true;
        }
        XcWebProperties.ProviderConfig cfg = getProviderConfig(provider);
        return cfg != null && cfg.getApiKey() != null && !cfg.getApiKey().isBlank();
    }

    public boolean isProxyTokenSecretConfigured() {
        XcWebProperties.ProxyConfig proxy = properties.getLlm().getProxy();
        return proxy != null && proxy.getTokenSecret() != null && !proxy.getTokenSecret().isBlank();
    }

    public boolean isProxyGatewayUrl(String baseUrl) {
        if (baseUrl == null || baseUrl.isBlank()) {
            return false;
        }
        String lower = baseUrl.trim().toLowerCase();
        if (lower.contains("deepseekaiapi.caypt.com")) {
            return true;
        }
        XcWebProperties.ProxyConfig proxy = properties.getLlm().getProxy();
        if (proxy != null && proxy.getBaseUrl() != null && !proxy.getBaseUrl().isBlank()) {
            String configuredHost = extractHost(proxy.getBaseUrl());
            String targetHost = extractHost(lower);
            return !configuredHost.isEmpty() && configuredHost.equalsIgnoreCase(targetHost);
        }
        return false;
    }

    private String extractHost(String url) {
        try {
            URI uri = URI.create(url.trim());
            return uri.getHost() != null ? uri.getHost().toLowerCase() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private record ResolvedEndpoint(String baseUrl, String apiKey) {}

    private ResolvedEndpoint resolveEndpoint(String provider, Long ownerUserId, String dbBaseUrl, String dbApiKey) {
        String cleanDbBase = dbBaseUrl != null ? dbBaseUrl.trim() : "";
        String cleanDbKey = dbApiKey != null ? dbApiKey.trim() : "";

        // 私有模型严格使用自身配置，禁止回退读取服务器全局供应商密钥或代理网关密钥
        if (ownerUserId != null) {
            return new ResolvedEndpoint(cleanDbBase, cleanDbKey);
        }

        XcWebProperties.ProviderConfig providerCfg = getProviderConfig(provider);
        String envKey = providerCfg != null && providerCfg.getApiKey() != null ? providerCfg.getApiKey().trim() : "";
        String envBase = providerCfg != null && providerCfg.getBaseUrl() != null ? providerCfg.getBaseUrl().trim() : "";
        boolean isDeepSeek = provider != null && provider.toLowerCase().contains("deepseek");

        if (ENV_KEY_OVERRIDES_PROXY && !envKey.isBlank()) {
            String effectiveBase = !envBase.isBlank() ? envBase : cleanDbBase;
            if (isDeepSeek && (effectiveBase.isBlank() || isProxyGatewayUrl(effectiveBase))) {
                effectiveBase = OFFICIAL_DEEPSEEK_BASE_URL;
            }
            return new ResolvedEndpoint(effectiveBase, envKey);
        }

        if (!ENV_KEY_OVERRIDES_PROXY && isDeepSeek && isProxyGatewayUrl(envBase) && isProxyTokenSecretConfigured()) {
            return new ResolvedEndpoint(!cleanDbBase.isBlank() ? cleanDbBase : envBase, cleanDbKey);
        }

        if (!cleanDbKey.isBlank()) {
            String effectiveBase = !cleanDbBase.isBlank() ? cleanDbBase : envBase;
            if (isDeepSeek && effectiveBase.isBlank()) {
                effectiveBase = OFFICIAL_DEEPSEEK_BASE_URL;
            }
            return new ResolvedEndpoint(effectiveBase, cleanDbKey);
        }

        if (!envKey.isBlank()) {
            String effectiveBase = !envBase.isBlank() ? envBase : cleanDbBase;
            if (isDeepSeek && effectiveBase.isBlank()) {
                effectiveBase = OFFICIAL_DEEPSEEK_BASE_URL;
            }
            return new ResolvedEndpoint(effectiveBase, envKey);
        }

        String fallbackBase = !cleanDbBase.isBlank() ? cleanDbBase : envBase;
        if (isDeepSeek && fallbackBase.isBlank() && isProxyTokenSecretConfigured()) {
            XcWebProperties.ProxyConfig proxy = properties.getLlm().getProxy();
            if (proxy != null && proxy.getBaseUrl() != null && !proxy.getBaseUrl().isBlank()) {
                fallbackBase = proxy.getBaseUrl().trim();
            }
        }
        return new ResolvedEndpoint(fallbackBase, "");
    }

    public boolean isModelOrProviderKeyConfigured(String modelId, String provider) {
        return isModelOrProviderKeyConfigured(modelId, provider, null);
    }

    public boolean isModelOrProviderKeyConfigured(String modelId, String provider, AuthPrincipal principal) {
        if ("BuiltInMock".equalsIgnoreCase(provider) || "mock-cognitive-core".equalsIgnoreCase(modelId)) {
            return true;
        }
        String dbBaseUrl = "";
        String dbApiKey = "";
        Long ownerUserId = null;
        try {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT api_key, base_url, owner_user_id FROM model_states WHERE model_id = ? AND (deleted IS NULL OR deleted = 0)",
                    modelId
            );
            if (!rows.isEmpty()) {
                ownerUserId = asLongOrNull(rows.get(0).get("owner_user_id"));
                if (ownerUserId != null && !canViewModel(ownerUserId, principal)) {
                    return false;
                }
                Object b = rows.get(0).get("base_url");
                if (b != null) {
                    dbBaseUrl = String.valueOf(b).trim();
                }
                Object k = rows.get(0).get("api_key");
                if (k != null) {
                    dbApiKey = decryptDbApiKey(modelId, String.valueOf(k));
                }
            }
        } catch (Exception ignored) {
            // fallback
        }
        ResolvedEndpoint resolved = resolveEndpoint(provider, ownerUserId, dbBaseUrl, dbApiKey);
        if (!resolved.apiKey().isBlank()) {
            return true;
        }
        return ownerUserId == null && isProxyGatewayUrl(resolved.baseUrl()) && isProxyTokenSecretConfigured();
    }

    public XcWebProperties.ProviderConfig getProviderConfig(String provider) {
        if (provider == null) {
            return null;
        }
        Map<String, XcWebProperties.ProviderConfig> providers = properties.getLlm().getProviders();
        if (providers == null) {
            return null;
        }
        String lower = provider.toLowerCase();
        if (lower.contains("deepseek")) {
            return providers.get("deepseek");
        }
        if (lower.contains("silicon")) {
            return providers.get("siliconflow");
        }
        if (lower.contains("zhipu") || lower.contains("bigmodel")) {
            return providers.get("zhipu");
        }
        if (lower.contains("groq")) {
            return providers.get("groq");
        }
        return providers.get(lower);
    }

    public EffectiveModelConfig getEffectiveModelConfig(String modelId) {
        return getEffectiveModelConfig(modelId, null);
    }

    public EffectiveModelConfig getEffectiveModelConfig(String modelId, AuthPrincipal principal) {
        String targetId = (modelId != null && !modelId.isBlank()) ? modelId.trim() : getDefaultModelId();
        XcWebProperties.PresetModel preset = findPresetModel(targetId);

        String name = preset != null ? preset.getName() : targetId;
        String upstreamModelId = targetId;
        String provider = preset != null ? preset.getProvider() : "Custom";
        boolean supportsThinking = preset != null && preset.isSupportsThinking();
        boolean isMock = preset != null && preset.isMock();
        Long ownerUserId = null;

        String baseUrl = "";
        String apiKey = "";

        try {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT name, provider, base_url, api_key, supports_thinking, is_mock, owner_user_id, upstream_model_id FROM model_states WHERE model_id = ? AND (deleted IS NULL OR deleted = 0)",
                    targetId
            );
            if (!rows.isEmpty()) {
                Map<String, Object> r = rows.get(0);
                ownerUserId = asLongOrNull(r.get("owner_user_id"));
                if (ownerUserId != null && !canViewModel(ownerUserId, principal)) {
                    throw new ApiException(HttpStatus.FORBIDDEN, "MODEL_OWNERSHIP_ERROR", "无权调用其他用户的私有模型");
                }
                if (r.get("upstream_model_id") != null && !String.valueOf(r.get("upstream_model_id")).isBlank()) {
                    upstreamModelId = String.valueOf(r.get("upstream_model_id")).trim();
                }
                if (r.get("name") != null && !String.valueOf(r.get("name")).isBlank()) {
                    name = String.valueOf(r.get("name"));
                }
                if (r.get("provider") != null && !String.valueOf(r.get("provider")).isBlank()) {
                    provider = String.valueOf(r.get("provider"));
                }
                if (r.get("base_url") != null && !String.valueOf(r.get("base_url")).isBlank()) {
                    baseUrl = String.valueOf(r.get("base_url"));
                }
                if (r.get("api_key") != null && !String.valueOf(r.get("api_key")).isBlank()) {
                    apiKey = decryptDbApiKey(targetId, String.valueOf(r.get("api_key")));
                }
                if (r.get("supports_thinking") != null) {
                    supportsThinking = ((Number) r.get("supports_thinking")).intValue() != 0;
                }
                if (r.get("is_mock") != null) {
                    isMock = ((Number) r.get("is_mock")).intValue() != 0;
                }
            }
        } catch (ApiException aex) {
            throw aex;
        } catch (Exception ignored) {
            // use fallback values
        }

        ResolvedEndpoint resolved = resolveEndpoint(provider, ownerUserId, baseUrl, apiKey);
        return new EffectiveModelConfig(targetId, upstreamModelId, name, provider, resolved.baseUrl(), resolved.apiKey(), isMock, supportsThinking, ownerUserId);
    }

    public boolean areAllExternalKeysMissing() {
        return areAllExternalKeysMissing(null);
    }

    public boolean areAllExternalKeysMissing(AuthPrincipal principal) {
        for (Map<String, Object> m : getAllPresetModelsWithState(false, principal)) {
            if (!Boolean.TRUE.equals(m.get("isMock")) && Boolean.TRUE.equals(m.get("keyConfigured"))) {
                return false;
            }
        }
        return true;
    }

    public List<Map<String, Object>> getAllPresetModelsWithState() {
        return getAllPresetModelsWithState(false, null);
    }

    public List<Map<String, Object>> getAllPresetModelsWithState(boolean includeMaskedKeys) {
        return getAllPresetModelsWithState(includeMaskedKeys, null);
    }

    public List<Map<String, Object>> getAllPresetModelsWithState(boolean includeMaskedKeys, AuthPrincipal principal) {
        Map<String, Map<String, Object>> stateMap = new HashMap<>();
        try {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT model_id, name, provider, base_url, api_key, description, supports_thinking, enabled, is_default, is_mock, owner_user_id, upstream_model_id, COALESCE(deleted, 0) as deleted FROM model_states"
            );
            for (Map<String, Object> row : rows) {
                stateMap.put(String.valueOf(row.get("model_id")), row);
            }
        } catch (Exception e) {
            log.warn("Failed to query full model_states, will fallback: {}", e.getMessage());
        }

        boolean callerIsAdmin = isAdmin(principal);
        List<Map<String, Object>> result = new ArrayList<>();
        List<XcWebProperties.PresetModel> presetModels = properties.getLlm().getModels();
        if (presetModels == null) {
            presetModels = List.of();
        }

        for (XcWebProperties.PresetModel preset : presetModels) {
            Map<String, Object> state = stateMap.get(preset.getId());
            boolean isDeleted = state != null && state.get("deleted") != null && ((Number) state.get("deleted")).intValue() != 0;
            if (isDeleted) {
                continue;
            }

            boolean enabled = state != null && state.get("enabled") != null
                    ? ((Number) state.get("enabled")).intValue() != 0
                    : preset.isEnabled();
            boolean isDefault = state != null && state.get("is_default") != null
                    ? ((Number) state.get("is_default")).intValue() != 0
                    : preset.isDefault();

            String name = state != null && state.get("name") != null && !String.valueOf(state.get("name")).isBlank()
                    ? String.valueOf(state.get("name"))
                    : preset.getName();
            String provider = state != null && state.get("provider") != null && !String.valueOf(state.get("provider")).isBlank()
                    ? String.valueOf(state.get("provider"))
                    : preset.getProvider();
            String description = state != null && state.get("description") != null
                    ? String.valueOf(state.get("description"))
                    : preset.getDescription();
            boolean supportsThinking = state != null && state.get("supports_thinking") != null
                    ? ((Number) state.get("supports_thinking")).intValue() != 0
                    : preset.isSupportsThinking();
            boolean isMock = state != null && state.get("is_mock") != null
                    ? ((Number) state.get("is_mock")).intValue() != 0
                    : preset.isMock();

            String dbKey = state != null && state.get("api_key") != null ? decryptDbApiKey(preset.getId(), String.valueOf(state.get("api_key"))) : "";
            String dbBaseUrl = state != null && state.get("base_url") != null ? String.valueOf(state.get("base_url")) : "";
            ResolvedEndpoint resolved = resolveEndpoint(provider, null, dbBaseUrl, dbKey);
            String rawKey = resolved.apiKey();
            String baseUrl = resolved.baseUrl();

            boolean proxyConfigured = isProxyGatewayUrl(baseUrl) && isProxyTokenSecretConfigured();
            boolean keyConfigured = isMock || !rawKey.isBlank() || proxyConfigured;

            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", preset.getId());
            item.put("upstreamModelId", preset.getId());
            item.put("name", name);
            item.put("provider", provider);
            item.put("description", description);
            if (includeMaskedKeys) {
                item.put("baseUrl", baseUrl);
                if (callerIsAdmin) {
                    item.put("apiKey", maskApiKey(rawKey));
                }
            }
            item.put("supportsThinking", supportsThinking);
            item.put("enabled", enabled);
            item.put("isDefault", isDefault);
            item.put("isMock", isMock);
            item.put("isPrivate", false);
            item.put("isOwner", false);
            item.put("canManage", callerIsAdmin);
            item.put("keyConfigured", keyConfigured);
            item.put("hasApiKey", !rawKey.isBlank() || proxyConfigured);
            result.add(item);
        }

        for (Map.Entry<String, Map<String, Object>> entry : stateMap.entrySet()) {
            String mid = entry.getKey();
            boolean existsInPreset = presetModels.stream().anyMatch(p -> p.getId().equalsIgnoreCase(mid));
            if (existsInPreset) {
                continue;
            }
            Map<String, Object> s = entry.getValue();
            boolean isDeleted = s.get("deleted") != null && ((Number) s.get("deleted")).intValue() != 0;
            if (isDeleted) {
                continue;
            }
            Long ownerUserId = asLongOrNull(s.get("owner_user_id"));
            // 严格按用户归属过滤私有模型，杜绝跨用户读取与盗用密钥
            if (ownerUserId != null && !canViewModel(ownerUserId, principal)) {
                continue;
            }

            String customProvider = String.valueOf(s.getOrDefault("provider", "Custom"));
            String upstreamModelId = s.get("upstream_model_id") != null && !String.valueOf(s.get("upstream_model_id")).isBlank()
                    ? String.valueOf(s.get("upstream_model_id")).trim()
                    : mid;
            String dbKey = s.get("api_key") != null ? decryptDbApiKey(mid, String.valueOf(s.get("api_key"))) : "";
            String dbBaseUrl = s.get("base_url") != null ? String.valueOf(s.get("base_url")) : "";
            ResolvedEndpoint resolved = resolveEndpoint(customProvider, ownerUserId, dbBaseUrl, dbKey);
            String rawKey = resolved.apiKey();
            String customBaseUrl = resolved.baseUrl();
            boolean isMock = s.get("is_mock") != null && ((Number) s.get("is_mock")).intValue() != 0;
            boolean proxyConfigured = ownerUserId == null && isProxyGatewayUrl(customBaseUrl) && isProxyTokenSecretConfigured();
            boolean isOwner = isFormalUser(principal) && ownerUserId != null && ownerUserId.equals(principal.userId());
            boolean canManage = canModifyModel(ownerUserId, principal);

            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", mid);
            item.put("upstreamModelId", upstreamModelId);
            item.put("name", s.getOrDefault("name", upstreamModelId));
            item.put("provider", customProvider);
            item.put("description", s.getOrDefault("description", ""));
            if (includeMaskedKeys && canManage) {
                item.put("baseUrl", customBaseUrl);
                item.put("apiKey", maskApiKey(rawKey));
            }
            item.put("supportsThinking", s.get("supports_thinking") != null && ((Number) s.get("supports_thinking")).intValue() != 0);
            item.put("enabled", s.get("enabled") != null && ((Number) s.get("enabled")).intValue() != 0);
            item.put("isDefault", s.get("is_default") != null && ((Number) s.get("is_default")).intValue() != 0);
            item.put("isMock", isMock);
            item.put("isPrivate", ownerUserId != null);
            item.put("isOwner", isOwner);
            item.put("canManage", canManage);
            item.put("ownerUserId", ownerUserId);
            item.put("keyConfigured", isMock || !rawKey.isBlank() || proxyConfigured);
            item.put("hasApiKey", !rawKey.isBlank() || proxyConfigured);
            result.add(item);
        }

        return result;
    }

    public String getDefaultModelId() {
        List<Map<String, Object>> all = getAllPresetModelsWithState(false, null);
        for (Map<String, Object> m : all) {
            if (Boolean.TRUE.equals(m.get("isDefault")) && Boolean.TRUE.equals(m.get("enabled"))) {
                return String.valueOf(m.get("id"));
            }
        }
        if (!all.isEmpty()) {
            return String.valueOf(all.get(0).get("id"));
        }
        return properties.getLlm().getDefaultModel();
    }

    public Map<String, Object> getPublicModelsResponse() {
        return getPublicModelsResponse(null);
    }

    public Map<String, Object> getPublicModelsResponse(AuthPrincipal principal) {
        List<Map<String, Object>> all = getAllPresetModelsWithState(false, principal);
        boolean allMissing = areAllExternalKeysMissing(principal);

        List<Map<String, Object>> visible = new ArrayList<>();
        for (Map<String, Object> m : all) {
            if (!Boolean.TRUE.equals(m.get("enabled"))) {
                continue;
            }
            boolean isMock = Boolean.TRUE.equals(m.get("isMock"));
            boolean keyConfigured = Boolean.TRUE.equals(m.get("keyConfigured"));
            boolean isOwnPrivate = Boolean.TRUE.equals(m.get("isPrivate")) && Boolean.TRUE.equals(m.get("isOwner"));
            if (allMissing || isMock || keyConfigured || isOwnPrivate) {
                visible.add(m);
            }
        }

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("defaultModel", getDefaultModelId());
        response.put("allExternalKeysMissing", allMissing);
        response.put("allowUserEnvImport", properties.getLlm() != null && properties.getLlm().isAllowUserEnvImport());
        response.put("models", visible);
        return response;
    }

    public Map<String, Object> getAdminModelsResponse() {
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("defaultModel", getDefaultModelId());
        response.put("allExternalKeysMissing", areAllExternalKeysMissing(null));
        response.put("models", getAllPresetModelsWithState(true, null));
        return response;
    }

    public Map<String, Object> getManageableModelsResponse(AuthPrincipal principal) {
        if (!isFormalUser(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再管理模型");
        }
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("defaultModel", getDefaultModelId());
        response.put("allExternalKeysMissing", areAllExternalKeysMissing(principal));
        response.put("models", getAllPresetModelsWithState(true, principal));
        return response;
    }

    public XcWebProperties.PresetModel findPresetModel(String modelId) {
        if (modelId == null || modelId.isBlank()) {
            return null;
        }
        List<XcWebProperties.PresetModel> list = properties.getLlm().getModels();
        if (list == null) return null;
        for (XcWebProperties.PresetModel m : list) {
            if (m.getId().equalsIgnoreCase(modelId.trim())) {
                return m;
            }
        }
        return null;
    }

    public synchronized Map<String, Object> updateModelState(String rawModelId, Map<String, Object> body) {
        return updateModelConfig(rawModelId, body, null, true);
    }

    public synchronized Map<String, Object> addModel(Map<String, Object> body) {
        return addModel(body, null);
    }

    /**
     * 新增模型：正式用户新增均为个人私有（owner_user_id = userId，使用独立存储键防重名冲突）；管理员新增为全局公共模型。
     */
    public synchronized Map<String, Object> addModel(Map<String, Object> body, AuthPrincipal principal) {
        if (!isFormalUser(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再新增自定义模型");
        }
        if (body == null) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_PAYLOAD", "请求体不能为空");
        }
        Object rawId = body.getOrDefault("id", body.get("modelId"));
        if (rawId == null || String.valueOf(rawId).trim().isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_MODEL_ID", "必须提供新增模型的标识 (id 或 modelId)");
        }
        String requestedId = String.valueOf(rawId).trim();
        if (requestedId.startsWith("/")) {
            requestedId = requestedId.substring(1);
        }

        boolean callerIsAdmin = isAdmin(principal);
        String name = body.get("name") instanceof String s && !s.isBlank() ? s.trim() : requestedId;
        String provider = body.get("provider") instanceof String s && !s.isBlank() ? s.trim() : "Custom";
        String baseUrl = body.get("baseUrl") instanceof String s ? s.trim() : (body.get("base_url") instanceof String s2 ? s2.trim() : "");
        String rawApiKey = body.get("apiKey") instanceof String s ? s.trim() : (body.get("api_key") instanceof String s2 ? s2.trim() : "");
        baseUrl = resolveAndAssertEnvTokenBaseUrl(rawApiKey, baseUrl, principal);
        validateBaseUrl(baseUrl, false);
        String apiKey = decryptTempEnvKeyIfNeeded(rawApiKey);
        String description = body.get("description") instanceof String s ? s.trim() : "";
        boolean supportsThinking = Boolean.TRUE.equals(body.get("supportsThinking")) || Boolean.TRUE.equals(body.get("supports_thinking"));
        boolean enabled = body.get("enabled") != null ? Boolean.TRUE.equals(body.get("enabled")) : true;
        boolean isDefault = callerIsAdmin && (Boolean.TRUE.equals(body.get("isDefault")) || Boolean.TRUE.equals(body.get("default")));
        boolean isMock = "BuiltInMock".equalsIgnoreCase(provider) || "mock-cognitive-core".equalsIgnoreCase(requestedId);

        Long ownerUserId = callerIsAdmin ? null : principal.userId();
        String storageId = callerIsAdmin ? requestedId : ("u" + principal.userId() + "__" + requestedId);
        String upstreamModelId = requestedId;
        String encryptedApiKey = (apiKey.contains("****") || apiKey.isBlank()) ? "" : encryptDbApiKey(storageId, apiKey);

        Integer count = jdbcTemplate.queryForObject(
                "SELECT COUNT(1) FROM model_states WHERE model_id = ?",
                Integer.class,
                storageId
        );

        if (!callerIsAdmin && count != null && count > 0) {
            throw new ApiException(HttpStatus.CONFLICT, "MODEL_ALREADY_EXISTS", "您已添加过该模型标识，请直接在列表中编辑");
        }

        if (count != null && count > 0) {
            jdbcTemplate.update("""
                UPDATE model_states
                SET name = ?, provider = ?, base_url = ?,
                    api_key = CASE WHEN ? != '' THEN ? ELSE api_key END,
                    description = ?, supports_thinking = ?, enabled = ?, is_default = ?, is_mock = ?,
                    owner_user_id = ?, upstream_model_id = ?, deleted = 0,
                    updated_at = CURRENT_TIMESTAMP
                WHERE model_id = ?
                """,
                name, provider, baseUrl, encryptedApiKey, encryptedApiKey, description,
                supportsThinking ? 1 : 0, enabled ? 1 : 0, isDefault ? 1 : 0, isMock ? 1 : 0,
                ownerUserId, upstreamModelId, storageId
            );
        } else {
            jdbcTemplate.update("""
                INSERT INTO model_states (model_id, name, provider, base_url, api_key, description, supports_thinking, enabled, is_default, is_mock, owner_user_id, upstream_model_id, deleted)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                """,
                storageId, name, provider, baseUrl, encryptedApiKey, description,
                supportsThinking ? 1 : 0, enabled ? 1 : 0, isDefault ? 1 : 0, isMock ? 1 : 0,
                ownerUserId, upstreamModelId
            );
        }

        if (isDefault && callerIsAdmin) {
            jdbcTemplate.update("UPDATE model_states SET is_default = 0, updated_at = CURRENT_TIMESTAMP WHERE model_id != ?", storageId);
            jdbcTemplate.update("UPDATE model_states SET is_default = 1, enabled = 1, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", storageId);
        }

        for (Map<String, Object> m : getAllPresetModelsWithState(true, principal)) {
            if (storageId.equalsIgnoreCase(String.valueOf(m.get("id")))) {
                return m;
            }
        }

        Map<String, Object> res = new LinkedHashMap<>();
        res.put("id", storageId);
        res.put("upstreamModelId", upstreamModelId);
        res.put("name", name);
        res.put("provider", provider);
        res.put("enabled", enabled);
        res.put("isDefault", isDefault);
        res.put("isPrivate", ownerUserId != null);
        res.put("isOwner", ownerUserId != null);
        res.put("canManage", true);
        return res;
    }

    public synchronized Map<String, Object> deleteModel(String rawModelId) {
        return deleteModel(rawModelId, null);
    }

    public synchronized Map<String, Object> deleteModel(String rawModelId, AuthPrincipal principal) {
        if (!isFormalUser(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再删除模型");
        }
        String targetId = rawModelId;
        if (targetId != null) {
            targetId = URLDecoder.decode(targetId, StandardCharsets.UTF_8).trim();
            if (targetId.startsWith("/")) {
                targetId = targetId.substring(1);
            }
        }
        if (targetId == null || targetId.isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_MODEL_ID", "删除操作必须提供模型标识 (id 或 modelId)");
        }

        List<Map<String, Object>> existingRows = jdbcTemplate.queryForList(
                "SELECT owner_user_id FROM model_states WHERE model_id = ?",
                targetId
        );
        Long ownerUserId = existingRows.isEmpty() ? null : asLongOrNull(existingRows.get(0).get("owner_user_id"));

        if (!canModifyModel(ownerUserId, principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "MODEL_OWNERSHIP_ERROR", "无权删除公共模型或其他用户的私有模型");
        }

        if (ownerUserId != null) {
            jdbcTemplate.update("DELETE FROM model_states WHERE model_id = ? AND owner_user_id = ?", targetId, ownerUserId);
        } else if (existingRows.isEmpty()) {
            XcWebProperties.PresetModel preset = findPresetModel(targetId);
            jdbcTemplate.update("""
                INSERT INTO model_states (model_id, name, provider, enabled, is_default, deleted)
                VALUES (?, ?, ?, 0, 0, 1)
                """, targetId, preset != null ? preset.getName() : targetId, preset != null ? preset.getProvider() : "Custom");
        } else {
            jdbcTemplate.update("UPDATE model_states SET deleted = 1, enabled = 0, is_default = 0, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", targetId);
        }

        Integer defaultCount = jdbcTemplate.queryForObject(
                "SELECT COUNT(1) FROM model_states WHERE owner_user_id IS NULL AND (deleted IS NULL OR deleted = 0) AND is_default = 1 AND enabled = 1",
                Integer.class
        );
        if (defaultCount == null || defaultCount == 0) {
            List<String> remaining = jdbcTemplate.queryForList(
                    "SELECT model_id FROM model_states WHERE owner_user_id IS NULL AND (deleted IS NULL OR deleted = 0) AND enabled = 1 LIMIT 1",
                    String.class
            );
            if (!remaining.isEmpty()) {
                jdbcTemplate.update("UPDATE model_states SET is_default = 1 WHERE model_id = ?", remaining.get(0));
            }
        }

        Map<String, Object> res = new LinkedHashMap<>();
        res.put("success", true);
        res.put("deletedModelId", targetId);
        res.put("message", "模型「" + targetId + "」已成功删除");
        res.put("defaultModel", getDefaultModelId());
        return res;
    }

    public synchronized Map<String, Object> restorePresetModels() {
        List<XcWebProperties.PresetModel> list = properties.getLlm().getModels();
        if (list != null) {
            for (XcWebProperties.PresetModel m : list) {
                jdbcTemplate.update("UPDATE model_states SET deleted = 0, enabled = 1 WHERE model_id = ?", m.getId());
            }
        }
        return getAdminModelsResponse();
    }

    public synchronized Map<String, Object> updateModelConfig(String rawModelId, Map<String, Object> body) {
        return updateModelConfig(rawModelId, body, null, true);
    }

    public synchronized Map<String, Object> updateModelConfig(String rawModelId, Map<String, Object> body, AuthPrincipal principal) {
        return updateModelConfig(rawModelId, body, principal, false);
    }

    private synchronized Map<String, Object> updateModelConfig(String rawModelId, Map<String, Object> body, AuthPrincipal principal, boolean internalAdminBypass) {
        if (!internalAdminBypass && !isFormalUser(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再修改模型配置");
        }
        boolean callerIsAdmin = internalAdminBypass || isAdmin(principal);

        String targetModelId = rawModelId;
        if ((targetModelId == null || targetModelId.isBlank()) && body != null) {
            Object fromBody = body.getOrDefault("modelId", body.get("id"));
            if (fromBody != null) {
                targetModelId = String.valueOf(fromBody);
            }
        }
        if (targetModelId != null) {
            targetModelId = URLDecoder.decode(targetModelId, StandardCharsets.UTF_8).trim();
            if (targetModelId.startsWith("/")) {
                targetModelId = targetModelId.substring(1);
            }
        }

        if (targetModelId == null || targetModelId.isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_MODEL_ID", "必须提供模型标识 (modelId 或 id)");
        }

        List<Map<String, Object>> existingRows = jdbcTemplate.queryForList(
                "SELECT owner_user_id FROM model_states WHERE model_id = ?",
                targetModelId
        );
        Long ownerUserId = existingRows.isEmpty() ? null : asLongOrNull(existingRows.get(0).get("owner_user_id"));

        if (!internalAdminBypass) {
            if (existingRows.isEmpty() && !callerIsAdmin) {
                throw new ApiException(HttpStatus.NOT_FOUND, "MODEL_NOT_FOUND", "目标模型不存在");
            }
            if (!canModifyModel(ownerUserId, principal)) {
                throw new ApiException(HttpStatus.FORBIDDEN, "MODEL_OWNERSHIP_ERROR", "无权修改公共模型或其他用户的私有模型");
            }
        }

        XcWebProperties.PresetModel preset = findPresetModel(targetModelId);

        String newName = body != null && body.get("name") instanceof String s ? s.trim() : null;
        String newProvider = body != null && body.get("provider") instanceof String s ? s.trim() : null;
        String newBaseUrl = body != null && body.get("baseUrl") instanceof String s ? s.trim() : null;
        if (newBaseUrl == null && body != null && body.get("base_url") instanceof String s) {
            newBaseUrl = s.trim();
        }
        if (newBaseUrl != null) {
            validateBaseUrl(newBaseUrl, false);
        }
        String newApiKey = body != null && body.get("apiKey") instanceof String s ? s.trim() : null;
        if (newApiKey == null && body != null && body.get("api_key") instanceof String s) {
            newApiKey = s.trim();
        }
        if (newApiKey != null && !newApiKey.isBlank()) {
            String effectiveForCheck = newBaseUrl;
            if ((effectiveForCheck == null || effectiveForCheck.isBlank()) && !existingRows.isEmpty()) {
                List<String> dbBases = jdbcTemplate.queryForList(
                        "SELECT base_url FROM model_states WHERE model_id = ?",
                        String.class,
                        targetModelId
                );
                effectiveForCheck = dbBases.isEmpty() || dbBases.get(0) == null ? "" : dbBases.get(0);
            }
            String checkedBase = resolveAndAssertEnvTokenBaseUrl(newApiKey, effectiveForCheck, principal);
            if (!internalAdminBypass && newApiKey.trim().startsWith(ENV_CIPHER_PREFIX) && (newBaseUrl == null || newBaseUrl.isBlank())) {
                newBaseUrl = checkedBase;
            }
            newApiKey = decryptTempEnvKeyIfNeeded(newApiKey);
        }
        String newDesc = body != null && body.get("description") instanceof String s ? s.trim() : null;

        Boolean enabled = body != null && body.get("enabled") instanceof Boolean b ? b : null;
        Boolean supportsThinking = body != null && body.get("supportsThinking") instanceof Boolean b ? b : null;
        if (supportsThinking == null && body != null && body.get("supports_thinking") instanceof Boolean b) {
            supportsThinking = b;
        }

        Boolean isDefault = null;
        if (callerIsAdmin && ownerUserId == null && body != null) {
            if (body.get("isDefault") instanceof Boolean b) {
                isDefault = b;
            } else if (body.get("default") instanceof Boolean b) {
                isDefault = b;
            }
        }

        if (existingRows.isEmpty()) {
            String initialName = newName != null ? newName : (preset != null ? preset.getName() : targetModelId);
            String initialProvider = newProvider != null ? newProvider : (preset != null ? preset.getProvider() : "Custom");
            String initialBaseUrl = newBaseUrl != null ? newBaseUrl : "";
            String initialApiKey = (newApiKey != null && !newApiKey.isBlank() && !newApiKey.contains("****"))
                    ? encryptDbApiKey(targetModelId, newApiKey)
                    : "";
            String initialDesc = newDesc != null ? newDesc : (preset != null ? preset.getDescription() : "");
            boolean initialThinking = supportsThinking != null ? supportsThinking : (preset != null && preset.isSupportsThinking());
            boolean initialEnabled = enabled != null ? enabled : true;
            boolean initialDefault = Boolean.TRUE.equals(isDefault);
            boolean initialMock = preset != null && preset.isMock();

            jdbcTemplate.update("""
                INSERT INTO model_states (model_id, name, provider, base_url, api_key, description, supports_thinking, enabled, is_default, is_mock, owner_user_id, upstream_model_id, deleted)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0)
                """,
                targetModelId, initialName, initialProvider, initialBaseUrl, initialApiKey, initialDesc,
                initialThinking ? 1 : 0, initialEnabled ? 1 : 0, initialDefault ? 1 : 0, initialMock ? 1 : 0,
                targetModelId
            );
        } else {
            jdbcTemplate.update("UPDATE model_states SET deleted = 0 WHERE model_id = ?", targetModelId);
            if (newName != null && !newName.isBlank()) {
                jdbcTemplate.update("UPDATE model_states SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", newName, targetModelId);
            }
            if (newProvider != null && !newProvider.isBlank()) {
                jdbcTemplate.update("UPDATE model_states SET provider = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", newProvider, targetModelId);
            }
            if (newBaseUrl != null) {
                jdbcTemplate.update("UPDATE model_states SET base_url = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", newBaseUrl, targetModelId);
            }
            if (newDesc != null) {
                jdbcTemplate.update("UPDATE model_states SET description = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", newDesc, targetModelId);
            }
            if (supportsThinking != null) {
                jdbcTemplate.update("UPDATE model_states SET supports_thinking = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", supportsThinking ? 1 : 0, targetModelId);
            }
            if (enabled != null) {
                jdbcTemplate.update("UPDATE model_states SET enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", enabled ? 1 : 0, targetModelId);
            }
            if (newApiKey != null && !newApiKey.isBlank() && !newApiKey.contains("****")) {
                jdbcTemplate.update("UPDATE model_states SET api_key = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?",
                        encryptDbApiKey(targetModelId, newApiKey), targetModelId);
            } else if (Boolean.TRUE.equals(body != null ? body.get("clearApiKey") : false)) {
                jdbcTemplate.update("UPDATE model_states SET api_key = '', updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", targetModelId);
            }
        }

        if (callerIsAdmin && ownerUserId == null) {
            if (Boolean.TRUE.equals(isDefault)) {
                jdbcTemplate.update("UPDATE model_states SET is_default = 0, updated_at = CURRENT_TIMESTAMP WHERE owner_user_id IS NULL");
                jdbcTemplate.update("UPDATE model_states SET is_default = 1, enabled = 1, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", targetModelId);
            } else if (Boolean.FALSE.equals(isDefault)) {
                jdbcTemplate.update("UPDATE model_states SET is_default = 0, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?", targetModelId);
            }
        }

        if (callerIsAdmin && ownerUserId == null && preset != null
                && (newProvider != null || (newApiKey != null && !newApiKey.contains("****")) || newBaseUrl != null)) {
            String pName = newProvider != null ? newProvider : preset.getProvider();
            XcWebProperties.ProviderConfig pCfg = getProviderConfig(pName);
            if (pCfg != null) {
                if (newApiKey != null && !newApiKey.isBlank() && !newApiKey.contains("****")) {
                    pCfg.setApiKey(newApiKey);
                }
                if (newBaseUrl != null && !newBaseUrl.isBlank()) {
                    pCfg.setBaseUrl(newBaseUrl);
                }
            }
        }

        for (Map<String, Object> m : getAllPresetModelsWithState(true, principal)) {
            if (targetModelId.equalsIgnoreCase(String.valueOf(m.get("id")))) {
                return m;
            }
        }

        Map<String, Object> fallback = new LinkedHashMap<>();
        fallback.put("id", targetModelId);
        fallback.put("enabled", enabled != null ? enabled : true);
        fallback.put("isDefault", Boolean.TRUE.equals(isDefault));
        return fallback;
    }

    /**
     * 测试模型端点连通性与耗时（严禁重定向与内网 SSRF，不消耗生成 Token）。
     */
    public Map<String, Object> testModelConnectivity(Map<String, Object> body, AuthPrincipal principal) {
        if (!isFormalUser(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再测试模型连通性");
        }
        String modelId = body != null && body.get("modelId") instanceof String s ? s.trim() : "";
        String baseUrl = body != null && body.get("baseUrl") instanceof String s ? s.trim() : "";
        String rawApiKey = body != null && body.get("apiKey") instanceof String s ? s.trim() : "";

        if (!rawApiKey.isBlank() && rawApiKey.startsWith(ENV_CIPHER_PREFIX)) {
            baseUrl = resolveAndAssertEnvTokenBaseUrl(rawApiKey, baseUrl, principal);
        }
        String apiKey = (!rawApiKey.isBlank() && !rawApiKey.contains("****")) ? decryptTempEnvKeyIfNeeded(rawApiKey) : "";

        if (!modelId.isBlank()) {
            EffectiveModelConfig cfg = getEffectiveModelConfig(modelId, principal);
            if (cfg.isMock()) {
                return Map.of("ok", true, "statusCode", 200, "latencyMs", 1L, "message", "本地 Mock 引擎就绪");
            }
            if (baseUrl.isBlank()) {
                baseUrl = cfg.getBaseUrl();
            }
            if (apiKey.isBlank()) {
                apiKey = cfg.getApiKey();
            }
        }

        validateBaseUrl(baseUrl, true);
        String cleanBase = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
        String probeUrl = cleanBase + (cleanBase.endsWith("/models") ? "" : "/models");

        long start = System.currentTimeMillis();
        Map<String, Object> result = new LinkedHashMap<>();
        try {
            HttpRequest.Builder reqBuilder = HttpRequest.newBuilder()
                    .uri(URI.create(probeUrl))
                    .timeout(Duration.ofSeconds(5))
                    .GET();
            if (!apiKey.isBlank() && !isProxyGatewayUrl(baseUrl)) {
                reqBuilder.header("Authorization", "Bearer " + apiKey);
            }
            HttpResponse<Void> resp = probeHttpClient.send(reqBuilder.build(), HttpResponse.BodyHandlers.discarding());
            long latencyMs = Math.max(1L, System.currentTimeMillis() - start);
            int status = resp.statusCode();
            result.put("statusCode", status);
            result.put("latencyMs", latencyMs);
            if (status >= 200 && status < 300) {
                result.put("ok", true);
                result.put("message", "连接成功（HTTP " + status + "，耗时 " + latencyMs + "ms）");
            } else if (status == 404 || status == 405) {
                result.put("ok", true);
                result.put("message", "端点可达（未开放 /models 列表，HTTP " + status + "，耗时 " + latencyMs + "ms）");
            } else if (status == 401 || status == 403) {
                result.put("ok", false);
                result.put("message", "端点可达，但鉴权失败（HTTP " + status + "），请核对 API Key");
            } else {
                result.put("ok", false);
                result.put("message", "端点返回异常状态（HTTP " + status + "，耗时 " + latencyMs + "ms）");
            }
            return result;
        } catch (Exception ex) {
            long latencyMs = Math.max(1L, System.currentTimeMillis() - start);
            result.put("ok", false);
            result.put("statusCode", 0);
            result.put("latencyMs", latencyMs);
            result.put("message", "连接失败：请检查端点地址、网络连通性或 TLS 证书");
            return result;
        }
    }

    private void validateBaseUrl(String baseUrl, boolean resolveDnsFailClosed) {
        if (baseUrl == null || baseUrl.isBlank()) {
            if (resolveDnsFailClosed) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL", "请先填写合法的模型接口地址");
            }
            return;
        }
        URI uri;
        try {
            uri = URI.create(baseUrl.trim());
        } catch (Exception ex) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL", "模型接口地址格式无效");
        }
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
        String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";
        if ((!"http".equals(scheme) && !"https".equals(scheme)) || host.isBlank() || uri.getRawUserInfo() != null) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL", "模型接口地址必须为合法且不含凭据的 http 或 https URL");
        }
        boolean allowPrivate = properties.getLlm() != null && properties.getLlm().isAllowPrivateEndpoints();
        if (allowPrivate) {
            return;
        }
        String bareHost = host.startsWith("[") && host.endsWith("]") ? host.substring(1, host.length() - 1) : host;
        if (bareHost.equals("localhost")
                || bareHost.endsWith(".localhost")
                || bareHost.equals("metadata.google.internal")
                || bareHost.startsWith("169.254.")
                || bareHost.startsWith("127.")
                || bareHost.equals("0.0.0.0")
                || bareHost.equals("::1")
                || bareHost.startsWith("fe80:")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL", "模型接口地址禁止指向回环、内网或云元数据保留地址");
        }
        try {
            InetAddress[] addrs = InetAddress.getAllByName(bareHost);
            for (InetAddress addr : addrs) {
                if (addr.isLoopbackAddress()
                        || addr.isSiteLocalAddress()
                        || addr.isLinkLocalAddress()
                        || addr.isAnyLocalAddress()
                        || addr.isMulticastAddress()) {
                    throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL", "模型接口地址解析到了受保护的内网或保留 IP");
                }
            }
        } catch (UnknownHostException ex) {
            if (resolveDnsFailClosed) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL", "无法解析模型接口域名，请检查地址拼写");
            }
        }
    }

    private record EnvProviderMeta(String provider, String baseUrl) {}

    private EnvProviderMeta inferProviderMeta(String varName) {
        String upper = varName.toUpperCase();
        if (upper.contains("SILICON")) return new EnvProviderMeta("SiliconFlow", "https://api.siliconflow.cn/v1");
        if (upper.contains("ZHIPU") || upper.contains("BIGMODEL") || upper.contains("GLM")) return new EnvProviderMeta("ZhipuAI", "https://open.bigmodel.cn/api/paas/v4");
        if (upper.contains("DEEPSEEK")) return new EnvProviderMeta("DeepSeek", OFFICIAL_DEEPSEEK_BASE_URL);
        if (upper.contains("GROQ")) return new EnvProviderMeta("Groq", "https://api.groq.com/openai/v1");
        if (upper.contains("OPENAI") && !upper.contains("AZURE")) return new EnvProviderMeta("OpenAI", "https://api.openai.com/v1");
        if (upper.contains("DASHSCOPE") || upper.contains("QWEN")) return new EnvProviderMeta("DashScope", "https://dashscope.aliyuncs.com/compatible-mode/v1");
        if (upper.contains("MOONSHOT") || upper.contains("KIMI")) return new EnvProviderMeta("Moonshot", "https://api.moonshot.cn/v1");
        if (upper.contains("ARK") || upper.contains("VOLC")) return new EnvProviderMeta("Volcengine", "https://ark.cn-beijing.volces.com/api/v3");
        if (upper.contains("GEMINI") || upper.contains("GOOGLE")) return new EnvProviderMeta("Google", "https://generativelanguage.googleapis.com/v1beta/openai");
        if (upper.contains("ANTHROPIC") || upper.contains("CLAUDE")) return new EnvProviderMeta("Anthropic", "https://api.anthropic.com/v1");
        if (upper.contains("OPENROUTER")) return new EnvProviderMeta("OpenRouter", "https://openrouter.ai/api/v1");
        if (upper.contains("MINIMAX")) return new EnvProviderMeta("MiniMax", "https://api.minimax.chat/v1");
        if (upper.contains("HUNYUAN")) return new EnvProviderMeta("Hunyuan", "https://api.hunyuan.cloud.tencent.com/v1");
        String prefix = upper.replaceAll("_API_KEY$", "");
        String formatted = prefix.isBlank() ? "Custom" : prefix.substring(0, 1).toUpperCase() + prefix.substring(1).toLowerCase();
        return new EnvProviderMeta(formatted, "");
    }

    private boolean isAiApiKeyVarName(String name) {
        if (name == null || name.isBlank()) return false;
        String upper = name.toUpperCase();
        if (upper.startsWith("ANTIGRAVITY_") || upper.startsWith("WINDOWS_") || upper.startsWith("CHROME_") || upper.startsWith("VSCODE_")) {
            return false;
        }
        return upper.endsWith("_API_KEY")
                || upper.equals("SILICONFLOW_API_KEY")
                || upper.equals("SILICON_FLOW_API_KEY")
                || upper.equals("ZHIPU_API_KEY")
                || upper.equals("ZHIPUAI_API_KEY")
                || upper.equals("BIGMODEL_API_KEY")
                || upper.equals("DEEPSEEK_API_KEY")
                || upper.equals("OPENAI_API_KEY")
                || upper.equals("GROQ_API_KEY");
    }

    private Map<String, String> collectSystemAndRegistryEnvVars() {
        Map<String, String> merged = new LinkedHashMap<>(System.getenv());
        String os = System.getProperty("os.name", "").toLowerCase();
        if (os.contains("win")) {
            for (String regKey : List.of(
                    "HKCU\\Environment",
                    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"
            )) {
                try {
                    Process p = new ProcessBuilder("reg", "query", regKey)
                            .redirectErrorStream(true)
                            .start();
                    boolean finished = p.waitFor(2, TimeUnit.SECONDS);
                    if (!finished) {
                        p.destroyForcibly();
                        continue;
                    }
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) {
                            String trimmed = line.trim();
                            if (trimmed.isEmpty() || !trimmed.contains("REG_")) continue;
                            String[] parts = trimmed.split("\\s+REG_(?:SZ|EXPAND_SZ)\\s+", 2);
                            if (parts.length == 2) {
                                String k = parts[0].trim();
                                String v = parts[1].trim();
                                if (!k.isEmpty() && !v.isEmpty() && isAiApiKeyVarName(k) && !merged.containsKey(k)) {
                                    merged.put(k, v);
                                }
                            }
                        }
                    }
                } catch (Exception ignored) {
                }
            }
        }
        return merged;
    }

    public synchronized Map<String, Object> importSystemEnvironmentVariables(boolean userConsented) {
        return importSystemEnvironmentVariables(userConsented, null);
    }

    public synchronized Map<String, Object> importSystemEnvironmentVariables(boolean userConsented, AuthPrincipal principal) {
        if (principal != null && !canImportEnv(principal)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "当前公网多用户模式仅允许管理员读取服务器环境变量");
        }
        boolean updateGlobalModels = (principal == null || isAdmin(principal));
        if (!userConsented) {
            throw new ApiException(
                    HttpStatus.BAD_REQUEST,
                    "CONSENT_REQUIRED",
                    "安全策略：读取系统环境变量必须获得用户的明确授权与确认同意。"
            );
        }

        Map<String, String> env = collectSystemAndRegistryEnvVars();
        List<String> detectedVariables = new ArrayList<>();
        List<Map<String, String>> encryptedEnvKeys = new ArrayList<>();
        detectedEnvKeyVault.clear();
        int updatedCount = 0;

        String siliconKey = env.getOrDefault("SILICONFLOW_API_KEY", env.get("SILICON_FLOW_API_KEY"));
        String siliconBaseUrl = env.get("SILICONFLOW_BASE_URL");
        if (siliconKey != null && !siliconKey.isBlank()) {
            detectedVariables.add("SILICONFLOW_API_KEY");
            if (updateGlobalModels) {
                try {
                    List<String> targets = jdbcTemplate.queryForList(
                            "SELECT model_id FROM model_states WHERE owner_user_id IS NULL AND (provider LIKE '%Silicon%' OR model_id LIKE '%qwen%') AND LOWER(COALESCE(provider, '')) NOT LIKE '%deepseek%'",
                            String.class
                    );
                    for (String mid : targets) {
                        updatedCount += jdbcTemplate.update(
                                "UPDATE model_states SET api_key = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?",
                                encryptDbApiKey(mid, siliconKey.trim()), mid
                        );
                    }
                } catch (Exception e) {
                    log.warn("Failed updating siliconflow key in db: {}", e.getMessage());
                }
                XcWebProperties.ProviderConfig pCfg = getProviderConfig("siliconflow");
                if (pCfg != null) {
                    pCfg.setApiKey(siliconKey.trim());
                }
            }
        }
        if (siliconBaseUrl != null && !siliconBaseUrl.isBlank()) {
            detectedVariables.add("SILICONFLOW_BASE_URL");
            if (updateGlobalModels) {
                try {
                    jdbcTemplate.update(
                            "UPDATE model_states SET base_url = ?, updated_at = CURRENT_TIMESTAMP WHERE owner_user_id IS NULL AND provider LIKE '%Silicon%'",
                            siliconBaseUrl.trim()
                    );
                } catch (Exception e) {
                    log.warn("Failed updating siliconflow baseUrl in db: {}", e.getMessage());
                }
                XcWebProperties.ProviderConfig pCfg = getProviderConfig("siliconflow");
                if (pCfg != null) {
                    pCfg.setBaseUrl(siliconBaseUrl.trim());
                }
            }
        }

        String zhipuKey = env.getOrDefault("ZHIPU_API_KEY", env.getOrDefault("ZHIPUAI_API_KEY", env.get("BIGMODEL_API_KEY")));
        if (zhipuKey != null && !zhipuKey.isBlank()) {
            String varName = env.containsKey("ZHIPU_API_KEY") ? "ZHIPU_API_KEY" : (env.containsKey("BIGMODEL_API_KEY") ? "BIGMODEL_API_KEY" : "ZHIPUAI_API_KEY");
            detectedVariables.add(varName);
            if (updateGlobalModels) {
                try {
                    List<String> targets = jdbcTemplate.queryForList(
                            "SELECT model_id FROM model_states WHERE owner_user_id IS NULL AND (model_id = 'glm-4-flash' OR provider LIKE '%Zhipu%' OR provider LIKE '%BigModel%')",
                            String.class
                    );
                    for (String mid : targets) {
                        updatedCount += jdbcTemplate.update(
                                "UPDATE model_states SET api_key = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?",
                                encryptDbApiKey(mid, zhipuKey.trim()), mid
                        );
                    }
                } catch (Exception e) {
                    log.warn("Failed updating zhipu key in db: {}", e.getMessage());
                }
                XcWebProperties.ProviderConfig pCfg = getProviderConfig("zhipu");
                if (pCfg != null) {
                    pCfg.setApiKey(zhipuKey.trim());
                }
            }
        }

        String groqKey = env.get("GROQ_API_KEY");
        if (groqKey != null && !groqKey.isBlank()) {
            detectedVariables.add("GROQ_API_KEY");
            if (updateGlobalModels) {
                try {
                    List<String> targets = jdbcTemplate.queryForList(
                            "SELECT model_id FROM model_states WHERE owner_user_id IS NULL AND (model_id = 'llama-3.3-70b-versatile' OR provider LIKE '%Groq%')",
                            String.class
                    );
                    for (String mid : targets) {
                        updatedCount += jdbcTemplate.update(
                                "UPDATE model_states SET api_key = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?",
                                encryptDbApiKey(mid, groqKey.trim()), mid
                        );
                    }
                } catch (Exception e) {
                    log.warn("Failed updating groq key in db: {}", e.getMessage());
                }
                XcWebProperties.ProviderConfig pCfg = getProviderConfig("groq");
                if (pCfg != null) {
                    pCfg.setApiKey(groqKey.trim());
                }
            }
        }

        String deepseekKey = env.get("DEEPSEEK_API_KEY");
        String deepseekBaseUrl = env.get("DEEPSEEK_BASE_URL");
        if (deepseekKey != null && !deepseekKey.isBlank()) {
            detectedVariables.add("DEEPSEEK_API_KEY");
            if (updateGlobalModels) {
                try {
                    List<String> targets = jdbcTemplate.queryForList(
                            "SELECT model_id FROM model_states WHERE owner_user_id IS NULL AND model_id LIKE '%deepseek%' AND (api_key IS NULL OR api_key = '')",
                            String.class
                    );
                    for (String mid : targets) {
                        updatedCount += jdbcTemplate.update(
                                "UPDATE model_states SET api_key = ?, updated_at = CURRENT_TIMESTAMP WHERE model_id = ?",
                                encryptDbApiKey(mid, deepseekKey.trim()), mid
                        );
                    }
                    if (deepseekBaseUrl != null && !deepseekBaseUrl.isBlank()) {
                        detectedVariables.add("DEEPSEEK_BASE_URL");
                        jdbcTemplate.update(
                                "UPDATE model_states SET base_url = ?, updated_at = CURRENT_TIMESTAMP WHERE owner_user_id IS NULL AND model_id LIKE '%deepseek%'",
                                deepseekBaseUrl.trim()
                        );
                    }
                } catch (Exception e) {
                    log.warn("Failed updating deepseek key in db: {}", e.getMessage());
                }
            }
        }

        String openaiKey = env.get("OPENAI_API_KEY");
        if (openaiKey != null && !openaiKey.isBlank()) {
            detectedVariables.add("OPENAI_API_KEY");
        }

        List<String> keySummaries = new ArrayList<>();
        for (Map.Entry<String, String> entry : env.entrySet()) {
            String varName = entry.getKey();
            String rawVal = entry.getValue();
            if (!isAiApiKeyVarName(varName) || rawVal == null || rawVal.isBlank()) {
                continue;
            }
            if (!detectedVariables.contains(varName)) {
                detectedVariables.add(varName);
            }
            EnvProviderMeta meta = inferProviderMeta(varName);
            String encryptedToken = encryptTempEnvKey(varName, rawVal);
            String masked = maskApiKey(rawVal);
            String cipherPreview = "AES-GCM · " + encryptedToken.substring(Math.max(0, encryptedToken.length() - 8));

            Map<String, String> item = new LinkedHashMap<>();
            item.put("varName", varName);
            item.put("provider", meta.provider());
            item.put("baseUrl", meta.baseUrl());
            item.put("maskedKey", masked);
            item.put("encryptedToken", encryptedToken);
            item.put("cipherPreview", cipherPreview);
            encryptedEnvKeys.add(item);
            detectedEnvKeyVault.put(varName, item);
            keySummaries.add(varName + " (" + masked + ")");
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("success", true);
        result.put("consentGranted", true);
        result.put("detectedVariables", detectedVariables);
        result.put("encryptedEnvKeys", encryptedEnvKeys);
        result.put("updatedCount", updatedCount);
        result.put("message", encryptedEnvKeys.isEmpty()
                ? "授权成功：未在当前系统环境变量中检测到 AI API 密钥变量（如 SILICONFLOW_API_KEY、ZHIPU_API_KEY、DEEPSEEK_API_KEY 等）"
                : "授权成功：检测到 " + encryptedEnvKeys.size() + " 个系统 API 密钥并已 AES-GCM 加密暂存为临时变量："
                  + String.join("、", keySummaries) + "；在下方任意模型或新增模型中可直接一键填入。");
        result.put("models", getAllPresetModelsWithState(true, principal));
        return result;
    }
}
