package com.xcweb.controller;

import com.xcweb.config.XcWebProperties;
import com.xcweb.exception.ApiException;
import com.xcweb.security.AuthPrincipal;
import com.xcweb.security.TokenService;
import com.xcweb.service.QuotaService;
import com.xcweb.service.S2sIamAuthService;
import com.xcweb.util.ClientIpUtils;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.sql.PreparedStatement;
import java.sql.Statement;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final JdbcTemplate jdbcTemplate;
    private final PasswordEncoder passwordEncoder;
    private final TokenService tokenService;
    private final QuotaService quotaService;
    private final XcWebProperties properties;
    private final S2sIamAuthService s2sIamAuthService;

    public AuthController(JdbcTemplate jdbcTemplate,
                          PasswordEncoder passwordEncoder,
                          TokenService tokenService,
                          QuotaService quotaService,
                          XcWebProperties properties,
                          S2sIamAuthService s2sIamAuthService) {
        this.jdbcTemplate = jdbcTemplate;
        this.passwordEncoder = passwordEncoder;
        this.tokenService = tokenService;
        this.quotaService = quotaService;
        this.properties = properties;
        this.s2sIamAuthService = s2sIamAuthService;
    }

    @GetMapping("/mode")
    public Map<String, Object> getAuthMode() {
        boolean isS2s = s2sIamAuthService.isS2sIamEnabled();
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("authMode", isS2s ? "s2s_iam" : "local");
        resp.put("requiresEmailCode", isS2s);
        resp.put("allowDemoSwitch", properties.getSecurity().isEffectiveDemoSwitchAllowed());
        return resp;
    }

    @PostMapping("/send-code")
    public Map<String, Object> sendEmailCode(@RequestBody Map<String, Object> body) {
        if (!s2sIamAuthService.isS2sIamEnabled()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "UNSUPPORTED_IN_LOCAL_MODE", "当前本地认证模式无需邮箱验证码");
        }
        String email = body != null && body.get("email") != null ? String.valueOf(body.get("email")).trim() : "";
        String type = body != null && body.get("type") != null ? String.valueOf(body.get("type")).trim() : "register";
        s2sIamAuthService.sendCode(email, type);
        return Map.of("message", "验证码已发送至您的邮箱，请注意查收");
    }

    @PostMapping("/reset-password")
    public Map<String, Object> resetPassword(@RequestBody Map<String, Object> body) {
        if (!s2sIamAuthService.isS2sIamEnabled()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "UNSUPPORTED_IN_LOCAL_MODE", "当前本地认证模式不支持邮箱找回密码");
        }
        String email = body != null && body.get("email") != null ? String.valueOf(body.get("email")).trim() : "";
        String code = body != null && body.get("code") != null ? String.valueOf(body.get("code")).trim() : "";
        String newPassword = body != null && body.get("newPassword") != null ? String.valueOf(body.get("newPassword")) : "";
        if (email.isBlank() || code.isBlank() || newPassword.length() < 6) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_RESET_PARAMS", "请完整填写邮箱、验证码和至少 6 位的新密码");
        }
        s2sIamAuthService.resetPassword(email, code, newPassword);
        return Map.of("message", "密码重置成功，请使用新密码登录");
    }

    @PostMapping("/refresh-token")
    public Map<String, Object> refreshToken(@RequestBody Map<String, Object> body) {
        if (!s2sIamAuthService.isS2sIamEnabled()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "UNSUPPORTED_IN_LOCAL_MODE", "当前本地认证模式无 S2S 刷新令牌");
        }
        String refreshToken = body != null && body.get("refreshToken") != null
                ? String.valueOf(body.get("refreshToken")).trim()
                : "";
        S2sIamAuthService.IamLoginResult iamRes = s2sIamAuthService.refreshToken(refreshToken);
        return buildFederatedAuthResponse(iamRes);
    }

    @PostMapping("/guest")
    public Map<String, Object> issueGuestToken(@RequestBody Map<String, Object> body,
                                               HttpServletRequest request) {
        String fingerprintHash = body != null && body.get("fingerprintHash") != null
                ? String.valueOf(body.get("fingerprintHash")).trim()
                : "";
        if (fingerprintHash.isBlank() || fingerprintHash.length() < 8) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FINGERPRINT", "必须提供有效的浏览器指纹哈希（fingerprintHash）");
        }

        String clientIp = ClientIpUtils.getClientIp(request);
        quotaService.checkAndIncrementTokenIssue(fingerprintHash, clientIp);

        String sanitizedFp = fingerprintHash.replaceAll("[^a-zA-Z0-9]", "");
        String suffix = sanitizedFp.length() >= 12
                ? sanitizedFp.substring(0, 12)
                : String.format("%-12s", sanitizedFp).replace(' ', '0');
        String guestId = "guest_" + suffix.toLowerCase();
        jdbcTemplate.update("""
                INSERT INTO guest_sessions (guest_id, fingerprint_hash, issue_ip, revoked)
                VALUES (?, ?, ?, 0)
                ON CONFLICT(guest_id) DO UPDATE SET
                    fingerprint_hash = excluded.fingerprint_hash,
                    issue_ip = excluded.issue_ip,
                    last_seen_at = CURRENT_TIMESTAMP,
                    revoked = 0
                """,
                guestId, fingerprintHash, clientIp
        );

        TokenService.IssuedToken issued = tokenService.issueGuestToken(guestId, fingerprintHash);

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("token", issued.token());
        resp.put("guestId", guestId);
        resp.put("fingerprintHash", fingerprintHash);
        resp.put("role", "guest");
        resp.put("expiresAt", issued.expiresAt());
        return resp;
    }

    @PostMapping("/register")
    public Map<String, Object> register(@RequestBody Map<String, Object> body) {
        String username = body != null && body.get("username") != null ? String.valueOf(body.get("username")).trim() : "";
        String email = body != null && body.get("email") != null ? String.valueOf(body.get("email")).trim() : "";
        String password = body != null && body.get("password") != null ? String.valueOf(body.get("password")) : "";
        String code = body != null && body.get("code") != null ? String.valueOf(body.get("code")).trim() : "";
        String nickname = body != null && body.get("nickname") != null ? String.valueOf(body.get("nickname")).trim() : "";

        if (username.length() < 2 || username.length() > 50) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_USERNAME", "用户名长度须在 2–50 个字符之间");
        }
        if (password.length() < 6) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PASSWORD", "密码长度不能少于 6 位");
        }

        if (s2sIamAuthService.isS2sIamEnabled()) {
            if (email.isBlank()) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_EMAIL", "统一认证模式下注册必须填写电子邮箱");
            }
            if (code.isBlank()) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_EMAIL_CODE", "请输入邮箱收到的 6 位验证码");
            }
            S2sIamAuthService.IamLoginResult iamRes = s2sIamAuthService.register(username, email, code, password, nickname);
            return buildFederatedAuthResponse(iamRes);
        }

        if (email.isBlank()) {
            email = username + "@user.xcweb.local";
        }

        Integer existingUser = jdbcTemplate.queryForObject(
                "SELECT COUNT(1) FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)",
                Integer.class,
                username, email
        );
        if (existingUser != null && existingUser > 0) {
            throw new ApiException(HttpStatus.CONFLICT, "USER_ALREADY_EXISTS", "用户名或邮箱已被注册");
        }

        // Public registration strictly creates 'user' role only
        String role = "user";
        String finalNickname = nickname.isBlank() ? username : nickname;
        String passwordHash = passwordEncoder.encode(password);
        String finalEmail = email;

        KeyHolder keyHolder = new GeneratedKeyHolder();
        jdbcTemplate.update(connection -> {
            PreparedStatement ps = connection.prepareStatement(
                    "INSERT INTO users (username, nickname, email, password_hash, role) VALUES (?, ?, ?, ?, ?)",
                    Statement.RETURN_GENERATED_KEYS
            );
            ps.setString(1, username);
            ps.setString(2, finalNickname);
            ps.setString(3, finalEmail);
            ps.setString(4, passwordHash);
            ps.setString(5, role);
            return ps;
        }, keyHolder);

        Number key = keyHolder.getKey();
        long userId = key != null ? key.longValue() : jdbcTemplate.queryForObject(
                "SELECT id FROM users WHERE username = ?", Long.class, username
        );

        return createUserAuthResponse(userId, username, finalNickname, finalEmail, role, Instant.now().toString(), 1);
    }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody Map<String, Object> body) {
        String usernameOrEmail = body != null && body.get("username") != null
                ? String.valueOf(body.get("username")).trim()
                : "";
        String password = body != null && body.get("password") != null
                ? String.valueOf(body.get("password"))
                : "";

        if (usernameOrEmail.isBlank() || password.isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MISSING_CREDENTIALS", "请输入用户名和密码");
        }

        if (s2sIamAuthService.isS2sIamEnabled()) {
            S2sIamAuthService.IamLoginResult iamRes = s2sIamAuthService.login(usernameOrEmail, password);
            return buildFederatedAuthResponse(iamRes);
        }

        List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                "SELECT id, username, nickname, email, password_hash, role, created_at FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)",
                usernameOrEmail, usernameOrEmail
        );
        if (rows.isEmpty()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "BAD_CREDENTIALS", "用户名或密码错误");
        }

        Map<String, Object> userRow = rows.get(0);
        String passwordHash = String.valueOf(userRow.get("password_hash"));
        if (!passwordEncoder.matches(password, passwordHash)) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "BAD_CREDENTIALS", "用户名或密码错误");
        }

        long userId = ((Number) userRow.get("id")).longValue();
        String username = String.valueOf(userRow.get("username"));
        String rawNick = userRow.get("nickname") != null ? String.valueOf(userRow.get("nickname")).trim() : "";
        String nickname = rawNick.isBlank() ? username : rawNick;
        String email = userRow.get("email") != null ? String.valueOf(userRow.get("email")) : "";
        String role = String.valueOf(userRow.get("role"));
        String createdAt = userRow.get("created_at") != null ? String.valueOf(userRow.get("created_at")) : Instant.now().toString();

        return createUserAuthResponse(userId, username, nickname, email, role, createdAt);
    }

    @GetMapping("/me")
    public Map<String, Object> me(@AuthenticationPrincipal AuthPrincipal principal,
                                  HttpServletRequest request) {
        if (principal == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "未登录");
        }
        String clientIp = ClientIpUtils.getClientIp(request);
        Map<String, Object> quota = quotaService.getQuotaStatus(principal, clientIp);

        Map<String, Object> userMap = new LinkedHashMap<>();
        if (principal.isGuest()) {
            userMap.put("id", null);
            userMap.put("guestId", principal.guestId());
            userMap.put("username", "游客 (" + principal.guestId().substring(0, Math.min(10, principal.guestId().length())) + ")");
            userMap.put("nickname", null);
            userMap.put("email", null);
            userMap.put("role", "guest");
        } else {
            String resolvedNickname = resolveUserNickname(principal);
            userMap.put("id", principal.userId());
            userMap.put("username", principal.username());
            userMap.put("nickname", resolvedNickname);
            userMap.put("email", principal.email());
            userMap.put("role", principal.role());
        }

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("user", userMap);
        resp.put("quota", quota);
        return resp;
    }

    @PostMapping("/demo-switch")
    public Map<String, Object> switchDemoRole(@RequestBody Map<String, Object> body,
                                              HttpServletRequest request) {
        if (!properties.getSecurity().isEffectiveDemoSwitchAllowed()) {
            throw new ApiException(HttpStatus.FORBIDDEN, "DEMO_SWITCH_DISABLED", "公网统一认证或受限部署已禁止快捷角色切换，请通过 Login.Server 登录");
        }
        String targetRole = body != null && body.get("role") != null
                ? String.valueOf(body.get("role")).trim().toLowerCase()
                : "guest";

        if ("guest".equals(targetRole)) {
            return issueGuestToken(body, request);
        }

        if (!"user".equals(targetRole) && !"admin".equals(targetRole) && !"dev".equals(targetRole)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ROLE", "不支持的演示角色: " + targetRole);
        }

        List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                "SELECT id, username, nickname, email, role, created_at FROM users WHERE role = ? ORDER BY id ASC LIMIT 1",
                targetRole
        );

        long userId;
        String username;
        String nickname;
        String email;
        String createdAt;

        if (!rows.isEmpty()) {
            Map<String, Object> row = rows.get(0);
            userId = ((Number) row.get("id")).longValue();
            username = String.valueOf(row.get("username"));
            String rawNick = row.get("nickname") != null ? String.valueOf(row.get("nickname")).trim() : "";
            nickname = rawNick.isBlank() ? username : rawNick;
            email = row.get("email") != null ? String.valueOf(row.get("email")) : username + "@xcweb.ai";
            createdAt = row.get("created_at") != null ? String.valueOf(row.get("created_at")) : Instant.now().toString();
        } else {
            username = "demo_" + targetRole;
            nickname = username;
            email = targetRole + "@xcweb.ai";
            createdAt = Instant.now().toString();
            String passwordHash = passwordEncoder.encode(UUID.randomUUID().toString());
            KeyHolder keyHolder = new GeneratedKeyHolder();
            String finalUsername = username;
            String finalNickname = nickname;
            String finalEmail = email;
            String finalRole = targetRole;
            jdbcTemplate.update(conn -> {
                PreparedStatement ps = conn.prepareStatement(
                        "INSERT INTO users (username, nickname, email, password_hash, role) VALUES (?, ?, ?, ?, ?)",
                        Statement.RETURN_GENERATED_KEYS
                );
                ps.setString(1, finalUsername);
                ps.setString(2, finalNickname);
                ps.setString(3, finalEmail);
                ps.setString(4, passwordHash);
                ps.setString(5, finalRole);
                return ps;
            }, keyHolder);
            Number key = keyHolder.getKey();
            userId = key != null ? key.longValue() : 101L;
        }

        return createUserAuthResponse(userId, username, nickname, email, targetRole, createdAt);
    }

    /**
     * 将 S2S 统一认证中心返回的用户映射为本地 SQLite 联邦影子用户并签发 XCWeb JWT，
     * 确保 conversations / quota_logs 等外键与配额体系无缝衔接。
     */
    private Map<String, Object> buildFederatedAuthResponse(S2sIamAuthService.IamLoginResult iamRes) {
        S2sIamAuthService.IamUserInfo iamUser = iamRes.userInfo();
        String username = iamUser.username();
        String nickname = (iamUser.nickname() == null || iamUser.nickname().isBlank())
                ? username
                : iamUser.nickname().trim();
        String email = (iamUser.email() == null || iamUser.email().isBlank()) ? null : iamUser.email().trim();
        String role = iamUser.role();

        List<Map<String, Object>> byUsername = jdbcTemplate.queryForList(
                "SELECT id, username, nickname, email, role, created_at FROM users WHERE username = ?",
                username
        );

        long localUserId;
        String createdAt;
        String safeEmail = resolveSafeFederatedEmail(email, username);

        if (!byUsername.isEmpty()) {
            Map<String, Object> row = byUsername.get(0);
            localUserId = ((Number) row.get("id")).longValue();
            createdAt = row.get("created_at") != null ? String.valueOf(row.get("created_at")) : Instant.now().toString();
            String currentEmail = row.get("email") != null ? String.valueOf(row.get("email")) : null;
            String emailToSave = safeEmail != null ? safeEmail : currentEmail;
            jdbcTemplate.update(
                    "UPDATE users SET role = ?, email = ?, nickname = ? WHERE id = ?",
                    role, emailToSave, nickname, localUserId
            );
            safeEmail = emailToSave;
        } else {
            String nonLoginableHash = "{iam-disabled}" + passwordEncoder.encode(UUID.randomUUID().toString());
            createdAt = Instant.now().toString();
            KeyHolder keyHolder = new GeneratedKeyHolder();
            String finalEmail = safeEmail;
            jdbcTemplate.update(conn -> {
                PreparedStatement ps = conn.prepareStatement(
                        "INSERT INTO users (username, nickname, email, password_hash, role) VALUES (?, ?, ?, ?, ?)",
                        Statement.RETURN_GENERATED_KEYS
                );
                ps.setString(1, username);
                ps.setString(2, nickname);
                ps.setString(3, finalEmail);
                ps.setString(4, nonLoginableHash);
                ps.setString(5, role);
                return ps;
            }, keyHolder);
            Number key = keyHolder.getKey();
            localUserId = key != null ? key.longValue() : jdbcTemplate.queryForObject(
                    "SELECT id FROM users WHERE username = ?", Long.class, username
            );
        }

        Map<String, Object> resp = createUserAuthResponse(
                localUserId,
                username,
                nickname,
                safeEmail != null ? safeEmail : "",
                role,
                createdAt,
                iamUser.loginCount()
        );
        resp.put("authMode", "s2s_iam");
        if (iamRes.refreshToken() != null && !iamRes.refreshToken().isBlank()) {
            resp.put("iamRefreshToken", iamRes.refreshToken());
        }
        return resp;
    }

    /**
     * 解析当前登录用户的实时昵称（优先从数据库读取最新同步昵称，缺失时回退令牌内昵称/用户名）。
     */
    private String resolveUserNickname(AuthPrincipal principal) {
        if (principal.userId() != null) {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT nickname FROM users WHERE id = ?",
                    principal.userId()
            );
            if (!rows.isEmpty() && rows.get(0).get("nickname") != null) {
                String dbNick = String.valueOf(rows.get(0).get("nickname")).trim();
                if (!dbNick.isBlank()) {
                    return dbNick;
                }
            }
        }
        return principal.effectiveNickname();
    }

    /**
     * 检测邮箱是否已被本地其他账号占用，防止 SQLite UNIQUE 约束冲突。
     */
    private String resolveSafeFederatedEmail(String email, String username) {
        if (email == null || email.isBlank()) {
            return null;
        }
        Integer conflicts = jdbcTemplate.queryForObject(
                "SELECT COUNT(1) FROM users WHERE email = ? AND username != ?",
                Integer.class, email, username
        );
        return (conflicts != null && conflicts > 0) ? null : email;
    }

    private Map<String, Object> createUserAuthResponse(long userId,
                                                       String username,
                                                       String nickname,
                                                       String email,
                                                       String role,
                                                       String createdAt) {
        return createUserAuthResponse(userId, username, nickname, email, role, createdAt, null);
    }

    private Map<String, Object> createUserAuthResponse(long userId,
                                                       String username,
                                                       String nickname,
                                                       String email,
                                                       String role,
                                                       String createdAt,
                                                       Integer loginCount) {
        String safeNickname = (nickname == null || nickname.isBlank()) ? username : nickname.trim();
        TokenService.IssuedToken issued = tokenService.issueUserToken(userId, username, safeNickname, email, role);

        Map<String, Object> userMap = new LinkedHashMap<>();
        userMap.put("id", userId);
        userMap.put("username", username);
        userMap.put("nickname", safeNickname);
        userMap.put("email", email);
        userMap.put("role", role);
        userMap.put("createdAt", createdAt);
        if (loginCount != null) {
            userMap.put("loginCount", loginCount);
        }

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("token", issued.token());
        resp.put("user", userMap);
        return resp;
    }
}
