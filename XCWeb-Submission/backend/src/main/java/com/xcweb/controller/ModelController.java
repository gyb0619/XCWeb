package com.xcweb.controller;

import com.xcweb.security.AuthPrincipal;
import com.xcweb.service.ChatStreamService;
import com.xcweb.service.ModelService;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/models")
public class ModelController {

    private final ModelService modelService;
    private final ChatStreamService chatStreamService;

    public ModelController(ModelService modelService, ChatStreamService chatStreamService) {
        this.modelService = modelService;
        this.chatStreamService = chatStreamService;
    }

    @GetMapping
    public Map<String, Object> listAvailableModels(@AuthenticationPrincipal AuthPrincipal principal) {
        return modelService.getPublicModelsResponse(principal);
    }

    @GetMapping("/proxy-usage")
    public Map<String, Object> getProxyUsage(@AuthenticationPrincipal AuthPrincipal principal) {
        return chatStreamService.fetchProxyUsage(principal);
    }

    @GetMapping("/manage")
    public Map<String, Object> listAllManageableModels(@AuthenticationPrincipal AuthPrincipal principal) {
        return modelService.getManageableModelsResponse(principal);
    }

    @PostMapping
    public Map<String, Object> addModel(@AuthenticationPrincipal AuthPrincipal principal,
                                        @RequestBody Map<String, Object> body) {
        return modelService.addModel(body, principal);
    }

    @PostMapping("/test")
    public Map<String, Object> testModelConnectivity(@AuthenticationPrincipal AuthPrincipal principal,
                                                     @RequestBody(required = false) Map<String, Object> body) {
        return modelService.testModelConnectivity(body, principal);
    }

    @PutMapping
    public Map<String, Object> updateModel(@AuthenticationPrincipal AuthPrincipal principal,
                                           @RequestBody Map<String, Object> body) {
        return modelService.updateModelConfig(null, body, principal);
    }

    @PutMapping("/{*modelId}")
    public Map<String, Object> updateModelById(@AuthenticationPrincipal AuthPrincipal principal,
                                               @PathVariable("modelId") String modelId,
                                               @RequestBody(required = false) Map<String, Object> body) {
        return modelService.updateModelConfig(modelId, body, principal);
    }

    @DeleteMapping
    public Map<String, Object> deleteModelByQueryOrBody(@AuthenticationPrincipal AuthPrincipal principal,
                                                        @RequestParam(value = "id", required = false) String idParam,
                                                        @RequestBody(required = false) Map<String, Object> body) {
        String targetId = idParam;
        if ((targetId == null || targetId.isBlank()) && body != null) {
            Object fromBody = body.getOrDefault("id", body.get("modelId"));
            if (fromBody != null) {
                targetId = String.valueOf(fromBody);
            }
        }
        return modelService.deleteModel(targetId, principal);
    }

    @DeleteMapping("/{*modelId}")
    public Map<String, Object> deleteModelByPath(@AuthenticationPrincipal AuthPrincipal principal,
                                                 @PathVariable("modelId") String modelId) {
        return modelService.deleteModel(modelId, principal);
    }

    @PostMapping("/restore-presets")
    public Map<String, Object> restorePresetModels() {
        return modelService.restorePresetModels();
    }

    @GetMapping("/env-keys")
    public Map<String, Object> listCachedEncryptedEnvKeys(@AuthenticationPrincipal AuthPrincipal principal) {
        return modelService.getCachedEncryptedEnvKeysResponse(principal);
    }

    @PostMapping("/import-env")
    public Map<String, Object> importEnvironmentVariables(@AuthenticationPrincipal AuthPrincipal principal,
                                                          @RequestBody(required = false) Map<String, Object> body,
                                                          @RequestParam(value = "consent", required = false) Boolean paramConsent) {
        boolean consent = false;
        if (paramConsent != null && paramConsent) {
            consent = true;
        } else if (body != null && Boolean.TRUE.equals(body.get("consent"))) {
            consent = true;
        }
        return modelService.importSystemEnvironmentVariables(consent, principal);
    }
}
