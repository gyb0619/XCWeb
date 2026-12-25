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

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/suggestions")
public class SuggestionController {

    private final JdbcTemplate jdbcTemplate;

    public SuggestionController(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    @GetMapping
    public Map<String, Object> listSuggestions() {
        List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                "SELECT id, content, created_by AS createdBy, created_at AS createdAt FROM daily_suggestions ORDER BY created_at ASC, id ASC"
        );
        return Map.of("suggestions", rows);
    }

    @PostMapping
    public Map<String, Object> addSuggestion(@AuthenticationPrincipal AuthPrincipal principal,
                                             @RequestBody Map<String, Object> body) {
        if (principal == null || principal.isGuest()) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再添加轮播文案");
        }
        String raw = body != null && body.get("content") != null ? String.valueOf(body.get("content")).trim() : "";
        if (raw.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_SUGGESTION", "轮播文案内容不能为空");
        }
        String clipped = raw.length() > 120 ? raw.substring(0, 120) : raw;
        String createdBy = principal.quotaIdentifier();
        jdbcTemplate.update(
                "INSERT OR IGNORE INTO daily_suggestions (content, created_by, created_at) VALUES (?, ?, ?)",
                clipped, createdBy, System.currentTimeMillis()
        );
        return listSuggestions();
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> deleteSuggestion(@AuthenticationPrincipal AuthPrincipal principal,
                                                @PathVariable("id") long id) {
        if (principal == null || principal.isGuest()) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "请登录正式账号后再删除轮播文案");
        }
        List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                "SELECT created_by FROM daily_suggestions WHERE id = ?",
                id
        );
        boolean privileged = "admin".equalsIgnoreCase(principal.role()) || "dev".equalsIgnoreCase(principal.role());
        if (!rows.isEmpty() && !privileged) {
            String owner = rows.get(0).get("created_by") != null ? String.valueOf(rows.get(0).get("created_by")) : "";
            if (!principal.quotaIdentifier().equals(owner)) {
                throw new ApiException(HttpStatus.FORBIDDEN, "SUGGESTION_OWNERSHIP_ERROR", "无权删除其他用户创建的轮播文案");
            }
        }
        jdbcTemplate.update("DELETE FROM daily_suggestions WHERE id = ?", id);
        return listSuggestions();
    }
}
