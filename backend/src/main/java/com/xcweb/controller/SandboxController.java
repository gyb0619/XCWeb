package com.xcweb.controller;

import com.xcweb.service.CppSandboxService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/sandbox/cpp")
public class SandboxController {

    private final CppSandboxService cppSandboxService;

    public SandboxController(CppSandboxService cppSandboxService) {
        this.cppSandboxService = cppSandboxService;
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        return cppSandboxService.getCapabilities();
    }

    @PostMapping("/run")
    public Map<String, Object> run(@RequestBody Map<String, Object> body) {
        String code = body != null && body.get("code") != null ? String.valueOf(body.get("code")) : "";
        String stdin = body != null && body.get("stdin") != null ? String.valueOf(body.get("stdin")) : "";
        return cppSandboxService.compileAndRun(code, stdin);
    }
}
