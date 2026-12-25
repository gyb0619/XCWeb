package com.xcweb.service;

import com.xcweb.dto.ChatCompletionRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * 平台内置 Skill 注册表服务：从 classpath 下 skills 目录加载 SKILL.md 与 references 参考文档，
 * 支持 chat 与 ui_studio 双作用域隔离、版本治理、权限锁定及 L1/L2/L3 三级渐进式披露。
 */
@Service
public class SkillRegistryService {

    private static final Logger log = LoggerFactory.getLogger(SkillRegistryService.class);
    private static final String SKILL_RESOURCE_PATTERN = "classpath*:skills/*/SKILL.md";
    private static final String REF_RESOURCE_PATTERN = "classpath*:skills/*/references/*.md";
    private static final List<String> SKILL_DISPLAY_ORDER = List.of(
            "markdown_format",
            "code_block_protocol",
            "html_card",
            "html_page",
            "ask_user",
            "ui_studio_patch"
    );

    private final List<SkillDefinition> skills;
    private final Map<String, SkillDefinition> skillById;

    public SkillRegistryService() {
        List<SkillDefinition> loaded = loadSkillsFromClasspath();
        this.skills = Collections.unmodifiableList(loaded);
        Map<String, SkillDefinition> map = new LinkedHashMap<>();
        for (SkillDefinition s : loaded) {
            map.put(s.id(), s);
        }
        this.skillById = Collections.unmodifiableMap(map);
        log.info("Loaded {} built-in XCWeb skills: {}",
                skills.size(),
                skills.stream().map(s -> s.id() + "@" + s.version() + "[" + s.scope() + "]").toList());
    }

    /**
     * 返回全部轻量级 Skill 目录元数据（Level 1）。
     */
    public List<Map<String, Object>> getSkillCatalog() {
        return getSkillCatalog(null);
    }

    /**
     * 按作用域过滤返回轻量级 Skill 目录元数据（scope 为空或 all 时返回全部）。
     */
    public List<Map<String, Object>> getSkillCatalog(String scope) {
        String filterScope = scope != null ? scope.trim().toLowerCase(Locale.ROOT) : "";
        List<Map<String, Object>> catalog = new ArrayList<>();
        for (SkillDefinition skill : skills) {
            if (!filterScope.isEmpty() && !"all".equals(filterScope)
                    && !skill.scope().equalsIgnoreCase(filterScope)) {
                continue;
            }
            catalog.add(toCatalogMap(skill));
        }
        return catalog;
    }

    /**
     * 查询单个 Skill 的完整详情（含 Level 2 正文与 Level 3 参考资源）。
     */
    public Optional<Map<String, Object>> getSkillDetail(String skillId) {
        if (skillId == null || skillId.isBlank()) {
            return Optional.empty();
        }
        SkillDefinition skill = skillById.get(skillId.trim());
        if (skill == null) {
            return Optional.empty();
        }
        Map<String, Object> detail = toCatalogMap(skill);
        detail.put("body", skill.body());
        detail.put("references", skill.references());
        return Optional.of(detail);
    }

    public List<SkillDefinition> getAllSkills() {
        return skills;
    }

    /**
     * 兼容 chat 默认作用域的技能提示词装配入口。
     */
    public String buildSkillInstructions(String lastUserMessage,
                                         boolean enableCardMode,
                                         List<ChatCompletionRequest.CustomToolDto> customTools) {
        return buildSkillInstructions("chat", lastUserMessage, enableCardMode, List.of(), customTools);
    }

    /**
     * 按作用域、开关、用户禁用列表与意图触发词执行 L1/L2/L3 三级渐进式提示词装配。
     */
    public String buildSkillInstructions(String scope,
                                         String lastUserMessage,
                                         boolean enableCardMode,
                                         List<String> disabledSkills,
                                         List<ChatCompletionRequest.CustomToolDto> customTools) {
        String targetScope = normalizeScope(scope);
        String normalizedUserMsg = lastUserMessage != null ? lastUserMessage.toLowerCase(Locale.ROOT) : "";
        Set<String> disabledSet = toLowerSet(disabledSkills);
        StringBuilder out = new StringBuilder();

        List<SkillDefinition> scopedSkills = skills.stream()
                .filter(s -> s.scope().equalsIgnoreCase(targetScope))
                .filter(s -> s.locked() || s.alwaysOn() || !disabledSet.contains(s.id().toLowerCase(Locale.ROOT)))
                .filter(s -> !s.requiresCardMode() || enableCardMode || normalizedUserMsg.contains("@" + s.id().toLowerCase(Locale.ROOT)))
                .toList();

        // Level 1：轻量级作用域目录索引（仅保留名称、版本与一句话描述）
        if (!scopedSkills.isEmpty()) {
            out.append("【可用内置 Skills（scope=").append(targetScope).append("）】\n");
            for (SkillDefinition skill : scopedSkills) {
                out.append("- `@").append(skill.id()).append("` ").append(skill.title())
                        .append("（v").append(skill.version()).append("）：")
                        .append(skill.description()).append("\n");
            }
        }

        // Level 2：仅将命中的 Skill 核心 SOP 正文按需注入上下文
        List<SkillDefinition> activatedSkills = resolveActivatedSkills(targetScope, normalizedUserMsg, enableCardMode, disabledSkills);
        for (SkillDefinition skill : activatedSkills) {
            out.append("\n【Skill: ").append(skill.title()).append(" (`@").append(skill.id()).append("`)】\n")
                    .append(skill.body().trim()).append("\n");

            // Level 3：仅在命中 deepTriggers 或显式 @skill 时按需读取 references/*.md 深度模板
            if (!skill.references().isEmpty() && shouldLoadReferences(skill, normalizedUserMsg, targetScope)) {
                for (Map.Entry<String, String> refEntry : skill.references().entrySet()) {
                    out.append("\n【Skill Reference: ").append(skill.id()).append("/").append(refEntry.getKey()).append("】\n")
                            .append(refEntry.getValue().trim()).append("\n");
                }
            }
        }

        // Tool 执行层与 Skill 规范层解耦：仅在主对话作用域挂载用户自定义执行工具
        if ("chat".equals(targetScope) && customTools != null && !customTools.isEmpty()) {
            out.append("\n【可用自定义工具（Tool 层）】\n当任务匹配用途或用户输入 `@工具名` 时，输出 ```` ```tool:<工具名> ```` JSON 参数块调用：\n");
            for (ChatCompletionRequest.CustomToolDto tool : customTools) {
                if (tool == null || tool.getName() == null || tool.getName().isBlank()) {
                    continue;
                }
                out.append("- `").append(tool.getName()).append("` (")
                        .append(tool.getTitle() != null ? tool.getTitle() : tool.getName()).append(")：")
                        .append(tool.getDescription() != null ? tool.getDescription() : "");
                if (tool.getParamsHint() != null && !tool.getParamsHint().isBlank()) {
                    out.append(" | 参数：").append(tool.getParamsHint());
                }
                out.append("\n");
            }
        }

        return out.toString().trim();
    }

    /**
     * 兼容 chat 默认作用域的激活 Skill 解析入口。
     */
    public List<SkillDefinition> resolveActivatedSkills(String normalizedUserMsg, boolean enableCardMode) {
        return resolveActivatedSkills("chat", normalizedUserMsg, enableCardMode, List.of());
    }

    /**
     * 解析指定作用域本次请求命中的 Level 2 Skill 列表（忽略对 locked/alwaysOn 技能的禁用请求）。
     */
    public List<SkillDefinition> resolveActivatedSkills(String scope,
                                                        String normalizedUserMsg,
                                                        boolean enableCardMode,
                                                        List<String> disabledSkills) {
        String targetScope = normalizeScope(scope);
        String msg = normalizedUserMsg != null ? normalizedUserMsg.toLowerCase(Locale.ROOT) : "";
        Set<String> disabledSet = toLowerSet(disabledSkills);
        List<SkillDefinition> active = new ArrayList<>();

        for (SkillDefinition skill : skills) {
            if (!skill.scope().equalsIgnoreCase(targetScope)) {
                continue;
            }
            if (!skill.locked() && !skill.alwaysOn() && disabledSet.contains(skill.id().toLowerCase(Locale.ROOT))) {
                continue;
            }
            boolean explicitMention = msg.contains("@" + skill.id().toLowerCase(Locale.ROOT));
            if (skill.alwaysOn()) {
                active.add(skill);
                continue;
            }
            if (skill.requiresCardMode() && !enableCardMode && !explicitMention) {
                continue;
            }
            if (explicitMention || matchesAnyTrigger(msg, skill.triggers())) {
                active.add(skill);
            }
        }
        return active;
    }

    /**
     * 判断指定 Skill 是否应当加载 Level 3 参考文档（references/*.md）。
     */
    public boolean shouldLoadReferences(SkillDefinition skill, String normalizedUserMsg, String scope) {
        if (skill == null || skill.references().isEmpty()) {
            return false;
        }
        // UI Studio Subagent 每次均需准确原子操作 Schema，直接载入
        if ("ui_studio".equalsIgnoreCase(scope)) {
            return true;
        }
        String msg = normalizedUserMsg != null ? normalizedUserMsg.toLowerCase(Locale.ROOT) : "";
        if (msg.contains("@" + skill.id().toLowerCase(Locale.ROOT))) {
            return true;
        }
        return matchesAnyTrigger(msg, skill.deepTriggers());
    }

    private Map<String, Object> toCatalogMap(SkillDefinition skill) {
        Map<String, Object> item = new LinkedHashMap<>();
        item.put("id", skill.id());
        item.put("title", skill.title());
        item.put("description", skill.description());
        item.put("scope", skill.scope());
        item.put("version", skill.version());
        item.put("locked", skill.locked());
        item.put("alwaysOn", skill.alwaysOn());
        item.put("requiresCardMode", skill.requiresCardMode());
        item.put("triggers", skill.triggers());
        item.put("deepTriggers", skill.deepTriggers());
        item.put("referenceNames", new ArrayList<>(skill.references().keySet()));
        return item;
    }

    private String normalizeScope(String scope) {
        if (scope == null || scope.isBlank()) {
            return "chat";
        }
        String lower = scope.trim().toLowerCase(Locale.ROOT);
        return "ui_studio".equals(lower) ? "ui_studio" : "chat";
    }

    private Set<String> toLowerSet(List<String> values) {
        if (values == null || values.isEmpty()) {
            return Set.of();
        }
        Set<String> set = new HashSet<>();
        for (String v : values) {
            if (v != null && !v.isBlank()) {
                set.add(v.trim().toLowerCase(Locale.ROOT));
            }
        }
        return set;
    }

    private boolean matchesAnyTrigger(String normalizedMsg, List<String> triggers) {
        if (normalizedMsg.isEmpty() || triggers == null || triggers.isEmpty()) {
            return false;
        }
        for (String trigger : triggers) {
            if (trigger != null && !trigger.isBlank()
                    && normalizedMsg.contains(trigger.trim().toLowerCase(Locale.ROOT))) {
                return true;
            }
        }
        return false;
    }

    private List<SkillDefinition> loadSkillsFromClasspath() {
        PathMatchingResourcePatternResolver resolver = new PathMatchingResourcePatternResolver();
        Map<String, Map<String, String>> referencesByDir = loadReferencesBySkillDir(resolver);
        List<SkillDefinition> loaded = new ArrayList<>();
        try {
            Resource[] resources = resolver.getResources(SKILL_RESOURCE_PATTERN);
            for (Resource resource : resources) {
                if (!resource.isReadable()) {
                    continue;
                }
                try (InputStream is = resource.getInputStream()) {
                    String content = new String(is.readAllBytes(), StandardCharsets.UTF_8);
                    String dirName = extractSkillDirName(resource);
                    Map<String, String> refs = dirName != null
                            ? referencesByDir.getOrDefault(dirName, Map.of())
                            : Map.of();
                    SkillDefinition parsed = parseSkillMarkdown(content, resource.getDescription(), refs);
                    if (parsed != null) {
                        loaded.add(parsed);
                    }
                } catch (Exception ex) {
                    log.warn("Failed to parse skill resource {}: {}", resource.getDescription(), ex.getMessage());
                }
            }
        } catch (IOException ex) {
            log.warn("Failed to scan skill resources '{}': {}", SKILL_RESOURCE_PATTERN, ex.getMessage());
        }

        loaded.sort(Comparator.comparingInt(s -> {
            int idx = SKILL_DISPLAY_ORDER.indexOf(s.id());
            return idx >= 0 ? idx : Integer.MAX_VALUE;
        }));
        return loaded;
    }

    private Map<String, Map<String, String>> loadReferencesBySkillDir(PathMatchingResourcePatternResolver resolver) {
        Map<String, Map<String, String>> result = new LinkedHashMap<>();
        try {
            Resource[] refResources = resolver.getResources(REF_RESOURCE_PATTERN);
            for (Resource resource : refResources) {
                if (!resource.isReadable()) {
                    continue;
                }
                try (InputStream is = resource.getInputStream()) {
                    String urlPath = resource.getURL().toString().replace('\\', '/');
                    int skillsIdx = urlPath.indexOf("/skills/");
                    int refIdx = urlPath.indexOf("/references/");
                    if (skillsIdx < 0 || refIdx <= skillsIdx) {
                        continue;
                    }
                    String dirName = urlPath.substring(skillsIdx + 8, refIdx);
                    String fileName = urlPath.substring(refIdx + 12);
                    String content = new String(is.readAllBytes(), StandardCharsets.UTF_8).trim();
                    if (!dirName.isEmpty() && !fileName.isEmpty() && !content.isEmpty()) {
                        result.computeIfAbsent(dirName, k -> new LinkedHashMap<>()).put(fileName, content);
                    }
                } catch (Exception ex) {
                    log.warn("Failed to load skill reference {}: {}", resource.getDescription(), ex.getMessage());
                }
            }
        } catch (IOException ex) {
            log.warn("Failed to scan skill references '{}': {}", REF_RESOURCE_PATTERN, ex.getMessage());
        }
        return result;
    }

    private String extractSkillDirName(Resource resource) {
        try {
            String urlPath = resource.getURL().toString().replace('\\', '/');
            int skillsIdx = urlPath.indexOf("/skills/");
            int fileIdx = urlPath.lastIndexOf("/SKILL.md");
            if (skillsIdx >= 0 && fileIdx > skillsIdx + 8) {
                return urlPath.substring(skillsIdx + 8, fileIdx);
            }
        } catch (Exception ignored) {
            // 忽略路径解析异常并返回 null
        }
        return null;
    }

    SkillDefinition parseSkillMarkdown(String rawContent, String sourceName, Map<String, String> references) {
        if (rawContent == null || rawContent.isBlank()) {
            return null;
        }
        String normalized = rawContent.replace("\r\n", "\n");
        if (!normalized.startsWith("---\n")) {
            log.warn("Skill {} missing YAML frontmatter delimiter", sourceName);
            return null;
        }
        int endIdx = normalized.indexOf("\n---\n", 4);
        if (endIdx < 0) {
            log.warn("Skill {} missing closing YAML frontmatter delimiter", sourceName);
            return null;
        }

        String header = normalized.substring(4, endIdx);
        String body = normalized.substring(endIdx + 5).trim();
        Map<String, String> meta = new LinkedHashMap<>();
        for (String line : header.split("\n")) {
            int colonIdx = line.indexOf(':');
            if (colonIdx <= 0) {
                continue;
            }
            String key = line.substring(0, colonIdx).trim();
            String value = line.substring(colonIdx + 1).trim();
            meta.put(key, value);
        }

        String id = meta.getOrDefault("id", "").trim();
        if (id.isEmpty()) {
            log.warn("Skill {} missing required field 'id'", sourceName);
            return null;
        }
        String title = meta.getOrDefault("title", id).trim();
        String description = meta.getOrDefault("description", "").trim();
        String scope = normalizeScope(meta.getOrDefault("scope", "chat"));
        String version = meta.getOrDefault("version", "1.0.0").trim();
        boolean locked = "true".equalsIgnoreCase(meta.getOrDefault("locked", "false"));
        boolean alwaysOn = "true".equalsIgnoreCase(meta.getOrDefault("alwaysOn", "false"));
        boolean requiresCardMode = "true".equalsIgnoreCase(meta.getOrDefault("requiresCardMode", "false"));
        List<String> triggers = parseCsv(meta.getOrDefault("triggers", ""));
        List<String> deepTriggers = parseCsv(meta.getOrDefault("deepTriggers", ""));
        Map<String, String> safeRefs = references != null
                ? Collections.unmodifiableMap(new LinkedHashMap<>(references))
                : Map.of();

        return new SkillDefinition(
                id,
                title,
                description,
                scope,
                version,
                locked,
                alwaysOn,
                requiresCardMode,
                triggers,
                deepTriggers,
                body,
                safeRefs
        );
    }

    private List<String> parseCsv(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        return Arrays.stream(raw.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
    }

    public record SkillDefinition(
            String id,
            String title,
            String description,
            String scope,
            String version,
            boolean locked,
            boolean alwaysOn,
            boolean requiresCardMode,
            List<String> triggers,
            List<String> deepTriggers,
            String body,
            Map<String, String> references
    ) {
    }
}
