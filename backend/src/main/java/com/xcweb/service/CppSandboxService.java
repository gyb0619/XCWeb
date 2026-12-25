package com.xcweb.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

@Service
public class CppSandboxService {

    private static final Logger log = LoggerFactory.getLogger(CppSandboxService.class);
    private static final int MAX_CONCURRENT_RUNS = 2;
    private static final int MAX_CODE_BYTES = 64 * 1024;
    private static final int MAX_OUTPUT_BYTES = 64 * 1024;
    private static final long COMPILE_TIMEOUT_SEC = 8L;
    private static final long RUN_TIMEOUT_SEC = 3L;

    private final Semaphore concurrencyGuard = new Semaphore(MAX_CONCURRENT_RUNS);

    public Map<String, Object> getCapabilities() {
        boolean hasDocker = isCommandAvailable("docker", "info");
        String compiler = detectNativeCompiler();
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("dockerAvailable", hasDocker);
        resp.put("nativeCompiler", compiler != null ? compiler : "");
        resp.put("ready", hasDocker || compiler != null);
        resp.put("isolationMode", hasDocker ? "DOCKER_CONTAINER" : (compiler != null ? "ISOLATED_PROCESS" : "UNAVAILABLE"));
        return resp;
    }

    public Map<String, Object> compileAndRun(String code, String stdin) {
        if (code == null || code.isBlank()) {
            return errorResult("UNAVAILABLE", "源码不能为空");
        }
        if (code.getBytes(StandardCharsets.UTF_8).length > MAX_CODE_BYTES) {
            return errorResult("VALIDATION_ERROR", "C++ 源码大小超出 64KB 限制");
        }

        boolean acquired = false;
        try {
            acquired = concurrencyGuard.tryAcquire(3, TimeUnit.SECONDS);
            if (!acquired) {
                return errorResult("BUSY", "当前沙盒编译队列繁忙，请稍后再试（最多同时运行 2 个任务）");
            }

            boolean hasDocker = isCommandAvailable("docker", "info");
            if (hasDocker) {
                return executeInDockerContainer(code, stdin);
            }

            String compiler = detectNativeCompiler();
            if (compiler != null) {
                return executeInIsolatedProcess(compiler, code, stdin);
            }

            return errorResult(
                    "UNAVAILABLE",
                    "当前宿主机未检测到 Docker 或 g++ / clang++ 编译器。\n"
                            + "请在服务器安装 MinGW-w64 (g++) 或启动 Docker Desktop 后即可启用 C++ 隔离沙盒。"
            );
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            return errorResult("INTERRUPTED", "沙盒任务被中断");
        } finally {
            if (acquired) {
                concurrencyGuard.release();
            }
        }
    }

    private Map<String, Object> executeInDockerContainer(String code, String stdin) {
        long start = System.currentTimeMillis();
        Path workDir = null;
        try {
            workDir = Files.createTempDirectory("xcweb_cpp_docker_");
            Path srcFile = workDir.resolve("main.cpp");
            Files.writeString(srcFile, code, StandardCharsets.UTF_8);

            String mountArg = workDir.toAbsolutePath().toString() + ":/work:rw";
            List<String> cmd = List.of(
                    "docker", "run", "--rm",
                    "--network", "none",
                    "--memory", "128m",
                    "--memory-swap", "128m",
                    "--cpus", "0.5",
                    "--pids-limit", "32",
                    "--cap-drop", "ALL",
                    "--security-opt", "no-new-privileges",
                    "-i",
                    "-v", mountArg,
                    "-w", "/work",
                    "gcc:13",
                    "sh", "-c", "g++ -O0 -std=c++17 main.cpp -o main.out && timeout 3s ./main.out"
            );

            ProcessResult res = runProcessWithTimeout(cmd, workDir, stdin, COMPILE_TIMEOUT_SEC + RUN_TIMEOUT_SEC + 4, false);
            long elapsed = System.currentTimeMillis() - start;

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("success", res.exitCode() == 0 && !res.timedOut());
            out.put("isolationMode", "DOCKER_CONTAINER");
            out.put("isolationLabel", "Docker 容器隔离 (无网络·128MB·32PID·非特权)");
            out.put("stdout", res.stdout());
            out.put("stderr", res.timedOut() ? "执行超时（已强制销毁容器）" : res.stderr());
            out.put("exitCode", res.exitCode());
            out.put("durationMs", elapsed);
            return out;
        } catch (Exception e) {
            log.warn("Docker C++ sandbox error: {}", e.getMessage());
            return errorResult("DOCKER_ERROR", "Docker 沙盒执行异常: " + e.getMessage());
        } finally {
            deleteDirectoryQuietly(workDir);
        }
    }

    private Map<String, Object> executeInIsolatedProcess(String compiler, String code, String stdin) {
        long start = System.currentTimeMillis();
        Path workDir = null;
        try {
            workDir = Files.createTempDirectory("xcweb_cpp_iso_");
            Path srcFile = workDir.resolve("main.cpp");
            boolean isWindows = System.getProperty("os.name", "").toLowerCase().contains("win");
            Path binFile = workDir.resolve(isWindows ? "main.exe" : "main.out");
            Files.writeString(srcFile, code, StandardCharsets.UTF_8);

            // 1. 编译阶段（带独立临时目录、剥离敏感环境变量、8s 强杀保护）
            List<String> compileCmd = List.of(
                    compiler, "-O0", "-std=c++17",
                    srcFile.toAbsolutePath().toString(),
                    "-o", binFile.toAbsolutePath().toString()
            );
            ProcessResult compileRes = runProcessWithTimeout(compileCmd, workDir, null, COMPILE_TIMEOUT_SEC, true);
            if (compileRes.timedOut()) {
                return buildIsoResult(false, "", "编译超时（超过 " + COMPILE_TIMEOUT_SEC + " 秒，已强杀进程）", -1, start);
            }
            if (compileRes.exitCode() != 0) {
                return buildIsoResult(false, compileRes.stdout(), compileRes.stderr(), compileRes.exitCode(), start);
            }

            // 2. 运行阶段（剥离所有敏感环境变量如 API Key / JWT Secret，限制工作目录为临时目录，3s 超时强杀进程树）
            List<String> runCmd = List.of(binFile.toAbsolutePath().toString());
            ProcessResult runRes = runProcessWithTimeout(runCmd, workDir, stdin, RUN_TIMEOUT_SEC, true);
            String stderr = runRes.timedOut()
                    ? "运行超时（超过 " + RUN_TIMEOUT_SEC + " 秒，已强制终止子进程树）"
                    : runRes.stderr();
            return buildIsoResult(runRes.exitCode() == 0 && !runRes.timedOut(), runRes.stdout(), stderr, runRes.exitCode(), start);
        } catch (Exception e) {
            log.warn("Isolated C++ process sandbox error: {}", e.getMessage());
            return errorResult("PROCESS_ERROR", "隔离进程执行异常: " + e.getMessage());
        } finally {
            deleteDirectoryQuietly(workDir);
        }
    }

    private Map<String, Object> buildIsoResult(boolean success, String stdout, String stderr, int exitCode, long startMs) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("success", success);
        out.put("isolationMode", "ISOLATED_PROCESS");
        out.put("isolationLabel", "独立进程隔离 (独立沙盒目录·脱敏环境变量·并发限流·3s 进程树强杀)");
        out.put("stdout", stdout);
        out.put("stderr", stderr);
        out.put("exitCode", exitCode);
        out.put("durationMs", Math.max(1L, System.currentTimeMillis() - startMs));
        return out;
    }

    private Map<String, Object> errorResult(String mode, String message) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("success", false);
        out.put("isolationMode", mode);
        out.put("isolationLabel", "沙盒未就绪");
        out.put("stdout", "");
        out.put("stderr", message);
        out.put("exitCode", -1);
        out.put("durationMs", 0L);
        return out;
    }

    private String detectNativeCompiler() {
        String envOverride = System.getenv("XCWEB_CPP_COMPILER");
        if (envOverride != null && !envOverride.isBlank() && isCommandAvailable(envOverride.trim(), "--version")) {
            return envOverride.trim();
        }
        for (String candidate : List.of("g++", "clang++")) {
            if (isCommandAvailable(candidate, "--version")) {
                return candidate;
            }
        }
        return null;
    }

    private boolean isCommandAvailable(String cmd, String arg) {
        try {
            Process p = new ProcessBuilder(cmd, arg)
                    .redirectErrorStream(true)
                    .start();
            boolean finished = p.waitFor(2, TimeUnit.SECONDS);
            if (!finished) {
                p.destroyForcibly();
                return false;
            }
            return p.exitValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    private ProcessResult runProcessWithTimeout(List<String> cmd,
                                                Path workDir,
                                                String stdin,
                                                long timeoutSec,
                                                boolean stripEnv) throws IOException, InterruptedException {
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(workDir.toFile());
        if (stripEnv) {
            Map<String, String> env = pb.environment();
            String sysRoot = env.get("SystemRoot");
            String path = env.get("PATH");
            env.clear();
            if (sysRoot != null) env.put("SystemRoot", sysRoot);
            if (path != null) env.put("PATH", path);
            env.put("TMP", workDir.toAbsolutePath().toString());
            env.put("TEMP", workDir.toAbsolutePath().toString());
        }

        Process process = pb.start();
        if (stdin != null && !stdin.isEmpty()) {
            try (OutputStream os = process.getOutputStream()) {
                os.write(stdin.getBytes(StandardCharsets.UTF_8));
                os.flush();
            } catch (IOException ignored) {
            }
        } else {
            try {
                process.getOutputStream().close();
            } catch (IOException ignored) {
            }
        }

        ByteArrayOutputStream stdoutBuf = new ByteArrayOutputStream();
        ByteArrayOutputStream stderrBuf = new ByteArrayOutputStream();
        Thread outThread = Thread.ofVirtual().start(() -> readLimited(process.getInputStream(), stdoutBuf));
        Thread errThread = Thread.ofVirtual().start(() -> readLimited(process.getErrorStream(), stderrBuf));

        boolean finished = process.waitFor(timeoutSec, TimeUnit.SECONDS);
        boolean timedOut = !finished;
        if (timedOut) {
            process.descendants().forEach(ProcessHandle::destroyForcibly);
            process.destroyForcibly();
            process.waitFor(1, TimeUnit.SECONDS);
        }

        outThread.join(1000L);
        errThread.join(1000L);

        int exitCode = timedOut ? -1 : process.exitValue();
        return new ProcessResult(
                stdoutBuf.toString(StandardCharsets.UTF_8),
                stderrBuf.toString(StandardCharsets.UTF_8),
                exitCode,
                timedOut
        );
    }

    private void readLimited(InputStream is, ByteArrayOutputStream out) {
        byte[] buf = new byte[2048];
        int total = 0;
        try {
            int n;
            while ((n = is.read(buf)) != -1) {
                if (total < MAX_OUTPUT_BYTES) {
                    int toWrite = Math.min(n, MAX_OUTPUT_BYTES - total);
                    out.write(buf, 0, toWrite);
                    total += toWrite;
                }
            }
        } catch (IOException ignored) {
        }
    }

    private void deleteDirectoryQuietly(Path dir) {
        if (dir == null || !Files.exists(dir)) return;
        try (Stream<Path> walk = Files.walk(dir)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ignored) {
                }
            });
        } catch (IOException ignored) {
        }
    }

    private record ProcessResult(String stdout, String stderr, int exitCode, boolean timedOut) {
    }
}
