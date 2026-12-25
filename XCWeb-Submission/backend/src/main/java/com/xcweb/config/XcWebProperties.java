package com.xcweb.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@ConfigurationProperties(prefix = "xcweb")
public class XcWebProperties {

    private String timezone = "Asia/Shanghai";
    private Security security = new Security();
    private Quota quota = new Quota();
    private Llm llm = new Llm();

    public String getTimezone() {
        return timezone;
    }

    public void setTimezone(String timezone) {
        this.timezone = timezone;
    }

    public Security getSecurity() {
        return security;
    }

    public void setSecurity(Security security) {
        this.security = security;
    }

    public Quota getQuota() {
        return quota;
    }

    public void setQuota(Quota quota) {
        this.quota = quota;
    }

    public Llm getLlm() {
        return llm;
    }

    public void setLlm(Llm llm) {
        this.llm = llm;
    }

    public static class Security {
        private String jwtSecret;
        private String dataEncryptionKey = "";
        private int userTokenDays = 7;
        private int guestTokenDays = 30;
        private boolean initDemoAccounts = false;
        private String authMode = "s2s_iam";
        private boolean allowDemoSwitch = false;
        private Iam iam = new Iam();
        private String adminUsername = "admin";
        private String adminPassword = "";
        private String devUsername = "developer";
        private String devPassword = "";
        private String demoAdminFallback = "";
        private String demoDevFallback = "";

        /**
         * 规范化认证模式并判断是否为公网 S2S 统一认证模式（s2s_iam）。
         */
        public boolean isS2sIamMode() {
            if (authMode == null) {
                return false;
            }
            return "s2s_iam".equals(authMode.trim().toLowerCase().replace('-', '_'));
        }

        /**
         * 判断当前运行期是否允许一键演示角色切换；公网 s2s_iam 模式下始终强制禁用。
         */
        public boolean isEffectiveDemoSwitchAllowed() {
            return !isS2sIamMode() && allowDemoSwitch;
        }

        public String getAuthMode() {
            return authMode;
        }

        public void setAuthMode(String authMode) {
            this.authMode = authMode;
        }

        public boolean isAllowDemoSwitch() {
            return allowDemoSwitch;
        }

        public void setAllowDemoSwitch(boolean allowDemoSwitch) {
            this.allowDemoSwitch = allowDemoSwitch;
        }

        public Iam getIam() {
            return iam;
        }

        public void setIam(Iam iam) {
            this.iam = iam;
        }

        public String getJwtSecret() {
            return jwtSecret;
        }

        public void setJwtSecret(String jwtSecret) {
            this.jwtSecret = jwtSecret;
        }

        public String getDataEncryptionKey() {
            return dataEncryptionKey;
        }

        public void setDataEncryptionKey(String dataEncryptionKey) {
            this.dataEncryptionKey = dataEncryptionKey;
        }

        public int getUserTokenDays() {
            return userTokenDays;
        }

        public void setUserTokenDays(int userTokenDays) {
            this.userTokenDays = userTokenDays;
        }

        public int getGuestTokenDays() {
            return guestTokenDays;
        }

        public void setGuestTokenDays(int guestTokenDays) {
            this.guestTokenDays = guestTokenDays;
        }

        public boolean isInitDemoAccounts() {
            return initDemoAccounts;
        }

        public void setInitDemoAccounts(boolean initDemoAccounts) {
            this.initDemoAccounts = initDemoAccounts;
        }

        public String getAdminUsername() {
            return adminUsername;
        }

        public void setAdminUsername(String adminUsername) {
            this.adminUsername = adminUsername;
        }

        public String getAdminPassword() {
            return adminPassword;
        }

        public void setAdminPassword(String adminPassword) {
            this.adminPassword = adminPassword;
        }

        public String getDevUsername() {
            return devUsername;
        }

        public void setDevUsername(String devUsername) {
            this.devUsername = devUsername;
        }

        public String getDevPassword() {
            return devPassword;
        }

        public void setDevPassword(String devPassword) {
            this.devPassword = devPassword;
        }

        public String getDemoAdminFallback() {
            return demoAdminFallback;
        }

        public void setDemoAdminFallback(String demoAdminFallback) {
            this.demoAdminFallback = demoAdminFallback;
        }

        public String getDemoDevFallback() {
            return demoDevFallback;
        }

        public void setDemoDevFallback(String demoDevFallback) {
            this.demoDevFallback = demoDevFallback;
        }
    }

    /**
     * S2S 代理式统一认证中心（Login.Server）连接配置，默认仅通过环境变量注入私密密钥。
     */
    public static class Iam {
        private String baseUrl = "http://localhost:8790";
        private String projectName = "XCWeb";
        private String secret = "";
        private int timeoutMs = 6000;

        public String getBaseUrl() {
            return baseUrl;
        }

        public void setBaseUrl(String baseUrl) {
            this.baseUrl = baseUrl;
        }

        public String getProjectName() {
            return projectName;
        }

        public void setProjectName(String projectName) {
            this.projectName = projectName;
        }

        public String getSecret() {
            return secret;
        }

        public void setSecret(String secret) {
            this.secret = secret;
        }

        public int getTimeoutMs() {
            return timeoutMs;
        }

        public void setTimeoutMs(int timeoutMs) {
            this.timeoutMs = timeoutMs;
        }
    }

    public static class Quota {
        private int guestDailyLimit = 10;
        private int guestContextLimit = 4000;
        private int userDailyLimit = 50;
        private int userContextLimit = 16000;
        private int ipDailyLimit = 30;
        private int tokenIssueDailyLimit = 5;

        public int getGuestDailyLimit() {
            return guestDailyLimit;
        }

        public void setGuestDailyLimit(int guestDailyLimit) {
            this.guestDailyLimit = guestDailyLimit;
        }

        public int getGuestContextLimit() {
            return guestContextLimit;
        }

        public void setGuestContextLimit(int guestContextLimit) {
            this.guestContextLimit = guestContextLimit;
        }

        public int getUserDailyLimit() {
            return userDailyLimit;
        }

        public void setUserDailyLimit(int userDailyLimit) {
            this.userDailyLimit = userDailyLimit;
        }

        public int getUserContextLimit() {
            return userContextLimit;
        }

        public void setUserContextLimit(int userContextLimit) {
            this.userContextLimit = userContextLimit;
        }

        public int getIpDailyLimit() {
            return ipDailyLimit;
        }

        public void setIpDailyLimit(int ipDailyLimit) {
            this.ipDailyLimit = ipDailyLimit;
        }

        public int getTokenIssueDailyLimit() {
            return tokenIssueDailyLimit;
        }

        public void setTokenIssueDailyLimit(int tokenIssueDailyLimit) {
            this.tokenIssueDailyLimit = tokenIssueDailyLimit;
        }
    }

    public static class Llm {
        private String defaultModel = "deepseek-flash";
        private int connectTimeoutMs = 5000;
        private int firstTokenTimeoutMs = 8000;
        private int defaultMaxTokens = 8192;
        private int maxConsecutiveFailures = 3;
        private boolean allowPrivateEndpoints = false;
        private boolean allowUserEnvImport = false;
        private ProxyConfig proxy = new ProxyConfig();
        private Map<String, ProviderConfig> providers = new HashMap<>();
        private List<PresetModel> models = new ArrayList<>();

        public String getDefaultModel() {
            return defaultModel;
        }

        public void setDefaultModel(String defaultModel) {
            this.defaultModel = defaultModel;
        }

        public int getConnectTimeoutMs() {
            return connectTimeoutMs;
        }

        public void setConnectTimeoutMs(int connectTimeoutMs) {
            this.connectTimeoutMs = connectTimeoutMs;
        }

        public int getFirstTokenTimeoutMs() {
            return firstTokenTimeoutMs;
        }

        public void setFirstTokenTimeoutMs(int firstTokenTimeoutMs) {
            this.firstTokenTimeoutMs = firstTokenTimeoutMs;
        }

        public int getMaxConsecutiveFailures() {
            return maxConsecutiveFailures;
        }

        public int getDefaultMaxTokens() {
            return defaultMaxTokens;
        }

        public void setDefaultMaxTokens(int defaultMaxTokens) {
            this.defaultMaxTokens = defaultMaxTokens;
        }

        public void setMaxConsecutiveFailures(int maxConsecutiveFailures) {
            this.maxConsecutiveFailures = maxConsecutiveFailures;
        }

        public boolean isAllowPrivateEndpoints() {
            return allowPrivateEndpoints;
        }

        public void setAllowPrivateEndpoints(boolean allowPrivateEndpoints) {
            this.allowPrivateEndpoints = allowPrivateEndpoints;
        }

        public boolean isAllowUserEnvImport() {
            return allowUserEnvImport;
        }

        public void setAllowUserEnvImport(boolean allowUserEnvImport) {
            this.allowUserEnvImport = allowUserEnvImport;
        }

        public ProxyConfig getProxy() {
            return proxy;
        }

        public void setProxy(ProxyConfig proxy) {
            this.proxy = proxy != null ? proxy : new ProxyConfig();
        }

        public Map<String, ProviderConfig> getProviders() {
            return providers;
        }

        public void setProviders(Map<String, ProviderConfig> providers) {
            this.providers = providers;
        }

        public List<PresetModel> getModels() {
            return models;
        }

        public void setModels(List<PresetModel> models) {
            this.models = models;
        }
    }

    public static class ProxyConfig {
        private String baseUrl = "https://deepseekaiapi.caypt.com/v1";
        private String tokenSecret = "";
        private String deviceId = "xcweb-node-01";

        public String getBaseUrl() {
            return baseUrl;
        }

        public void setBaseUrl(String baseUrl) {
            this.baseUrl = baseUrl;
        }

        public String getTokenSecret() {
            return tokenSecret;
        }

        public void setTokenSecret(String tokenSecret) {
            this.tokenSecret = tokenSecret;
        }

        public String getDeviceId() {
            return deviceId;
        }

        public void setDeviceId(String deviceId) {
            this.deviceId = deviceId;
        }
    }

    public static class ProviderConfig {
        private String baseUrl;
        private String apiKey;

        public String getBaseUrl() {
            return baseUrl;
        }

        public void setBaseUrl(String baseUrl) {
            this.baseUrl = baseUrl;
        }

        public String getApiKey() {
            return apiKey;
        }

        public void setApiKey(String apiKey) {
            this.apiKey = apiKey;
        }
    }

    public static class PresetModel {
        private String id;
        private String name;
        private String provider;
        private String description;
        private boolean supportsThinking;
        private boolean enabled = true;
        private boolean isDefault = false;
        private boolean isMock = false;

        public String getId() {
            return id;
        }

        public void setId(String id) {
            this.id = id;
        }

        public String getName() {
            return name;
        }

        public void setName(String name) {
            this.name = name;
        }

        public String getProvider() {
            return provider;
        }

        public void setProvider(String provider) {
            this.provider = provider;
        }

        public String getDescription() {
            return description;
        }

        public void setDescription(String description) {
            this.description = description;
        }

        public boolean isSupportsThinking() {
            return supportsThinking;
        }

        public void setSupportsThinking(boolean supportsThinking) {
            this.supportsThinking = supportsThinking;
        }

        public boolean isEnabled() {
            return enabled;
        }

        public void setEnabled(boolean enabled) {
            this.enabled = enabled;
        }

        public boolean isDefault() {
            return isDefault;
        }

        public void setIsDefault(boolean isDefault) {
            this.isDefault = isDefault;
        }

        public void setDefault(boolean isDefault) {
            this.isDefault = isDefault;
        }

        public boolean isMock() {
            return isMock;
        }

        public void setIsMock(boolean isMock) {
            this.isMock = isMock;
        }

        public void setMock(boolean isMock) {
            this.isMock = isMock;
        }
    }
}
