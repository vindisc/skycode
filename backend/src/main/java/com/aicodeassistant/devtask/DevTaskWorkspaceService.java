package com.aicodeassistant.devtask;

import com.aicodeassistant.exception.WorkspaceException;
import com.aicodeassistant.model.Project;
import com.aicodeassistant.service.ProjectRepository;
import com.aicodeassistant.service.ProjectWorkspaceService;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

/**
 * 工作区关联与多仓地图。
 * <p>
 * 工作区根是目录（可含多个 Git 仓库），首期不做多仓 Git 抽象：
 * 根目录即执行 cwd，各仓 Git 操作通过 Bash 到子目录执行；
 * 需求分析阶段生成「工作区地图」作为版本化产物，模型推断内容一律标注为建议。
 */
@Service
public class DevTaskWorkspaceService {

    private static final Logger log = LoggerFactory.getLogger(DevTaskWorkspaceService.class);

    private final ProjectWorkspaceService workspaces;
    private final ProjectRepository projects;
    private final ObjectMapper objectMapper;

    /** 标志一个目录是代码仓库/工程根的线索文件。 */
    private static final List<String> PROJECT_MARKERS = List.of(
            "pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts",
            "package.json", "pyproject.toml", "go.mod", "Cargo.toml",
            "build-profile.json5", "oh-package.json5");
    private static final List<String> INSTRUCTION_FILES = List.of(
            "skycode.md", "skycode.local.md", "AGENTS.md", "CLAUDE.md");

    public DevTaskWorkspaceService(ProjectWorkspaceService workspaces,
                                   ProjectRepository projects, ObjectMapper objectMapper) {
        this.workspaces = workspaces;
        this.projects = projects;
        this.objectMapper = objectMapper;
    }

    /** 关联结果：规范化路径快照 + Project 引用 + 是否已登记 + 给用户的提示语。 */
    public record Association(String workspaceRoot, String projectId,
                              boolean projectRegistered, String note) {
    }

    /**
     * 关联/重新关联工作区：
     * 1) projectId 给定时按已登记项目解析（校验当前绑定）；
     * 2) 路径给定时做规范化 + 存在性 + 允许根校验；
     * 3) 默认根未登记时尝试自动登记为 Project（策略拒绝仍允许关联，但警告逐次授权）。
     */
    public Association associate(DevTask task, String workspacePath, String projectId) {
        Path canonical;
        String resolvedProjectId = null;
        if (projectId != null && !projectId.isBlank()) {
            try {
                canonical = workspaces.resolveWorkspace(projectId);
            } catch (WorkspaceException e) {
                throw DevTaskException.badRequest("DEVTASK_PROJECT_UNAVAILABLE",
                        "项目不可用或已撤销：" + e.getMessage());
            }
            resolvedProjectId = projectId;
        } else if (workspacePath != null && !workspacePath.isBlank()) {
            try {
                canonical = workspaces.canonicalizeForCreate(workspacePath);
            } catch (WorkspaceException e) {
                throw DevTaskException.badRequest("DEVTASK_WORKSPACE_INVALID",
                        "工作区目录不可用：" + e.getMessage());
            }
        } else {
            throw DevTaskException.badRequest("DEVTASK_WORKSPACE_REQUIRED",
                    "必须提供工作区目录或项目 ID");
        }

        // 按规范路径查已有 Project（幂等查重）
        Project existing = projects.findByWorkspaceRoot(canonical.toString()).orElse(null);
        if (existing != null) {
            return new Association(canonical.toString(), existing.id(), true,
                    "已登记为受信任项目：项目内文件写入将按已登记项目自动放行");
        }

        // 默认根未登记 → 尝试自动登记
        Path defaultRoot = workspaces.resolveWorkspace(null);
        if (isSameDirectory(canonical, defaultRoot)) {
            try {
                Project created = workspaces.create(canonical.getFileName().toString(),
                        canonical.toString(), null);
                log.info("DevTask auto-registered default workspace as project: {}", canonical);
                return new Association(canonical.toString(), created.id(), true,
                        "已自动登记为受信任项目：项目内文件写入将按 DEFAULT 之外的已登记项目策略自动放行");
            } catch (WorkspaceException rejected) {
                log.warn("DevTask default-root project registration rejected: {}", rejected.getMessage());
                return new Association(canonical.toString(), resolvedProjectId, false,
                        "策略拒绝登记为项目：任务可以继续，但每次文件写入都可能请求授权");
            }
        }
        return new Association(canonical.toString(), resolvedProjectId, false,
                "未登记为项目：文件写入将逐次请求授权");
    }

    /**
     * 启动前校验已关联的工作区仍然可用（存在 + 允许根内）。
     * create 请求体里的 workspaceRoot 入库时不做白名单校验，执行前必须在此统一把关，
     * 防止隐藏会话以任意目录为 cwd 启动。
     */
    public void requireUsable(String workspaceRoot) {
        if (workspaceRoot == null || workspaceRoot.isBlank()) {
            throw DevTaskException.badRequest("DEVTASK_WORKSPACE_REQUIRED", "任务未关联工作区");
        }
        try {
            workspaces.canonicalizeForCreate(workspaceRoot);
        } catch (WorkspaceException e) {
            throw DevTaskException.badRequest("DEVTASK_WORKSPACE_INVALID",
                    "工作区目录不可用：" + e.getMessage());
        }
    }

    private static boolean isSameDirectory(Path a, Path b) {
        try {
            return a.toRealPath().equals(b.toRealPath());
        } catch (IOException e) {
            return a.normalize().equals(b.normalize());
        }
    }

    // ───── 工作区地图 ─────

    /**
     * 扫描工作区根，生成多仓地图 JSON（schemaVersion 1）。
     * 所有「建议」字段是静态线索推断，模型/用户使用前必须用实际文件核实。
     */
    public String buildWorkspaceMap(Path root) {
        ObjectNode map = objectMapper.createObjectNode();
        map.put("schemaVersion", 1);
        map.put("generatedAt", Instant.now().toString());
        map.put("root", root.toString());
        ArrayNode repos = map.putArray("repos");
        ArrayNode instructions = map.putArray("instructionFiles");
        ArrayNode notes = map.putArray("notes");

        List<Path> scanRoots = new ArrayList<>();
        scanRoots.add(root);
        try (Stream<Path> children = Files.list(root)) {
            children.filter(Files::isDirectory).filter(this::isProjectDir).sorted()
                    .forEach(scanRoots::add);
        } catch (IOException scanFailed) {
            notes.add("根目录扫描失败：" + scanFailed.getMessage());
        }

        for (Path dir : scanRoots) {
            ObjectNode repo = repos.addObject();
            repo.put("path", root.relativize(dir).toString().isEmpty() ? "." : root.relativize(dir).toString());
            boolean isGitRepo = Files.exists(dir.resolve(".git"));
            repo.put("git", isGitRepo);
            if (isGitRepo) {
                repo.put("head", gitOutput(dir, 10, "rev-parse", "--short", "HEAD"));
                String dirty = gitOutput(dir, 10, "status", "--porcelain");
                repo.put("dirtyFiles", dirty.isBlank() ? 0 : dirty.lines().count());
            }
            String marker = PROJECT_MARKERS.stream().filter(m -> Files.exists(dir.resolve(m)))
                    .findFirst().orElse(null);
            repo.put("buildMarker", marker);
            repo.put("suggestedTestCommand", suggestTestCommand(marker));
            for (String instruction : INSTRUCTION_FILES) {
                if (Files.exists(dir.resolve(instruction))) {
                    ObjectNode file = instructions.addObject();
                    file.put("path", root.relativize(dir).resolve(instruction).toString());
                    file.put("engineApplies", instruction.equals("skycode.md")
                            && root.relativize(dir).toString().isEmpty());
                }
            }
        }
        notes.add("指令文件仅根目录 skycode.md 会被引擎自动应用；子仓/AGENTS.md 需在提示中显式引用。");
        notes.add("根目录不是 Git 仓库时，/git、/diff、/review、/commit 等命令不可用；各仓 Git 操作请在对应子目录用 Bash 执行。");
        try {
            return objectMapper.writerWithDefaultPrettyPrinter().writeValueAsString(map);
        } catch (IOException never) {
            return "{}";
        }
    }

    /** 当前地图版本号 = 已有地图产物数 + 1；由调用方持久化为版本化 Artifact。 */
    public int nextMapVersion(DevTaskArtifactRepository artifacts, String taskId) {
        return artifacts.findLatestByType(taskId, DevTaskArtifact.TYPE_WORKSPACE_MAP)
                .map(DevTaskArtifact::version).orElse(0) + 1;
    }

    private boolean isProjectDir(Path dir) {
        if (Files.exists(dir.resolve(".git"))) return true;
        return PROJECT_MARKERS.stream().anyMatch(m -> Files.exists(dir.resolve(m)));
    }

    private static String suggestTestCommand(String marker) {
        if (marker == null) return null;
        Map<String, String> byMarker = Map.ofEntries(
                Map.entry("pom.xml", "mvn test（建议）"),
                Map.entry("build.gradle", "gradle test（建议）"),
                Map.entry("build.gradle.kts", "gradle test（建议）"),
                Map.entry("settings.gradle", "gradle test（建议）"),
                Map.entry("settings.gradle.kts", "gradle test（建议）"),
                Map.entry("package.json", "npm test（建议，以 package.json scripts 为准）"),
                Map.entry("pyproject.toml", "pytest（建议）"),
                Map.entry("go.mod", "go test ./...（建议）"),
                Map.entry("Cargo.toml", "cargo test（建议）"),
                Map.entry("build-profile.json5", "hvigor test（建议，以工程配置为准）"),
                Map.entry("oh-package.json5", "hvigor test（建议，以工程配置为准）"));
        return byMarker.get(marker);
    }

    /** 有界 Git 探测：超时/失败一律返回空串，不让地图生成阻塞任务流程。 */
    private static String gitOutput(Path dir, int timeoutSeconds, String... args) {
        try {
            ProcessBuilder pb = new ProcessBuilder();
            List<String> command = new ArrayList<>();
            command.add("git");
            for (String arg : args) command.add(arg);
            pb.directory(dir.toFile()).command(command).redirectErrorStream(true);
            Process process = pb.start();
            String output;
            try (var in = process.getInputStream()) {
                output = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            }
            if (!process.waitFor(timeoutSeconds, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                return "";
            }
            return output.strip();
        } catch (Exception e) {
            log.debug("git probe failed in {}: {}", dir, e.getMessage());
            return "";
        }
    }
}
