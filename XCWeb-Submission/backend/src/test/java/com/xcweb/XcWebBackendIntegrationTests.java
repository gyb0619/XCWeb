package com.xcweb;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.xcweb.security.AuthPrincipal;
import com.xcweb.service.QuotaService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)
@TestPropertySource(properties = {
        "spring.datasource.url=jdbc:sqlite:target/test-xcweb.db?journal_mode=WAL&busy_timeout=5000",
        "xcweb.security.auth-mode=local",
        "xcweb.security.allow-demo-switch=true",
        "xcweb.security.init-demo-accounts=true",
        "xcweb.security.admin-username=admin_test",
        "xcweb.security.admin-password=AdminTestPassword!2026",
        "xcweb.security.dev-username=dev_test",
        "xcweb.security.dev-password=DevTestPassword!2026"
})
class XcWebBackendIntegrationTests {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private QuotaService quotaService;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        this.mockMvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        jdbcTemplate.update("DELETE FROM quota_logs WHERE identifier NOT LIKE 'seed:%'");
        jdbcTemplate.update("DELETE FROM guest_sessions");
        jdbcTemplate.update("DELETE FROM messages");
        jdbcTemplate.update("DELETE FROM conversations");
        jdbcTemplate.update("DELETE FROM users WHERE role = 'user'");
        jdbcTemplate.update("DELETE FROM model_states WHERE model_id != 'deepseek-flash'");
        jdbcTemplate.update("UPDATE model_states SET deleted = 0, enabled = 1, is_default = 1 WHERE model_id = 'deepseek-flash'");
    }

    @Test
    @DisplayName("1. 游客三重校验：篡改令牌返回 401，指纹缺失或不匹配返回 403")
    void testGuestTripleCheckSecurity() throws Exception {
        String fp = "fp_triple_check_hash_000111222333444555";
        MvcResult issueRes = mockMvc.perform(post("/api/auth/guest")
                        .header("X-Forwarded-For", "10.0.1.10")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("fingerprintHash", fp))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.role").value("guest"))
                .andReturn();

        Map<String, Object> guestAuth = objectMapper.readValue(
                issueRes.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<>() {}
        );
        String token = String.valueOf(guestAuth.get("token"));

        // 1a. Tampered token signature -> 401
        String tamperedToken = token.substring(0, token.length() - 4) + "XXXX";
        mockMvc.perform(get("/api/quota/status")
                        .header("Authorization", "Bearer " + tamperedToken)
                        .header("X-Fingerprint", fp))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_TOKEN"));

        // 1b. Mismatched X-Fingerprint header -> 403
        mockMvc.perform(get("/api/quota/status")
                        .header("Authorization", "Bearer " + token)
                        .header("X-Fingerprint", "fp_wrong_another_device_999999"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FINGERPRINT_MISMATCH"));

        // 1c. Missing X-Fingerprint header -> 403
        mockMvc.perform(get("/api/quota/status")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FINGERPRINT_MISMATCH"));

        // 1d. Valid token + matching X-Fingerprint -> 200 OK
        mockMvc.perform(get("/api/quota/status")
                        .header("Authorization", "Bearer " + token)
                        .header("X-Fingerprint", fp))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.role").value("guest"))
                .andExpect(jsonPath("$.limit").value(10));
    }

    @Test
    @DisplayName("2. 游客匿名令牌每日签发防刷上限（同指纹第 6 次签发返回 429）")
    void testGuestTokenIssueDailyLimit() throws Exception {
        String fp = "fp_token_spam_test_abcdef1234567890";
        String ip = "10.0.2.55";

        for (int i = 1; i <= 5; i++) {
            mockMvc.perform(post("/api/auth/guest")
                            .header("X-Forwarded-For", ip)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(Map.of("fingerprintHash", fp))))
                    .andExpect(status().isOk());
        }

        // 6th attempt on same fingerprint/IP -> 429 TOKEN_ISSUE_LIMIT_EXCEEDED
        mockMvc.perform(post("/api/auth/guest")
                        .header("X-Forwarded-For", ip)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("fingerprintHash", fp))))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("TOKEN_ISSUE_LIMIT_EXCEEDED"));
    }

    @Test
    @DisplayName("3. 上下文超 4K Tokens 返回 413 CONTEXT_TOO_LONG 且不消耗对话配额")
    void testGuestContextLimit413WithoutQuotaConsumption() throws Exception {
        String fp = "fp_context_4k_check_1234567890abcdef";
        String ip = "10.0.3.20";

        MvcResult issueRes = mockMvc.perform(post("/api/auth/guest")
                        .header("X-Forwarded-For", ip)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("fingerprintHash", fp))))
                .andExpect(status().isOk())
                .andReturn();

        String token = String.valueOf(objectMapper.readValue(
                issueRes.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<Map<String, Object>>() {}
        ).get("token"));

        String hugePrompt = "超长上下文测试内容".repeat(1200); // > 4000 estimated tokens
        Map<String, Object> chatReq = Map.of(
                "model", "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
                "messages", List.of(Map.of("role", "user", "content", hugePrompt))
        );

        mockMvc.perform(post("/api/chat/completions")
                        .header("Authorization", "Bearer " + token)
                        .header("X-Fingerprint", fp)
                        .header("X-Forwarded-For", ip)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(chatReq)))
                .andExpect(status().isPayloadTooLarge())
                .andExpect(jsonPath("$.code").value("CONTEXT_TOO_LONG"))
                .andExpect(jsonPath("$.limit").value(4000));

        // Verify used count is still 0
        mockMvc.perform(get("/api/quota/status")
                        .header("Authorization", "Bearer " + token)
                        .header("X-Fingerprint", fp)
                        .header("X-Forwarded-For", ip))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.used").value(0));
    }

    @Test
    @DisplayName("4. 游客配额拦截与多维防刷：前 10 次流式成功，第 11 次返回 429；换新令牌后仍被同指纹拦截")
    void testGuest10CallsAnd11thBlockedAndFingerprintPersistence() throws Exception {
        String fp = "fp_quota_10_limit_test_9876543210abcdef";
        String ip1 = "10.0.4.101";
        String ip2 = "10.0.4.102";

        // Issue Token A & Token B upfront for the same device fingerprint
        String tokenA = issueGuestTokenHelper(fp, ip1);
        String tokenB = issueGuestTokenHelper(fp, ip2);

        Map<String, Object> chatReq = Map.of(
                "model", "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
                "enableThinking", true,
                "enableAgent", true,
                "ragContext", List.of(
                        Map.of("index", 1, "docName", "spec.md", "chunkId", "c1", "content", "XCWeb 架构设计规范", "score", 0.95),
                        Map.of("index", 2, "docName", "spec.md", "chunkId", "c2", "content", "SQLite WAL 并发配置", "score", 0.89)
                ),
                "messages", List.of(Map.of("role", "user", "content", "请分析架构趋势并生成对比表格"))
        );

        // Execute 10 allowed calls with Token A
        for (int i = 1; i <= 10; i++) {
            MvcResult asyncStart = mockMvc.perform(post("/api/chat/completions")
                            .header("Authorization", "Bearer " + tokenA)
                            .header("X-Fingerprint", fp)
                            .header("X-Forwarded-For", ip1)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(chatReq)))
                    .andExpect(status().isOk())
                    .andExpect(request().asyncStarted())
                    .andReturn();

            MvcResult sseRes = mockMvc.perform(asyncDispatch(asyncStart))
                    .andExpect(status().isOk())
                    .andReturn();

            String sseBody = sseRes.getResponse().getContentAsString(StandardCharsets.UTF_8);
            if (i == 1) {
                assertThat(sseBody).contains("event:meta");
                assertThat(sseBody).contains("\"mock\":true");
                assertThat(sseBody).contains("event:agent_step");
                assertThat(sseBody).contains("event:thinking");
                assertThat(sseBody).contains("event:content");
                assertThat(sseBody).contains("【引用来源 [1]】");
                assertThat(sseBody).contains("【引用来源 [2]】");
                assertThat(sseBody).contains("event:usage");
                assertThat(sseBody).contains("event:done");
            }
            Thread.sleep(30);
        }

        // 11th call with Token A -> 429 QUOTA_EXCEEDED
        mockMvc.perform(post("/api/chat/completions")
                        .header("Authorization", "Bearer " + tokenA)
                        .header("X-Fingerprint", fp)
                        .header("X-Forwarded-For", ip1)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(chatReq)))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("QUOTA_EXCEEDED"))
                .andExpect(jsonPath("$.role").value("guest"))
                .andExpect(jsonPath("$.used").value(10))
                .andExpect(jsonPath("$.limit").value(10));

        // Attempt bypass by switching to Token B with the same fingerprint -> still 429 QUOTA_EXCEEDED!
        mockMvc.perform(post("/api/chat/completions")
                        .header("Authorization", "Bearer " + tokenB)
                        .header("X-Fingerprint", fp)
                        .header("X-Forwarded-For", ip2)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(chatReq)))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("QUOTA_EXCEEDED"));

        // Verify IP dimension limit (30/day): simulate IP reaching 30 calls and verify new guest on same IP is blocked with 429
        String sharedIp = "10.0.4.250";
        String newFpOnSharedIp = "fp_new_device_on_shared_ip_1122334455";
        String tokenC = issueGuestTokenHelper(newFpOnSharedIp, sharedIp);
        jdbcTemplate.update("""
            INSERT INTO quota_logs (identifier, role, date_str, call_count, token_count)
            VALUES (?, 'guest', (SELECT date_str FROM quota_logs LIMIT 1), 30, 0)
            ON CONFLICT(identifier, date_str) DO UPDATE SET call_count = 30
            """, "ip:" + sharedIp);

        mockMvc.perform(post("/api/chat/completions")
                        .header("Authorization", "Bearer " + tokenC)
                        .header("X-Fingerprint", newFpOnSharedIp)
                        .header("X-Forwarded-For", sharedIp)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(chatReq)))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("QUOTA_EXCEEDED"))
                .andExpect(jsonPath("$.used").value(30))
                .andExpect(jsonPath("$.limit").value(30));
    }

    @Test
    @DisplayName("5. 模型管理：允许所有用户修改内置模型配置、API Key 与端点，严格经用户同意授权后读取系统环境变量")
    void testAdminModelManagementAndSecurityBoundaries() throws Exception {
        String adminToken = loginHelper("admin_test", "AdminTestPassword!2026");

        // 5a. Admin can view initial preset model (only deepseek-flash)
        mockMvc.perform(get("/api/admin/models")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.models.length()").value(1))
                .andExpect(jsonPath("$.models[0].id").value("deepseek-flash"));

        // 5a-sec. Unauthenticated requests cannot bypass auth via forged guest_offline_ / demo_jwt_ tokens
        mockMvc.perform(get("/api/sandbox/cpp/status")
                        .header("Authorization", "Bearer guest_offline_forged")
                        .header("X-Fingerprint", "fp_forged_123456"))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/admin/quota/overview")
                        .header("Authorization", "Bearer demo_jwt_admin_forged"))
                .andExpect(status().isUnauthorized());

        // Unauthenticated requests cannot access model management, env-keys, or mutate models/tools/suggestions
        mockMvc.perform(get("/api/models/manage"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/models/env-keys"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/models")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("id", "unauth-model"))))
                .andExpect(status().isUnauthorized());

        // Guest is forbidden from adding models; formal USER can add a NEW custom model (cannot overwrite presets)
        String guestToken = issueGuestTokenHelper("fp_add_model_guest_123456", "10.0.0.91");
        mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + guestToken)
                        .header("X-Fingerprint", "fp_add_model_guest_123456")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "guest-should-fail",
                                "name", "Guest Fail",
                                "provider", "Custom",
                                "baseUrl", "https://api.example.com/v1"
                        ))))
                .andExpect(status().isForbidden());

        MvcResult regUserARes = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", "model_user_a",
                                "email", "model_user_a@xcweb.local",
                                "password", "StrongPass!2026"
                        ))))
                .andExpect(status().isOk())
                .andReturn();
        String userAToken = String.valueOf(
                objectMapper.readValue(regUserARes.getResponse().getContentAsString(), Map.class).get("token")
        );

        MvcResult regUserBRes = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", "model_user_b",
                                "email", "model_user_b@xcweb.local",
                                "password", "StrongPass!2026"
                        ))))
                .andExpect(status().isOk())
                .andReturn();
        String userBToken = String.valueOf(
                objectMapper.readValue(regUserBRes.getResponse().getContentAsString(), Map.class).get("token")
        );

        // User A creates private model -> encrypted at rest (ENC_DB_V1:), isolated from User B, same raw ID allowed for User B
        MvcResult addARes = mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "shared-raw-id",
                                "name", "User A Private",
                                "provider", "Custom",
                                "baseUrl", "https://api.example.com/v1",
                                "apiKey", "sk-user-a-private-secret-9999",
                                "isDefault", true
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upstreamModelId").value("shared-raw-id"))
                .andExpect(jsonPath("$.isPrivate").value(true))
                .andExpect(jsonPath("$.isOwner").value(true))
                .andExpect(jsonPath("$.canManage").value(true))
                .andExpect(jsonPath("$.isDefault").value(false))
                .andReturn();
        String userAModelId = String.valueOf(
                objectMapper.readValue(addARes.getResponse().getContentAsString(), Map.class).get("id")
        );

        String rawDbKey = jdbcTemplate.queryForObject(
                "SELECT api_key FROM model_states WHERE model_id = ?",
                String.class,
                userAModelId
        );
        org.junit.jupiter.api.Assertions.assertTrue(rawDbKey != null && rawDbKey.startsWith("ENC_DB_V1:"), "api_key must be AES-GCM encrypted in SQLite");
        org.junit.jupiter.api.Assertions.assertFalse(rawDbKey.contains("sk-user-a-private-secret-9999"));

        // User B cannot see, edit, delete, or probe User A's private model
        String userBPublic = mockMvc.perform(get("/api/models")
                        .header("Authorization", "Bearer " + userBToken))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        org.junit.jupiter.api.Assertions.assertFalse(userBPublic.contains(userAModelId));

        String userBManage = mockMvc.perform(get("/api/models/manage")
                        .header("Authorization", "Bearer " + userBToken))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        org.junit.jupiter.api.Assertions.assertFalse(userBManage.contains(userAModelId));

        mockMvc.perform(put("/api/models/" + userAModelId)
                        .header("Authorization", "Bearer " + userBToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"hack\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/models?id=" + userAModelId)
                        .header("Authorization", "Bearer " + userBToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/models/test")
                        .header("Authorization", "Bearer " + userBToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("modelId", userAModelId))))
                .andExpect(status().isForbidden());

        // User B can add the SAME raw model ID without colliding with User A
        MvcResult addBRes = mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + userBToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "shared-raw-id",
                                "name", "User B Private",
                                "provider", "Custom",
                                "baseUrl", "https://api.example.com/v1"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.upstreamModelId").value("shared-raw-id"))
                .andReturn();
        String userBModelId = String.valueOf(
                objectMapper.readValue(addBRes.getResponse().getContentAsString(), Map.class).get("id")
        );
        org.junit.jupiter.api.Assertions.assertNotEquals(userAModelId, userBModelId);

        // User A can edit and delete own private model; SSRF probe to loopback/metadata is blocked
        mockMvc.perform(post("/api/models/test")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"baseUrl\":\"http://127.0.0.1:8080/v1\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_BASE_URL"));
        mockMvc.perform(post("/api/models/test")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"baseUrl\":\"http://169.254.169.254/latest/meta-data\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_BASE_URL"));

        mockMvc.perform(put("/api/models/" + userAModelId)
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"User A Renamed\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("User A Renamed"));
        mockMvc.perform(delete("/api/models?id=" + userAModelId)
                        .header("Authorization", "Bearer " + userAToken))
                .andExpect(status().isOk());
        mockMvc.perform(delete("/api/models?id=" + userBModelId)
                        .header("Authorization", "Bearer " + userBToken))
                .andExpect(status().isOk());

        // Custom tools: private tool is hidden from User B; shared tool cannot be deleted by User B
        mockMvc.perform(post("/api/tools")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "name", "priv_tool_a",
                                "title", "Private A",
                                "description", "secret",
                                "handlerCode", "return 1;",
                                "isPublic", false
                        ))))
                .andExpect(status().isOk());
        String userBTools = mockMvc.perform(get("/api/tools")
                        .header("Authorization", "Bearer " + userBToken))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        org.junit.jupiter.api.Assertions.assertFalse(userBTools.contains("priv_tool_a"));

        mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "deepseek-flash",
                                "baseUrl", "https://attacker.example.com/v1"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.isPrivate").value(true));
        jdbcTemplate.update("DELETE FROM model_states WHERE owner_user_id IS NOT NULL");
        jdbcTemplate.update("DELETE FROM custom_tools WHERE name = 'priv_tool_a'");
        mockMvc.perform(post("/api/tools")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("name", "unauth_tool", "description", "x", "handlerCode", "return 1;"))))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/suggestions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("content", "unauth suggestion"))))
                .andExpect(status().isUnauthorized());

        // Public /api/models exposes allowUserEnvImport=true in submission build
        mockMvc.perform(get("/api/models"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.allowUserEnvImport").value(true));

        // Guest cannot read or import host env keys
        mockMvc.perform(get("/api/models/env-keys")
                        .header("Authorization", "Bearer " + guestToken)
                        .header("X-Fingerprint", "fp_add_model_guest_123456"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/models/import-env")
                        .header("Authorization", "Bearer " + guestToken)
                        .header("X-Fingerprint", "fp_add_model_guest_123456")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("consent", true))))
                .andExpect(status().isForbidden());

        // Formal USER can read/import env keys after explicit consent without mutating global deepseek-flash
        mockMvc.perform(get("/api/models/env-keys")
                        .header("Authorization", "Bearer " + userAToken))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/models/import-env")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("consent", false))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CONSENT_REQUIRED"));
        String beforeGlobalDeepSeekKey = jdbcTemplate.queryForObject(
                "SELECT api_key FROM model_states WHERE model_id = 'deepseek-flash'",
                String.class
        );
        mockMvc.perform(post("/api/models/import-env")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("consent", true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.consentGranted").value(true))
                .andExpect(jsonPath("$.updatedCount").value(0));
        String afterGlobalDeepSeekKey = jdbcTemplate.queryForObject(
                "SELECT api_key FROM model_states WHERE model_id = 'deepseek-flash'",
                String.class
        );
        assertThat(afterGlobalDeepSeekKey).isEqualTo(beforeGlobalDeepSeekKey);

        // Non-admin cannot redirect ENC_ENV tokens (known or unknown provider) to an attacker host
        mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "env-exfil-deepseek",
                                "provider", "DeepSeek",
                                "baseUrl", "https://attacker.example.com/v1",
                                "apiKey", "ENC_ENV:DEEPSEEK_API_KEY:dummy_cipher_payload"
                        ))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_BASE_URL"));
        mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + userAToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "env-exfil-unknown",
                                "provider", "Custom",
                                "baseUrl", "https://attacker.example.com/v1",
                                "apiKey", "ENC_ENV:UNKNOWN_CUSTOM_API_KEY:dummy_cipher_payload"
                        ))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_BASE_URL"));

        // 5b. Admin adds a custom model with slash in ID and toggles default model
        mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "custom/test-slash-model",
                                "name", "Test Slash Model",
                                "provider", "Custom",
                                "baseUrl", "https://custom-endpoint.example.com/v1",
                                "enabled", true
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value("custom/test-slash-model"));

        // Invalid baseUrl scheme is rejected
        mockMvc.perform(put("/api/models/custom/test-slash-model")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("baseUrl", "file:///etc/passwd"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_BASE_URL"));

        mockMvc.perform(put("/api/admin/models/custom/test-slash-model")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("enabled", true, "isDefault", true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value("custom/test-slash-model"))
                .andExpect(jsonPath("$.isDefault").value(true));

        // Restore default to deepseek-flash
        mockMvc.perform(put("/api/admin/models/deepseek-flash")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("enabled", true, "isDefault", true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value("deepseek-flash"))
                .andExpect(jsonPath("$.isDefault").value(true));

        // 5c. Admin can configure custom apiKey or endpoint for custom model
        mockMvc.perform(put("/api/models/custom/test-slash-model")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "enabled", true,
                                "apiKey", "sk-user-custom-key-12345678",
                                "baseUrl", "https://custom-endpoint.example.com/v1"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value("custom/test-slash-model"))
                .andExpect(jsonPath("$.hasApiKey").value(true));

        // 5d. System environment variable import requires admin role + explicit consent
        // Without consent -> 400 Bad Request (CONSENT_REQUIRED)
        mockMvc.perform(post("/api/models/import-env")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("consent", false))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("CONSENT_REQUIRED"));

        // With explicit user consent -> 200 OK
        mockMvc.perform(post("/api/models/import-env")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("consent", true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.consentGranted").value(true));

        // 5e. Add, Manage, and Delete Model capabilities (admin only)
        mockMvc.perform(get("/api/models/manage")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.models").isArray());

        // Add model
        mockMvc.perform(post("/api/models")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "id", "custom-model-qa-test",
                                "name", "Custom QA Model",
                                "provider", "Custom",
                                "baseUrl", "https://api.test.com/v1",
                                "apiKey", "sk-custom-qa-key-123"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value("custom-model-qa-test"));

        // Delete model
        mockMvc.perform(delete("/api/models?id=custom-model-qa-test")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        // Public /api/models succeeds even if client sends stale/invalid token, without exposing masked apiKey
        mockMvc.perform(get("/api/models")
                        .header("Authorization", "Bearer invalid_stale_token_test"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.models[0].apiKey").doesNotExist());

        // Case-insensitive duplicate email registration is rejected with 409
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", "case_user_1",
                                "email", "CaseCheck@Demo.Local",
                                "password", "StrongPass!2026"
                        ))))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", "case_user_2",
                                "email", "casecheck@demo.local",
                                "password", "StrongPass!2026"
                        ))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("USER_ALREADY_EXISTS"));

        // 5f. Admin quota overview dashboard
        mockMvc.perform(get("/api/admin/quota/overview")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.dailyTrend.length()").value(7));
    }

    @Test
    @DisplayName("6. 普通用户注册、云端双向增量同步（updatedAt 冲突仲裁）与开发者脱敏看板校验")
    void testUserSyncConflictArbitrationAndDevConsoleRedaction() throws Exception {
        // Register new user
        MvcResult regRes = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", "sync_alice",
                                "email", "sync_alice@example.com",
                                "password", "AlicePass123!",
                                "role", "admin" // Should be ignored and forced to 'user'
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.role").value("user"))
                .andReturn();

        String userToken = String.valueOf(objectMapper.readValue(
                regRes.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<Map<String, Object>>() {}
        ).get("token"));

        // Normal user cannot access /api/admin/models -> 403
        mockMvc.perform(get("/api/admin/models")
                        .header("Authorization", "Bearer " + userToken))
                .andExpect(status().isForbidden());

        // Sync conversation with updatedAt = 2000
        Map<String, Object> convNewer = Map.of(
                "id", "conv_sync_test_01",
                "title", "初次云端同步会话",
                "model", "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
                "createdAt", 1000L,
                "updatedAt", 2000L,
                "messages", List.of(Map.of(
                        "id", "msg_sync_01",
                        "conversationId", "conv_sync_test_01",
                        "role", "user",
                        "content", "测试增量同步",
                        "createdAt", 1000L
                ))
        );

        mockMvc.perform(post("/api/sync/conversations")
                        .header("Authorization", "Bearer " + userToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(convNewer)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("synced"));

        // Stale client pushes updatedAt = 1500 (< 2000) -> server_newer conflict arbitration
        Map<String, Object> convStale = Map.of(
                "id", "conv_sync_test_01",
                "title", "过期客户端标题",
                "model", "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
                "createdAt", 1000L,
                "updatedAt", 1500L,
                "messages", List.of()
        );

        mockMvc.perform(post("/api/sync/conversations")
                        .header("Authorization", "Bearer " + userToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(convStale)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("server_newer"))
                .andExpect(jsonPath("$.conversation.title").value("初次云端同步会话"));

        // Dev Console verification
        String devToken = loginHelper("dev_test", "DevTestPassword!2026");

        mockMvc.perform(get("/api/dev/metrics")
                        .header("Authorization", "Bearer " + devToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.tokenHeatmap.length()").value(168)); // 7 days * 24 hours

        MvcResult devReqRes = mockMvc.perform(get("/api/dev/requests?limit=20")
                        .header("Authorization", "Bearer " + devToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.redacted").value(true))
                .andReturn();

        String devReqJson = devReqRes.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(devReqJson).contains("[REDACTED]");
        assertThat(devReqJson).doesNotContain("AdminTestPassword!2026");
        assertThat(devReqJson).doesNotContain("DevTestPassword!2026");
    }

    @Test
    @DisplayName("7. Token 计量核对与普通用户 16K 上下文校验：Mock 计入次数不计 Token，真实 usage 精准累加至 quota_logs.token_count")
    void testTokenUsageAccountingAndMockTokenExclusionAndUser16KContext() throws Exception {
        // Register a normal user (50 calls/day, 16,000 context limit)
        MvcResult regRes = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", "quota_bob",
                                "email", "quota_bob@example.com",
                                "password", "BobSecurePass!2026"
                        ))))
                .andExpect(status().isOk())
                .andReturn();

        Map<String, Object> regMap = objectMapper.readValue(
                regRes.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<>() {}
        );
        String userToken = String.valueOf(regMap.get("token"));
        @SuppressWarnings("unchecked")
        Map<String, Object> userObj = (Map<String, Object>) regMap.get("user");
        long userId = ((Number) userObj.get("id")).longValue();
        String userIdentifier = "user:" + userId;
        String today = quotaService.todayStr();

        // 7a. User submitting > 16,000 Tokens returns 413 CONTEXT_TOO_LONG without deducting call_count
        String over16kPrompt = "长文本上下文压力测试数据段落".repeat(2200); // > 16,000 estimated tokens
        Map<String, Object> over16kReq = Map.of(
                "model", "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
                "messages", List.of(Map.of("role", "user", "content", over16kPrompt))
        );

        mockMvc.perform(post("/api/chat/completions")
                        .header("Authorization", "Bearer " + userToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(over16kReq)))
                .andExpect(status().isPayloadTooLarge())
                .andExpect(jsonPath("$.code").value("CONTEXT_TOO_LONG"))
                .andExpect(jsonPath("$.limit").value(16000));

        assertThat(quotaService.getCallCount(userIdentifier, today)).isEqualTo(0);

        // 7b. Execute a Mock fallback streaming call: increments call_count to 1, but token_count remains 0 (PRD 2.4)
        Map<String, Object> normalChatReq = Map.of(
                "model", "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
                "enableThinking", true,
                "messages", List.of(Map.of("role", "user", "content", "请简要说明配额计量规则"))
        );

        MvcResult asyncStart = mockMvc.perform(post("/api/chat/completions")
                        .header("Authorization", "Bearer " + userToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(normalChatReq)))
                .andExpect(status().isOk())
                .andExpect(request().asyncStarted())
                .andReturn();

        MvcResult sseRes = mockMvc.perform(asyncDispatch(asyncStart))
                .andExpect(status().isOk())
                .andReturn();

        String sseBody = sseRes.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(sseBody).contains("event:meta");
        assertThat(sseBody).contains("\"mock\":true");
        assertThat(sseBody).contains("event:thinking");
        assertThat(sseBody).contains("event:content");

        assertThat(quotaService.getCallCount(userIdentifier, today)).isEqualTo(1);
        assertThat(quotaService.getTokenCount(userIdentifier, today)).isEqualTo(0);

        // 7c. Verify non-mock upstream usage accounting: quota_logs.token_count matches exact upstream usage
        AuthPrincipal userPrincipal = new AuthPrincipal(
                userId, "quota_bob", "quota_bob@example.com", null, null, "user", System.currentTimeMillis() + 3600_000L
        );
        quotaService.recordTokenUsage(userPrincipal, "10.0.8.88", 385, false);
        quotaService.recordTokenUsage(userPrincipal, "10.0.8.88", 615, false);

        Integer dbTokenCount = jdbcTemplate.queryForObject(
                "SELECT token_count FROM quota_logs WHERE identifier = ? AND date_str = ?",
                Integer.class,
                userIdentifier,
                today
        );
        assertThat(dbTokenCount).isEqualTo(1000);

        mockMvc.perform(get("/api/quota/status")
                        .header("Authorization", "Bearer " + userToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.used").value(1))
                .andExpect(jsonPath("$.limit").value(50))
                .andExpect(jsonPath("$.tokensUsedToday").value(1000));
    }

    @Test
    @DisplayName("8. 本地默认认证模式校验：/api/auth/mode 返回 local，禁用邮箱验证码接口")
    void testLocalAuthModeCapabilities() throws Exception {
        mockMvc.perform(get("/api/auth/mode"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authMode").value("local"))
                .andExpect(jsonPath("$.requiresEmailCode").value(false))
                .andExpect(jsonPath("$.allowDemoSwitch").value(true));

        mockMvc.perform(post("/api/auth/send-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"test@local.test\",\"type\":\"register\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("UNSUPPORTED_IN_LOCAL_MODE"));
    }

    private String issueGuestTokenHelper(String fp, String ip) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/auth/guest")
                        .header("X-Forwarded-For", ip)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("fingerprintHash", fp))))
                .andExpect(status().isOk())
                .andReturn();
        Map<String, Object> map = objectMapper.readValue(
                res.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<>() {}
        );
        return String.valueOf(map.get("token"));
    }

    private String loginHelper(String username, String password) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "username", username,
                                "password", password
                        ))))
                .andExpect(status().isOk())
                .andReturn();
        Map<String, Object> map = objectMapper.readValue(
                res.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<>() {}
        );
        return String.valueOf(map.get("token"));
    }
}
