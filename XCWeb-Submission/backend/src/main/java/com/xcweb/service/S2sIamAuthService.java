package com.xcweb.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.xcweb.config.XcWebProperties;
import com.xcweb.exception.ApiException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.reactive.function.client.WebClient;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * S2S 代理式统一认证中心（Login.Server）客户端适配器。
 * 仅在配置 `XCWEB_AUTH_MODE=s2s_iam` 时启用，负责基于环境变量密钥实时签发
 * `X-Internal-Token` 并代理登录、邮箱验证码注册、令牌续期与密码找回。
 */
@Service
public class S2sIamAuthService {

    private static final Logger log = LoggerFactory.getLogger(S2sIamAuthService.class);

    public static final String S2S_TOKEN_PREFIX = "CaYPt_ServerToServerVerify_";
    private static final Pattern PROJECT_NAME_PATTERN = Pattern.compile("^[a-zA-Z0-9_]+$");
    private static final Pattern EMAIL_CODE_TYPE_PATTERN = Pattern.compile("^(register|reset_password|bind_email)$");

    private final XcWebProperties properties;
    private final WebClient webClient;
    private final ObjectMapper objectMapper;

    public S2sIamAuthService(XcWebProperties properties,
                             WebClient webClient,
                             ObjectMapper objectMapper) {
        this.properties = properties;
        this.webClient = webClient;
        this.objectMapper = objectMapper;
    }

    public record IamUserInfo(
            String iamUserId,
            String username,
            String nickname,
            String email,
            String role,
            int status,
            Integer loginCount
    ) {
    }

    public record IamLoginResult(
            String accessToken,
            String refreshToken,
            long expiresIn,
            IamUserInfo userInfo
    ) {
    }

    private record RawHttpResult(int statusCode, String body) {
    }

    /**
     * 判断当前是否启用公网 S2S 统一认证模式。
     */
    public boolean isS2sIamEnabled() {
        return properties.getSecurity().isS2sIamMode();
    }

    /**
     * 生成实时 S2S 内部鉴权请求头令牌（5 秒防重放时效）。
     */
    public String buildInternalToken() {
        XcWebProperties.Iam iam = properties.getSecurity().getIam();
        return buildInternalToken(System.currentTimeMillis(), iam.getProjectName(), iam.getSecret());
    }

    /**
     * 按规范 `CaYPt_ServerToServerVerify_{timestamp}_{projectName}_{SHA256}` 计算内部令牌。
     */
    public String buildInternalToken(long timestampMs, String projectName, String secret) {
        String safeProject = projectName == null ? "" : projectName.trim();
        if (!PROJECT_NAME_PATTERN.matcher(safeProject).matches()) {
            throw new ApiException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "INVALID_IAM_PROJECT_NAME",
                    "S2S 项目标识仅允许英文字母、数字与下划线"
            );
        }
        if (secret == null || secret.isBlank()) {
            throw new ApiException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "MISSING_IAM_SECRET",
                    "未配置 INTERNAL_AUTH_SECRET，无法向统一认证中心签发 S2S 内部令牌"
            );
        }

        String raw = S2S_TOKEN_PREFIX + timestampMs + "_" + safeProject + "_" + secret;
        String signature = sha256Hex(raw);
        return S2S_TOKEN_PREFIX + timestampMs + "_" + safeProject + "_" + signature;
    }

    /**
     * 将 Login.Server 数值角色编码（0=USER, 10=ADMIN, 20=DEV）映射为 XCWeb 角色标识。
     */
    public String mapIamRole(int iamRoleCode) {
        return switch (iamRoleCode) {
            case 20 -> "dev";
            case 10 -> "admin";
            default -> "user";
        };
    }

    /**
     * 代理用户登录至统一认证中心 `/api/auth/login`（携带 S2S 内部签名头）。
     */
    public IamLoginResult login(String usernameOrEmail, String password) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("username", usernameOrEmail);
        payload.put("password", password);

        JsonNode root = postJson("/api/auth/login", payload, true);
        JsonNode data = root.path("data");
        IamUserInfo userInfo = parseUserInfo(data.path("userInfo"));
        if (userInfo.status() != 0) {
            throw new ApiException(HttpStatus.FORBIDDEN, "IAM_ACCOUNT_DISABLED", "账号状态异常或已被封禁，暂无法登录");
        }
        return new IamLoginResult(
                data.path("accessToken").asText(""),
                data.path("refreshToken").asText(""),
                data.path("expiresIn").asLong(7200L),
                userInfo
        );
    }

    /**
     * 请求统一认证中心发送邮箱验证码。
     */
    public void sendCode(String email, String type) {
        String safeEmail = email == null ? "" : email.trim();
        String safeType = (type == null || type.isBlank()) ? "register" : type.trim();
        if (safeEmail.isBlank() || !EMAIL_CODE_TYPE_PATTERN.matcher(safeType).matches()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_CODE_PARAMS", "邮箱地址或验证码业务类型不合法");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("email", safeEmail);
        payload.put("type", safeType);
        postJson("/api/auth/send-code", payload, false);
    }

    /**
     * 代理邮箱验证码注册，注册成功后自动完成 S2S 登录并返回双端令牌信息。
     */
    public IamLoginResult register(String username, String email, String code, String password, String nickname) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("username", username);
        payload.put("email", email);
        payload.put("code", code);
        payload.put("password", password);
        if (nickname != null && !nickname.isBlank()) {
            payload.put("nickname", nickname.trim());
        }
        postJson("/api/auth/register", payload, false);
        return login(username, password);
    }

    /**
     * 代理刷新访问令牌至统一认证中心 `/api/auth/refresh-token`。
     */
    public IamLoginResult refreshToken(String refreshToken) {
        if (refreshToken == null || refreshToken.isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_REFRESH_TOKEN", "缺少刷新令牌");
        }
        JsonNode root = postJson("/api/auth/refresh-token", Map.of("refreshToken", refreshToken.trim()), true);
        JsonNode data = root.path("data");
        IamUserInfo userInfo = parseUserInfo(data.path("userInfo"));
        return new IamLoginResult(
                data.path("accessToken").asText(""),
                data.path("refreshToken").asText(""),
                data.path("expiresIn").asLong(7200L),
                userInfo
        );
    }

    /**
     * 代理重置密码至统一认证中心 `/api/auth/reset-password`。
     */
    public void resetPassword(String email, String code, String newPassword) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("email", email);
        payload.put("code", code);
        payload.put("newPassword", newPassword);
        postJson("/api/auth/reset-password", payload, false);
    }

    private JsonNode postJson(String path, Map<String, Object> payload, boolean withS2sToken) {
        XcWebProperties.Iam iam = properties.getSecurity().getIam();
        String baseUrl = iam.getBaseUrl() == null ? "" : iam.getBaseUrl().trim().replaceAll("/+$", "");
        if (baseUrl.isBlank()) {
            throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "MISSING_IAM_BASE_URL", "未配置 XCWEB_IAM_BASE_URL");
        }

        String internalToken = withS2sToken ? buildInternalToken() : null;
        int timeoutMs = Math.max(1000, iam.getTimeoutMs());

        RawHttpResult raw;
        try {
            WebClient.RequestBodySpec req = webClient.post()
                    .uri(baseUrl + path)
                    .contentType(MediaType.APPLICATION_JSON);
            if (internalToken != null) {
                req = req.header("X-Internal-Token", internalToken);
            }
            raw = req.bodyValue(payload)
                    .exchangeToMono(resp -> resp.bodyToMono(String.class)
                            .defaultIfEmpty("")
                            .map(body -> new RawHttpResult(resp.statusCode().value(), body)))
                    .block(Duration.ofMillis(timeoutMs));
        } catch (ApiException ex) {
            throw ex;
        } catch (Exception ex) {
            log.warn("调用 S2S 统一认证中心失败 path={}, reason={}", path, ex.getMessage());
            throw new ApiException(HttpStatus.BAD_GATEWAY, "IAM_UNAVAILABLE", "统一认证中心暂不可用或响应超时，请稍后再试");
        }

        if (raw == null || raw.body().isBlank()) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "IAM_EMPTY_RESPONSE", "统一认证中心返回空响应");
        }

        JsonNode root;
        try {
            root = objectMapper.readTree(raw.body());
        } catch (Exception ex) {
            log.warn("解析统一认证中心响应 JSON 失败 status={}, body={}", raw.statusCode(), raw.body());
            throw new ApiException(HttpStatus.BAD_GATEWAY, "IAM_INVALID_RESPONSE", "统一认证中心返回格式异常");
        }

        int bizCode = root.path("code").asInt(raw.statusCode() >= 400 ? raw.statusCode() : 500);
        String msg = root.path("message").asText("认证服务处理失败");
        if (raw.statusCode() >= 400 || bizCode != 200) {
            throw mapIamBusinessError(raw.statusCode(), bizCode, msg);
        }
        return root;
    }

    private IamUserInfo parseUserInfo(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "IAM_MISSING_USER", "统一认证中心未返回用户信息");
        }
        String username = node.path("username").asText("").trim();
        if (username.isBlank()) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "IAM_MISSING_USERNAME", "统一认证中心返回用户名为空");
        }
        String email = node.path("email").isNull() ? "" : node.path("email").asText("").trim();
        String rawNickname = node.path("nickname").isMissingNode() || node.path("nickname").isNull()
                ? ""
                : node.path("nickname").asText("").trim();
        String nickname = rawNickname.isBlank() ? username : rawNickname;
        int roleCode = node.path("role").asInt(0);
        int status = node.path("status").asInt(0);
        Integer loginCount = (node.has("loginCount") && !node.path("loginCount").isNull())
                ? node.path("loginCount").asInt()
                : null;
        return new IamUserInfo(
                node.path("id").asText(""),
                username,
                nickname,
                email,
                mapIamRole(roleCode),
                status,
                loginCount
        );
    }

    private ApiException mapIamBusinessError(int httpStatus, int bizCode, String message) {
        HttpStatus status = switch (bizCode) {
            case 401, 1001, 1005 -> HttpStatus.UNAUTHORIZED;
            case 403, 1006, 1007, 1008 -> HttpStatus.FORBIDDEN;
            case 1002, 1003, 1004 -> HttpStatus.CONFLICT;
            case 1011 -> HttpStatus.TOO_MANY_REQUESTS;
            case 400, 1009, 1010, 1012 -> HttpStatus.BAD_REQUEST;
            default -> (httpStatus >= 400 && httpStatus < 500)
                    ? HttpStatus.valueOf(httpStatus)
                    : HttpStatus.BAD_GATEWAY;
        };
        return new ApiException(status, "IAM_ERROR_" + bizCode, message);
    }

    private String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 algorithm unavailable", e);
        }
    }
}
