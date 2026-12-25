package com.xcweb.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import com.xcweb.config.XcWebProperties;
import com.xcweb.exception.ApiException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.reactive.function.client.WebClient;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

class S2sIamAuthServiceTests {

    private S2sIamAuthService createService(XcWebProperties props) {
        return new S2sIamAuthService(props, WebClient.builder().build(), new ObjectMapper());
    }

    @Test
    @DisplayName("白盒单测 1：X-Internal-Token 生成严格符合前缀、项目名与 SHA-256 签名公式")
    void testBuildInternalTokenFormula() throws Exception {
        XcWebProperties props = new XcWebProperties();
        S2sIamAuthService service = createService(props);

        long ts = 1791530000123L;
        String project = "XCWeb_Prod01";
        String secret = "unit-test-s2s-secret-2026";
        String token = service.buildInternalToken(ts, project, secret);

        assertTrue(token.startsWith("CaYPt_ServerToServerVerify_"));
        String payload = token.substring("CaYPt_ServerToServerVerify_".length());
        int firstUnder = payload.indexOf('_');
        int lastUnder = payload.lastIndexOf('_');
        assertEquals(String.valueOf(ts), payload.substring(0, firstUnder));
        assertEquals(project, payload.substring(firstUnder + 1, lastUnder));

        String actualSig = payload.substring(lastUnder + 1);
        assertTrue(actualSig.matches("[0-9a-f]{64}"));

        String expectedRaw = "CaYPt_ServerToServerVerify_" + ts + "_" + project + "_" + secret;
        String expectedSig = HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256").digest(expectedRaw.getBytes(StandardCharsets.UTF_8))
        );
        assertEquals(expectedSig, actualSig);
    }

    @Test
    @DisplayName("白盒单测 2：非法项目名字符集与缺失根密钥均显式拦截（Fail-Closed）")
    void testBuildInternalTokenValidation() {
        XcWebProperties props = new XcWebProperties();
        S2sIamAuthService service = createService(props);

        ApiException badProjHyphen = assertThrows(ApiException.class,
                () -> service.buildInternalToken(1000L, "xc-web", "secret"));
        assertEquals("INVALID_IAM_PROJECT_NAME", badProjHyphen.getCode());

        ApiException badProjSpace = assertThrows(ApiException.class,
                () -> service.buildInternalToken(1000L, "XC Web", "secret"));
        assertEquals("INVALID_IAM_PROJECT_NAME", badProjSpace.getCode());

        ApiException missingSecret = assertThrows(ApiException.class,
                () -> service.buildInternalToken(1000L, "XCWeb", "  "));
        assertEquals("MISSING_IAM_SECRET", missingSecret.getCode());
    }

    @Test
    @DisplayName("白盒单测 3：IAM 角色数字编码精确映射为 XCWeb 角色字符串")
    void testMapIamRole() {
        S2sIamAuthService service = createService(new XcWebProperties());
        assertEquals("user", service.mapIamRole(0));
        assertEquals("admin", service.mapIamRole(10));
        assertEquals("dev", service.mapIamRole(20));
        assertEquals("user", service.mapIamRole(999));
    }

    @Test
    @DisplayName("白盒单测 4：精确解析并透传 Login.Server 业务错误码（1005 -> 401，1007 -> 403）")
    void testIamErrorCodeMapping() throws Exception {
        AtomicReference<String> mockRespRef = new AtomicReference<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/auth/login", exchange -> {
            byte[] bytes = mockRespRef.get().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json;charset=UTF-8");
            exchange.sendResponseHeaders(200, bytes.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(bytes);
            }
        });
        server.start();
        try {
            XcWebProperties props = new XcWebProperties();
            props.getSecurity().setAuthMode("s2s_iam");
            props.getSecurity().getIam().setBaseUrl("http://127.0.0.1:" + server.getAddress().getPort());
            props.getSecurity().getIam().setProjectName("XCWeb");
            props.getSecurity().getIam().setSecret("mock-secret-xyz");
            S2sIamAuthService service = createService(props);

            mockRespRef.set("{\"code\":1005,\"message\":\"密码错误，还可尝试 4 次\",\"data\":null}");
            ApiException ex401 = assertThrows(ApiException.class, () -> service.login("alice", "bad"));
            assertEquals(HttpStatus.UNAUTHORIZED, ex401.getStatus());
            assertTrue(ex401.getMessage().contains("密码错误"));

            mockRespRef.set("{\"code\":1007,\"message\":\"账号已被封禁\",\"data\":null}");
            ApiException ex403 = assertThrows(ApiException.class, () -> service.login("banned", "pass"));
            assertEquals(HttpStatus.FORBIDDEN, ex403.getStatus());
            assertTrue(ex403.getMessage().contains("封禁"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    @DisplayName("白盒单测 5：2.0.0 默认公网 S2S 安全基线与快捷切换强制互斥锁验证")
    void testPublicDefaultSecurityPostureAndDemoLock() {
        XcWebProperties defaults = new XcWebProperties();
        assertTrue(defaults.getSecurity().isS2sIamMode());
        assertFalse(defaults.getSecurity().isInitDemoAccounts());
        assertFalse(defaults.getSecurity().isEffectiveDemoSwitchAllowed());

        // 即使误配置 allowDemoSwitch=true，s2s_iam 模式下依然必须强制关闭快捷切换
        defaults.getSecurity().setAuthMode("S2S-IAM");
        defaults.getSecurity().setAllowDemoSwitch(true);
        assertTrue(defaults.getSecurity().isS2sIamMode());
        assertFalse(defaults.getSecurity().isEffectiveDemoSwitchAllowed());

        // 显式切回 local 并放行时才允许演示切换
        defaults.getSecurity().setAuthMode("local");
        assertFalse(defaults.getSecurity().isS2sIamMode());
        assertTrue(defaults.getSecurity().isEffectiveDemoSwitchAllowed());
    }
}
