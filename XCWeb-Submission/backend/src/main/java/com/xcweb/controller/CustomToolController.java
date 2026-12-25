package com.xcweb.controller;

import com.xcweb.exception.ApiException;
import com.xcweb.security.AuthPrincipal;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/tools")
public class CustomToolController {

    private final JdbcTemplate jdbcTemplate;

    public CustomToolController(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    @GetMapping
    public Map<String, Object> listTools(@AuthenticationPrincipal AuthPrincipal principal) {
        boolean isAdmin = principal != null && "admin".equalsIgnoreCase(principal.role());
        boolean isDev = principal != null && "dev".equalsIgnoreCase(principal.role());
        boolean isFormalUser = principal != null && !principal.isGuest() && principal.userId() != null;

        List<Map<String, Object>> rows;
        if (isAdmin) {
            rows = jdbcTemplate.queryForList("""
                SELECT id, name, title, description,
                       params_hint AS paramsHint,
                       handler_code AS handlerCode,
                       CASE WHEN enabled != 0 THEN 1 ELSE 0 END AS enabledInt,
                       owner_user_id AS ownerUserId,
                       CASE WHEN owner_user_id IS NULL OR is_public != 0 THEN 1 ELSE 0 END AS isPublicInt,
                       created_by AS createdBy,
                       created_at AS createdAt
                FROM custom_tools
                ORDER BY created_at ASC
                """);
        } else if (isFormalUser) {
            rows = jdbcTemplate.queryForList("""
                SELECT id, name, title, description,
                       params_hint AS paramsHint,
                       handler_code AS handlerCode,
                       CASE WHEN enabled != 0 THEN 1 ELSE 0 END AS enabledInt,
                       owner_user_id AS ownerUserId,
                       CASE WHEN owner_user_id IS NULL OR is_public != 0 THEN 1 ELSE 0 END AS isPublicInt,
                       created_by AS createdBy,
                       created_at AS createdAt
                FROM custom_tools
                WHERE owner_user_id IS NULL OR is_public != 0 OR owner_user_id = ?
                ORDER BY created_at ASC
                """, principal.userId());
        } else {
            rows = jdbcTemplate.queryForList("""
                SELECT id, name, title, description,
                       params_hint AS paramsHint,
                       handler_code AS handlerCode,
                       CASE WHEN enabled != 0 THEN 1 ELSE 0 END AS enabledInt,
                       owner_user_id AS ownerUserId,
                       CASE WHEN owner_user_id IS NULL OR is_public != 0 THEN 1 ELSE 0 END AS isPublicInt,
                       created_by AS createdBy,
                       created_at AS createdAt
                FROM custom_tools
                WHERE owner_user_id IS NULL OR is_public != 0
                ORDER BY created_at ASC
                """);
        }

        List<Map<String, Object>> normalized = rows.stream().map(r -> {
            Map<String, Object> m = new LinkedHashMap<>(r);
            Object e = m.remove("enabledInt");
            Object p = m.remove("isPublicInt");
            Object ownerObj = m.get("ownerUserId");
            Long ownerId = ownerObj instanceof Number n ? n.longValue() : null;
            boolean isOwner = isFormalUser && ownerId != null && ownerId.equals(principal.userId());
            boolean legacyOwner = isFormalUser && ownerId == null
                    && principal.quotaIdentifier().equals(String.valueOf(m.get("createdBy")));
            m.put("enabled", e instanceof Number n && n.intValue() != 0);
            m.put("isPublic", p instanceof Number n && n.intValue() != 0);
            m.put("isOwner", isOwner || legacyOwner);
            m.put("canManage", isAdmin || isDev || isOwner || legacyOwner);
            return m;
        }).toList();
        return Map.of("tools", normalized);
    }

    @PostMapping
    public Map<String, Object> saveTool(@AuthenticationPrincipal AuthPrincipal principal,
                                        @RequestBody Map<String, Object> body) {
        if (principal == null || principal.isGuest() || principal.userId() == null) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再创建或修改自定义工具");
        }
        String rawName = body != null && body.get("name") != null ? String.valueOf(body.get("name")).trim() : "";
        String title = body != null && body.get("title") != null ? String.valueOf(body.get("title")).trim() : rawName;
        String description = body != null && body.get("description") != null ? String.valueOf(body.get("description")).trim() : "";
        String paramsHint = body != null && body.get("paramsHint") != null ? String.valueOf(body.get("paramsHint")).trim() : "";
        String handlerCode = body != null && body.get("handlerCode") != null ? String.valueOf(body.get("handlerCode")) : "";
        boolean enabled = body == null || !Boolean.FALSE.equals(body.get("enabled"));
        // 默认设为个人私有，仅显式勾选共享时对其他用户可见
        boolean isPublic = body != null && Boolean.TRUE.equals(body.get("isPublic"));

        if (!rawName.matches("^[a-zA-Z_][a-zA-Z0-9_]{1,40}$")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TOOL_NAME", "工具标识须为 2-41 位字母、数字或下划线（如 bmi_calc）");
        }
        if ("ask_user".equalsIgnoreCase(rawName) || "html_card".equalsIgnoreCase(rawName) || "html_page".equalsIgnoreCase(rawName)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "RESERVED_TOOL_NAME", "该名称为系统内置工具保留名");
        }
        if (description.isBlank() || handlerCode.isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TOOL_BODY", "工具描述与执行代码不能为空");
        }

        String actorId = principal.quotaIdentifier();
        boolean privileged = isPrivilegedRole(principal.role());
        List<Map<String, Object>> existingRows = jdbcTemplate.queryForList(
                "SELECT id, owner_user_id, created_by FROM custom_tools WHERE name = ?",
                rawName
        );
        if (!existingRows.isEmpty() && !privileged) {
            Map<String, Object> existing = existingRows.get(0);
            Object ownerObj = existing.get("owner_user_id");
            Long ownerId = ownerObj instanceof Number n ? n.longValue() : null;
            String createdBy = existing.get("created_by") != null ? String.valueOf(existing.get("created_by")) : "";
            boolean ownsById = ownerId != null && ownerId.equals(principal.userId());
            boolean ownsLegacy = ownerId == null && actorId.equals(createdBy);
            if (!ownsById && !ownsLegacy) {
                throw new ApiException(HttpStatus.FORBIDDEN, "TOOL_OWNERSHIP_ERROR", "该工具标识已被其他用户使用，无权覆盖");
            }
        }

        String id = body != null && body.get("id") != null && !String.valueOf(body.get("id")).isBlank()
                ? String.valueOf(body.get("id")).trim()
                : "tool_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        long now = System.currentTimeMillis();

        jdbcTemplate.update("""
            INSERT INTO custom_tools (id, name, title, description, params_hint, handler_code, enabled, owner_user_id, is_public, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(name) DO UPDATE SET
                title = excluded.title,
                description = excluded.description,
                params_hint = excluded.params_hint,
                handler_code = excluded.handler_code,
                enabled = excluded.enabled,
                is_public = excluded.is_public,
                owner_user_id = COALESCE(custom_tools.owner_user_id, excluded.owner_user_id)
            """, id, rawName, title, description, paramsHint, handlerCode, enabled ? 1 : 0,
                principal.userId(), isPublic ? 1 : 0, actorId, now);

        return listTools(principal);
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> deleteTool(@AuthenticationPrincipal AuthPrincipal principal,
                                          @PathVariable("id") String id) {
        if (principal == null || principal.isGuest() || principal.userId() == null) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再删除自定义工具");
        }
        List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                "SELECT owner_user_id, created_by FROM custom_tools WHERE id = ?",
                id
        );
        if (!rows.isEmpty() && !isPrivilegedRole(principal.role())) {
            Map<String, Object> row = rows.get(0);
            Object ownerObj = row.get("owner_user_id");
            Long ownerId = ownerObj instanceof Number n ? n.longValue() : null;
            String owner = row.get("created_by") != null ? String.valueOf(row.get("created_by")) : "";
            boolean ownsById = ownerId != null && ownerId.equals(principal.userId());
            boolean ownsLegacy = ownerId == null && principal.quotaIdentifier().equals(owner);
            if (!ownsById && !ownsLegacy) {
                throw new ApiException(HttpStatus.FORBIDDEN, "TOOL_OWNERSHIP_ERROR", "无权删除其他用户创建的自定义工具");
            }
        }
        jdbcTemplate.update("DELETE FROM custom_tools WHERE id = ?", id);
        return listTools(principal);
    }

    private boolean isPrivilegedRole(String role) {
        return "admin".equalsIgnoreCase(role) || "dev".equalsIgnoreCase(role);
    }
}
