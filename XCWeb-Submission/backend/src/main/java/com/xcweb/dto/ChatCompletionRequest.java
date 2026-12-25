package com.xcweb.dto;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

public class ChatCompletionRequest {

    private String conversationId;
    private String model;
    private List<ChatMessageDto> messages;
    private Boolean enableThinking;
    private Boolean enableAgent;
    private Boolean enableCardMode;
    private String scope;
    private List<String> disabledSkills;
    private List<RagChunkDto> ragContext;
    private List<CustomToolDto> customTools;
    private Double temperature;
    private Integer maxTokens;

    public String getConversationId() {
        return conversationId;
    }

    public void setConversationId(String conversationId) {
        this.conversationId = conversationId;
    }

    public String getModel() {
        return model;
    }

    public void setModel(String model) {
        this.model = model;
    }

    public List<ChatMessageDto> getMessages() {
        return messages;
    }

    public void setMessages(List<ChatMessageDto> messages) {
        this.messages = messages;
    }

    public Boolean getEnableThinking() {
        return enableThinking;
    }

    public void setEnableThinking(Boolean enableThinking) {
        this.enableThinking = enableThinking;
    }

    public Boolean getEnableAgent() {
        return enableAgent;
    }

    public void setEnableAgent(Boolean enableAgent) {
        this.enableAgent = enableAgent;
    }

    public Boolean getEnableCardMode() {
        return enableCardMode;
    }

    public void setEnableCardMode(Boolean enableCardMode) {
        this.enableCardMode = enableCardMode;
    }

    public String getScope() {
        return scope;
    }

    public void setScope(String scope) {
        this.scope = scope;
    }

    public List<String> getDisabledSkills() {
        return disabledSkills;
    }

    public void setDisabledSkills(List<String> disabledSkills) {
        this.disabledSkills = disabledSkills;
    }

    public List<RagChunkDto> getRagContext() {
        return ragContext;
    }

    public void setRagContext(List<RagChunkDto> ragContext) {
        this.ragContext = ragContext;
    }

    public Double getTemperature() {
        return temperature;
    }

    public void setTemperature(Double temperature) {
        this.temperature = temperature;
    }

    public Integer getMaxTokens() {
        return maxTokens;
    }

    public void setMaxTokens(Integer maxTokens) {
        this.maxTokens = maxTokens;
    }

    public static class ChatMessageDto {
        private static final Set<String> ALLOWED_DETAIL_LEVELS = Set.of("auto", "low", "high", "original");
        private static final int MAX_IMAGE_URL_LENGTH = 8192;

        private String role;
        // 兼容纯文本 String 与 DeepSeek/OpenAI 图像理解多模态内容块数组
        private Object content;

        public ChatMessageDto() {
        }

        public ChatMessageDto(String role, Object content) {
            this.role = role;
            this.content = content;
        }

        public String getRole() {
            return role;
        }

        public void setRole(String role) {
            this.role = role;
        }

        public Object getContent() {
            return content;
        }

        public void setContent(Object content) {
            this.content = content;
        }

        public boolean hasMultimodalBlocks() {
            return content instanceof List<?>;
        }

        public boolean hasVisualBlocks() {
            for (Map<String, Object> block : extractSanitizedContentBlocks(true)) {
                String type = String.valueOf(block.getOrDefault("type", ""));
                if ("image_url".equals(type) || "file".equals(type)) {
                    return true;
                }
            }
            return false;
        }

        /**
         * 仅提取纯文本内容，避免把 base64 图片数据混入日志、标题或字符数估算。
         */
        public String extractTextContent() {
            if (content == null) {
                return "";
            }
            if (content instanceof String s) {
                return s;
            }
            if (content instanceof List<?> rawList) {
                StringBuilder sb = new StringBuilder();
                for (Object item : rawList) {
                    if (item instanceof Map<?, ?> map) {
                        Object typeObj = map.get("type");
                        Object textObj = map.get("text");
                        if ("text".equals(String.valueOf(typeObj)) && textObj != null) {
                            if (!sb.isEmpty()) {
                                sb.append('\n');
                            }
                            sb.append(textObj);
                        }
                    }
                }
                return sb.toString();
            }
            return String.valueOf(content);
        }

        /**
         * 按 DeepSeek 图像理解规范过滤并归一内容块（支持 text / image_url / file）。
         */
        public List<Map<String, Object>> extractSanitizedContentBlocks(boolean allowVisualBlocks) {
            List<Map<String, Object>> out = new ArrayList<>();
            if (content == null) {
                return out;
            }
            if (content instanceof String s) {
                if (!s.isEmpty()) {
                    Map<String, Object> textBlock = new LinkedHashMap<>();
                    textBlock.put("type", "text");
                    textBlock.put("text", s);
                    out.add(textBlock);
                }
                return out;
            }
            if (!(content instanceof List<?> rawList)) {
                return out;
            }

            for (Object item : rawList) {
                if (!(item instanceof Map<?, ?> map)) {
                    continue;
                }
                String type = map.get("type") != null ? String.valueOf(map.get("type")).trim().toLowerCase() : "";
                if ("text".equals(type)) {
                    Object textObj = map.get("text");
                    if (textObj != null) {
                        Map<String, Object> block = new LinkedHashMap<>();
                        block.put("type", "text");
                        block.put("text", String.valueOf(textObj));
                        out.add(block);
                    }
                } else if (allowVisualBlocks && "image_url".equals(type)) {
                    Object imageUrlRaw = map.get("image_url");
                    String url = null;
                    String detail = null;
                    if (imageUrlRaw instanceof Map<?, ?> urlMap) {
                        if (urlMap.get("url") != null) {
                            url = String.valueOf(urlMap.get("url")).trim();
                        }
                        if (urlMap.get("detail") != null) {
                            String candidate = String.valueOf(urlMap.get("detail")).trim().toLowerCase();
                            if (ALLOWED_DETAIL_LEVELS.contains(candidate)) {
                                detail = candidate;
                            }
                        }
                    } else if (imageUrlRaw instanceof String s) {
                        url = s.trim();
                    }
                    if (url != null && isAllowedImageUrl(url)) {
                        Map<String, Object> imgObj = new LinkedHashMap<>();
                        imgObj.put("url", url);
                        if (detail != null) {
                            imgObj.put("detail", detail);
                        }
                        Map<String, Object> block = new LinkedHashMap<>();
                        block.put("type", "image_url");
                        block.put("image_url", imgObj);
                        out.add(block);
                    }
                } else if (allowVisualBlocks && "file".equals(type)) {
                    Object fileIdObj = map.get("file_id");
                    Object fileDataObj = map.get("file_data");
                    boolean hasFileId = fileIdObj != null && !String.valueOf(fileIdObj).trim().isEmpty();
                    boolean hasFileData = fileDataObj != null && !String.valueOf(fileDataObj).trim().isEmpty();
                    // DeepSeek 规范要求 file_id 与 file_data 互斥
                    if (hasFileId && !hasFileData) {
                        Map<String, Object> block = new LinkedHashMap<>();
                        block.put("type", "file");
                        block.put("file_id", String.valueOf(fileIdObj).trim());
                        out.add(block);
                    } else if (hasFileData && !hasFileId) {
                        Map<String, Object> block = new LinkedHashMap<>();
                        block.put("type", "file");
                        block.put("file_data", String.valueOf(fileDataObj).trim());
                        if (map.get("filename") != null) {
                            block.put("filename", String.valueOf(map.get("filename")).trim());
                        }
                        out.add(block);
                    }
                }
            }
            return out;
        }

        private static boolean isAllowedImageUrl(String url) {
            if (url.isEmpty()) {
                return false;
            }
            String lower = url.toLowerCase();
            if (lower.startsWith("data:image/jpeg;base64,")
                    || lower.startsWith("data:image/jpg;base64,")
                    || lower.startsWith("data:image/png;base64,")
                    || lower.startsWith("data:image/gif;base64,")
                    || lower.startsWith("data:image/webp;base64,")) {
                return url.length() > 30;
            }
            if ((lower.startsWith("https://") || lower.startsWith("http://"))
                    && url.length() <= MAX_IMAGE_URL_LENGTH) {
                return true;
            }
            return false;
        }
    }

    public static class RagChunkDto {
        private Integer index;
        private String docName;
        private String chunkId;
        private String content;
        private Double score;

        public Integer getIndex() {
            return index;
        }

        public void setIndex(Integer index) {
            this.index = index;
        }

        public String getDocName() {
            return docName;
        }

        public void setDocName(String docName) {
            this.docName = docName;
        }

        public String getChunkId() {
            return chunkId;
        }

        public void setChunkId(String chunkId) {
            this.chunkId = chunkId;
        }

        public String getContent() {
            return content;
        }

        public void setContent(String content) {
            this.content = content;
        }

        public Double getScore() {
            return score;
        }

        public void setScore(Double score) {
            this.score = score;
        }
    }

    public List<CustomToolDto> getCustomTools() {
        return customTools;
    }

    public void setCustomTools(List<CustomToolDto> customTools) {
        this.customTools = customTools;
    }

    public static class CustomToolDto {
        private String name;
        private String title;
        private String description;
        private String paramsHint;

        public String getName() {
            return name;
        }

        public void setName(String name) {
            this.name = name;
        }

        public String getTitle() {
            return title;
        }

        public void setTitle(String title) {
            this.title = title;
        }

        public String getDescription() {
            return description;
        }

        public void setDescription(String description) {
            this.description = description;
        }

        public String getParamsHint() {
            return paramsHint;
        }

        public void setParamsHint(String paramsHint) {
            this.paramsHint = paramsHint;
        }
    }
}
