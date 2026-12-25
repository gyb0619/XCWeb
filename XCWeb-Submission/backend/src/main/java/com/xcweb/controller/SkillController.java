package com.xcweb.controller;

import com.xcweb.service.SkillRegistryService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 平台内置 Skills 只读目录与详情接口，供设置页与开发者面板按需查看 L1/L2/L3 规范。
 */
@RestController
@RequestMapping("/api/skills")
public class SkillController {

    private final SkillRegistryService skillRegistryService;

    public SkillController(SkillRegistryService skillRegistryService) {
        this.skillRegistryService = skillRegistryService;
    }

    @GetMapping
    public Map<String, Object> listSkills(@RequestParam(name = "scope", required = false) String scope) {
        return Map.of("skills", skillRegistryService.getSkillCatalog(scope));
    }

    @GetMapping("/{id}")
    public ResponseEntity<?> getSkillDetail(@PathVariable("id") String id) {
        return skillRegistryService.getSkillDetail(id)
                .<ResponseEntity<?>>map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.notFound().build());
    }
}
