package com.xcweb;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)
@TestPropertySource(properties = {
        "spring.datasource.url=jdbc:sqlite:target/test-xcweb-s2s.db?journal_mode=WAL&busy_timeout=5000",
        "xcweb.security.auth-mode=s2s_iam",
        "xcweb.security.allow-demo-switch=false",
        "xcweb.security.iam.project-name=XCWeb",
        "xcweb.security.iam.secret=whitebox-s2s-secret-2026",
        "xcweb.security.iam.timeout-ms=4000",
        "xcweb.security.admin-username=admin_s2s_test",
        "xcweb.security.admin-password=AdminS2sPassword!2026",
        "xcweb.security.dev-username=dev_s2s_test",
        "xcweb.security.dev-password=DevS2sPassword!2026"
})
class S2sIamWhiteBoxIntegrationTests {

    private static final String TEST_SECRET = "whitebox-s2s-secret-2026";
    private static final ObjectMapper JSON = new ObjectMapper();
    private static HttpServer mockIamServer;
    private static int mockPort;

    private static final AtomicInteger mockIamRoleToReturn = new AtomicInteger(0);
    private static final AtomicReference<String> lastVerifiedInternalToken = new AtomicReference<>("");
    private static final AtomicReference<String> lastRegisteredCode = new AtomicReference<>("");

    @BeforeAll
    static void startMockIamServer() throws Exception {
        mockIamServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        mockPort = mockIamServer.getAddress().getPort();

        mockIamServer.createContext("/api/auth/login", exchange -> {
            if (!verifyS2sHeader(exchange)) {
                return;
            }
            JsonNode req = JSON.readTree(exchange.getRequestBody());
            String username = req.path("username").asText("");
            String password = req.path("password").asText("");

            if ("wrongpass".equals(password)) {
                sendJson(exchange, 200, "{\"code\":1005,\"message\":\"密码错误，还剩 4 次机会\",\"data\":null}");
                return;
            }
            if ("banned_user".equals(username)) {
                sendJson(exchange, 200, "{\"code\":1007,\"message\":\"账号已被封禁\",\"data\":null}");
                return;
            }
            int roleCode = mockIamRoleToReturn.get();
            String resp = String.format(
                    "{\"code\":200,\"message\":\"登录成功\",\"data\":{"
                            + "\"accessToken\":\"iam-access-%s\",\"refreshToken\":\"iam-refresh-%s\",\"expiresIn\":7200,"
                            + "\"userInfo\":{\"id\":\"88\",\"username\":\"%s\",\"nickname\":\"昵称_%s\",\"email\":\"%s@iam.test\",\"role\":%d,\"status\":0,\"loginCount\":1}"
                            + "}}",
                    username, username, username, username, username, roleCode
            );
            sendJson(exchange, 200, resp);
        });

        mockIamServer.createContext("/api/auth/send-code", exchange -> {
            JsonNode req = JSON.readTree(exchange.getRequestBody());
            String email = req.path("email").asText("");
            if (email.isBlank()) {
                sendJson(exchange, 400, "{\"code\":400,\"message\":\"邮箱不能为空\",\"data\":null}");
                return;
            }
            sendJson(exchange, 200, "{\"code\":200,\"message\":\"验证码已发送至您的邮箱\",\"data\":null}");
        });

        mockIamServer.createContext("/api/auth/register", exchange -> {
            JsonNode req = JSON.readTree(exchange.getRequestBody());
            lastRegisteredCode.set(req.path("code").asText(""));
            if (!"123456".equals(req.path("code").asText(""))) {
                sendJson(exchange, 200, "{\"code\":1010,\"message\":\"验证码错误或已失效\",\"data\":null}");
                return;
            }
            String username = req.path("username").asText("");
            String email = req.path("email").asText("");
            String resp = String.format(
                    "{\"code\":200,\"message\":\"注册成功\",\"data\":{\"id\":\"99\",\"username\":\"%s\",\"email\":\"%s\",\"role\":0,\"status\":0}}",
                    username, email
            );
            sendJson(exchange, 200, resp);
        });

        mockIamServer.createContext("/api/auth/refresh-token", exchange -> {
            if (!verifyS2sHeader(exchange)) {
                return;
            }
            JsonNode req = JSON.readTree(exchange.getRequestBody());
            String rt = req.path("refreshToken").asText("");
            if (!rt.startsWith("iam-refresh-")) {
                sendJson(exchange, 200, "{\"code\":401,\"message\":\"刷新令牌无效\",\"data\":null}");
                return;
            }
            String resp = "{\"code\":200,\"message\":\"刷新Token成功\",\"data\":{"
                    + "\"accessToken\":\"iam-access-new\",\"refreshToken\":\"iam-refresh-new\",\"expiresIn\":7200,"
                    + "\"userInfo\":{\"id\":\"88\",\"username\":\"iam_alice\",\"email\":\"iam_alice@iam.test\",\"role\":20,\"status\":0}"
                    + "}}";
            sendJson(exchange, 200, resp);
        });

        mockIamServer.start();
    }

    @AfterAll
    static void stopMockIamServer() {
        if (mockIamServer != null) {
            mockIamServer.stop(0);
        }
    }

    @DynamicPropertySource
    static void registerDynamicProps(DynamicPropertyRegistry registry) {
        registry.add("xcweb.security.iam.base-url", () -> "http://127.0.0.1:" + mockPort);
    }

    private static boolean verifyS2sHeader(HttpExchange exchange) throws IOException {
        String token = exchange.getRequestHeaders().getFirst("X-Internal-Token");
        if (token == null || !token.startsWith("CaYPt_ServerToServerVerify_")) {
            sendJson(exchange, 403, "{\"code\":403,\"message\":\"缺少 X-Internal-Token\"}");
            return false;
        }
        String payload = token.substring("CaYPt_ServerToServerVerify_".length());
        int first = payload.indexOf('_');
        int last = payload.lastIndexOf('_');
        if (first <= 0 || last <= first) {
            sendJson(exchange, 403, "{\"code\":403,\"message\":\"Token 结构非法\"}");
            return false;
        }
        String tsStr = payload.substring(0, first);
        String project = payload.substring(first + 1, last);
        String sig = payload.substring(last + 1);
        long diff = Math.abs(System.currentTimeMillis() - Long.parseLong(tsStr));
        if (!"XCWeb".equals(project) || diff > 5000L) {
            sendJson(exchange, 403, "{\"code\":403,\"message\":\"项目未授权或时间戳超时\"}");
            return false;
        }
        try {
            String raw = "CaYPt_ServerToServerVerify_" + tsStr + "_" + project + "_" + TEST_SECRET;
            String expected = HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(raw.getBytes(StandardCharsets.UTF_8))
            );
            if (!expected.equals(sig)) {
                sendJson(exchange, 403, "{\"code\":403,\"message\":\"防伪签名无效\"}");
                return false;
            }
        } catch (Exception e) {
            sendJson(exchange, 500, "{\"code\":500,\"message\":\"SHA256 error\"}");
            return false;
        }
        lastVerifiedInternalToken.set(token);
        return true;
    }

    private static void sendJson(HttpExchange exchange, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json;charset=UTF-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        this.mockMvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        mockIamRoleToReturn.set(0);
        lastVerifiedInternalToken.set("");
        lastRegisteredCode.set("");
        jdbcTemplate.update("DELETE FROM conversations");
        jdbcTemplate.update("DELETE FROM users WHERE role = 'user' OR username LIKE 'iam_%'");
    }

    @Test
    @DisplayName("白盒集成 1：/api/auth/mode 正确暴露 s2s_iam 能力开关，禁用 demo-switch 时拒绝一键切换并保留游客登录")
    void testAuthModeAndDemoSwitchGate() throws Exception {
        mockMvc.perform(get("/api/auth/mode"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authMode").value("s2s_iam"))
                .andExpect(jsonPath("$.requiresEmailCode").value(true))
                .andExpect(jsonPath("$.allowDemoSwitch").value(false));

        mockMvc.perform(post("/api/auth/demo-switch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"role\":\"admin\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("DEMO_SWITCH_DISABLED"));

        mockMvc.perform(get("/api/auth/me")
                        .header("Authorization", "Bearer demo_jwt_admin_123456"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("UNAUTHORIZED"));

        mockMvc.perform(get("/api/dev/metrics")
                        .header("Authorization", "Bearer demo_jwt_dev_123456"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_TOKEN"));

        mockMvc.perform(post("/api/auth/guest")
                        .header("X-Forwarded-For", "10.9.8.7")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"fingerprintHash\":\"fp_s2s_guest_1234567890\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.role").value("guest"));
    }

    @Test
    @DisplayName("白盒集成 2：S2S 登录校验 X-Internal-Token、创建不可本地密码登录的联邦影子用户，并随 IAM 角色提权同步升级")
    void testS2sLoginShadowFederationAndRolePromotion() throws Exception {
        // 首次以普通用户 (role=0) 通过 S2S 登录
        MvcResult firstLogin = mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"iam_alice\",\"password\":\"goodpass\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authMode").value("s2s_iam"))
                .andExpect(jsonPath("$.user.username").value("iam_alice"))
                .andExpect(jsonPath("$.user.nickname").value("昵称_iam_alice"))
                .andExpect(jsonPath("$.user.role").value("user"))
                .andExpect(jsonPath("$.user.loginCount").value(1))
                .andExpect(jsonPath("$.iamRefreshToken").value("iam-refresh-iam_alice"))
                .andReturn();

        assertThat(lastVerifiedInternalToken.get()).startsWith("CaYPt_ServerToServerVerify_");

        Map<String, Object> body1 = JSON.readValue(
                firstLogin.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<>() {}
        );
        String jwtUser = String.valueOf(body1.get("token"));

        mockMvc.perform(get("/api/auth/me")
                        .header("Authorization", "Bearer " + jwtUser))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.nickname").value("昵称_iam_alice"));

        // 检查 SQLite 联邦影子用户密码哈希不可用于本地暴力登录
        String storedHash = jdbcTemplate.queryForObject(
                "SELECT password_hash FROM users WHERE username = 'iam_alice'", String.class
        );
        assertThat(storedHash).startsWith("{iam-disabled}");

        // 普通用户访问 /api/dev/metrics 应被拒绝 (403)
        mockMvc.perform(get("/api/dev/metrics")
                        .header("Authorization", "Bearer " + jwtUser))
                .andExpect(status().isForbidden());

        // 模拟 Login.Server 将 iam_alice 提权为 DEV (role=20)，再次通过 S2S 登录应自动同步本地角色权限
        mockIamRoleToReturn.set(20);
        MvcResult promotedLogin = mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"iam_alice\",\"password\":\"goodpass\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.role").value("dev"))
                .andReturn();

        Map<String, Object> body2 = JSON.readValue(
                promotedLogin.getResponse().getContentAsString(StandardCharsets.UTF_8),
                new TypeReference<>() {}
        );
        String jwtDev = String.valueOf(body2.get("token"));

        mockMvc.perform(get("/api/dev/metrics")
                        .header("Authorization", "Bearer " + jwtDev))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("白盒集成 3：S2S 密码错误(401)/封禁账号(403)禁止本地旁路降级")
    void testS2sRejectionsDoNotBypass() throws Exception {
        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"iam_alice\",\"password\":\"wrongpass\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("IAM_ERROR_1005"));

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"banned_user\",\"password\":\"goodpass\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("IAM_ERROR_1007"));
    }

    @Test
    @DisplayName("白盒集成 4：S2S 邮箱验证码发送、注册校验与令牌无感刷新全链路验证")
    void testS2sSendCodeRegisterAndRefreshToken() throws Exception {
        mockMvc.perform(post("/api/auth/send-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"iam_bob@iam.test\",\"type\":\"register\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.message").exists());

        // 缺少验证码时被前置拦截返回 400
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"iam_bob\",\"email\":\"iam_bob@iam.test\",\"password\":\"Pass123456\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MISSING_EMAIL_CODE"));

        // 错误验证码被 Login.Server 拒绝
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"iam_bob\",\"email\":\"iam_bob@iam.test\",\"code\":\"000000\",\"password\":\"Pass123456\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("IAM_ERROR_1010"));

        // 正确验证码注册并自动走 S2S 登录签发 XCWeb JWT
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"iam_bob\",\"email\":\"iam_bob@iam.test\",\"code\":\"123456\",\"password\":\"Pass123456\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authMode").value("s2s_iam"))
                .andExpect(jsonPath("$.user.username").value("iam_bob"))
                .andExpect(jsonPath("$.token").isNotEmpty());
        assertThat(lastRegisteredCode.get()).isEqualTo("123456");

        // 刷新令牌同步校验 S2S X-Internal-Token 与联邦角色返回
        mockMvc.perform(post("/api/auth/refresh-token")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refreshToken\":\"iam-refresh-iam_alice\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.role").value("dev"))
                .andExpect(jsonPath("$.iamRefreshToken").value("iam-refresh-new"));
    }

    @Test
    @DisplayName("白盒集成 5：联邦影子用户邮箱与本地已有账号邮箱冲突时不触发 SQLite 唯一约束 500")
    void testFederatedEmailConflictSafety() throws Exception {
        jdbcTemplate.update(
                "INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)",
                "local_existing", "iam_conflict@iam.test", "{noop}x", "user"
        );
        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"iam_conflict\",\"password\":\"goodpass\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.username").value("iam_conflict"))
                .andExpect(jsonPath("$.user.email").value(""));
    }
}
