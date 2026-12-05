package com.aicodeassistant.devtask;

import com.aicodeassistant.authorization.FrozenToolInputFactory;
import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.engine.QueryConfig;
import com.aicodeassistant.engine.QueryEngine;
import com.aicodeassistant.engine.QueryLoopState;
import com.aicodeassistant.engine.QueryMessageHandler;
import com.aicodeassistant.llm.LlmProviderRegistry;
import com.aicodeassistant.llm.ModelRegistry;
import com.aicodeassistant.llm.ThinkingConfig;
import com.aicodeassistant.model.ContentBlock;
import com.aicodeassistant.model.Message;
import com.aicodeassistant.model.PermissionMode;
import com.aicodeassistant.model.Usage;
import com.aicodeassistant.prompt.EffectiveSystemPromptBuilder;
import com.aicodeassistant.prompt.SystemPromptConfig;
import com.aicodeassistant.run.RunEvent;
import com.aicodeassistant.run.RunEventRepository;
import com.aicodeassistant.run.RunTerminationCoordinator;
import com.aicodeassistant.session.SessionManager;
import com.aicodeassistant.tool.Tool;
import com.aicodeassistant.tool.ToolInput;
import com.aicodeassistant.tool.ToolRegistry;
import com.aicodeassistant.tool.ToolUseContext;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * 开发任务执行适配器：隐藏执行会话 → Run → QueryEngine。
 * <p>
 * - 使用 {@code registerDevTaskSession}（session_kind=devtask，纯 DB 写），不改进程级当前会话；
 * - 每次阶段执行/重试使用全新 session ID（并发阶段互不冲突，SessionExecutionGate 不串扰）；
 * - Run 由 QueryEngine.execute 以本会话为根创建（parentRunId=null），
 *   授权主体解析到 devtask 会话的 working_dir，权限模式读会话行（任务设置）；
 * - 阶段结束即关闭执行会话；不挂 messages 持久化 sink——任务历史由任务域表承载。
 */
@Service
public class DevTaskExecutionService {

    private static final Logger log = LoggerFactory.getLogger(DevTaskExecutionService.class);
    private static final Set<String> TEST_REVIEW_TOOLS = Set.of("Read", "Grep", "Glob", "AskUserQuestion");
    /** Agent 最终回复的结论行（DevTaskStagePrompts 输出契约）。 */
    private static final Pattern RESULT_LINE =
            Pattern.compile("^DEVTASK_RESULT:\\s*(\\{.*\\})\\s*$", Pattern.MULTILINE);

    private final SessionManager sessions;
    private final QueryEngine queryEngine;
    private final EffectiveSystemPromptBuilder promptBuilder;
    private final ToolRegistry toolRegistry;
    private final LlmProviderRegistry providerRegistry;
    private final ModelRegistry modelRegistry;
    private final DevTaskRunLinkRepository runLinks;
    private final DevTaskWorkspaceService workspaceService;
    private final DevTaskArtifactRepository artifacts;
    private final DevTaskStageRepository stages;
    private final DevTaskEventRepository events;
    private final RunTerminationCoordinator runTermination;
    private final RunEventRepository runEvents;
    private final FrozenToolInputFactory frozenInputs;
    private final ObjectMapper objectMapper;
    private final SqliteConfig sqliteConfig;
    private final java.nio.file.Path dbPath;
    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

    public DevTaskExecutionService(SessionManager sessions, QueryEngine queryEngine,
                                   EffectiveSystemPromptBuilder promptBuilder, ToolRegistry toolRegistry,
                                   LlmProviderRegistry providerRegistry, ModelRegistry modelRegistry,
                                   DevTaskRunLinkRepository runLinks, DevTaskWorkspaceService workspaceService,
                                   DevTaskArtifactRepository artifacts, DevTaskEventRepository events,
                                   RunTerminationCoordinator runTermination, ObjectMapper objectMapper,
                                   SqliteConfig sqliteConfig,
                                   DevTaskStageRepository stages, RunEventRepository runEvents,
                                   FrozenToolInputFactory frozenInputs,
                                   com.aicodeassistant.config.database.DatabaseResolver resolver) {
        this.dbPath = resolver.getProjectDbPath(java.nio.file.Path.of(System.getProperty("user.dir")));
        this.sessions = sessions;
        this.queryEngine = queryEngine;
        this.promptBuilder = promptBuilder;
        this.toolRegistry = toolRegistry;
        this.providerRegistry = providerRegistry;
        this.modelRegistry = modelRegistry;
        this.runLinks = runLinks;
        this.workspaceService = workspaceService;
        this.artifacts = artifacts;
        this.stages = stages;
        this.events = events;
        this.runTermination = runTermination;
        this.runEvents = runEvents;
        this.frozenInputs = frozenInputs;
        this.objectMapper = objectMapper;
        this.sqliteConfig = sqliteConfig;
    }

    /** 一次阶段执行的启动句柄：future 在 Run 结束时完成。 */
    public record StageExecution(DevTaskRunLink link, CompletableFuture<StageRunOutcome> future) {
    }

    /**
     * 启动阶段执行（异步）。同步部分只做：注册隐藏会话、创建 Run 链接、构建输入；
     * QueryEngine.execute 在虚拟线程上运行，完成后由 DevTaskService 的回调推进状态。
     */
    public StageExecution launch(DevTask task, DevTaskStage stage) {
        String sessionId = "devtask-" + task.id() + "-" + stage.stageKey().dbValue()
                + "-" + stage.attemptCount();
        String metadataJson = toJson(Map.of(
                "type", "devtask",
                "task_id", task.id(),
                "stage_key", stage.stageKey().dbValue(),
                "attempt", stage.attemptCount()));

        sessions.registerDevTaskSession(sessionId, task.workspaceRoot(),
                PermissionMode.valueOf(task.permissionMode().name()), metadataJson);

        // Run ID 在 QueryEngine.execute 内部生成；先以 sessionId 占位保证重启对账可按会话找回
        DevTaskRunLink link = runLinks.insert(task.id(), stage.id(), stage.attemptCount(),
                sessionId, sessionId);

        CompletableFuture<StageRunOutcome> future = CompletableFuture.supplyAsync(
                () -> execute(task, stage, link, sessionId), executor);
        return new StageExecution(link, future);
    }

    /** 用户取消任务：终止对应 Run（持久状态由 RunControlService 维护）。 */
    public void cancelRun(DevTaskRunLink link) {
        try {
            runTermination.cancelByUser(link.runId(), "devtask_cancelled");
        } catch (Exception e) {
            log.warn("DevTask run cancel failed: link={} run={}", link.id(), link.runId(), e);
        }
    }

    // ───── 执行主体（工作线程） ─────

    private StageRunOutcome execute(DevTask task, DevTaskStage stage, DevTaskRunLink link,
                                    String sessionId) {
        Instant startedAt = Instant.now();
        ProgressRecorder recorder = new ProgressRecorder();
        List<DevTaskTestTrace.PlannedCase> cases = List.of();
        DevTaskHandler handler = null;
        QueryLoopState state = null;
        try (var lease = sessions.acquireBackgroundLease(sessionId)) {
            Path workspace = Path.of(task.workspaceRoot());
            List<Tool> tools = toolRegistry.getEnabledTools();
            if (task.testOnly()) {
                boolean executionStage = stage.stageKey() == DevTaskStage.StageKey.TEST_EXECUTION;
                tools = tools.stream().filter(tool -> TEST_REVIEW_TOOLS.contains(tool.getName())
                        || (executionStage && "Bash".equals(tool.getName()))).toList();
            }

            SystemPromptConfig promptConfig = SystemPromptConfig.defaults()
                    .withSessionId(sessionId);
            String model = providerRegistry.resolveModelAlias(providerRegistry.getDefaultModel());
            String systemPrompt = promptBuilder.buildEffectiveSystemPrompt(
                    promptConfig, tools, model, workspace, null);

            QueryConfig config = QueryConfig.withDefaults(
                    model, systemPrompt, tools,
                    tools.stream().map(Tool::toToolDefinition).toList(),
                    QueryConfig.getRecommendedMaxTokens(modelRegistry, model),
                    modelRegistry.getContextWindowForModel(model),
                    new ThinkingConfig.Adaptive(),
                    QueryConfig.DEFAULT_MAX_TURNS,
                    "devtask-" + stage.stageKey().dbValue());

            // 工作区地图：需求分析首跑或重试时重新生成（方案 §9/§10：每轮重读地图与仓库状态）
            String workspaceMap = latestWorkspaceMap(task);
            if (workspaceMap == null || stage.attemptCount() > 1) {
                try {
                    workspaceMap = workspaceService.buildWorkspaceMap(workspace);
                    artifacts.insert(task.id(), stage.id(), DevTaskArtifact.TYPE_WORKSPACE_MAP,
                            "工作区地图（第 " + stage.attemptCount() + " 次执行时生成）",
                            workspaceMap, "json", null);
                } catch (Exception mapFailed) {
                    log.warn("Workspace map generation failed (continue without): {}", mapFailed.getMessage());
                }
            }

            cases = approvedTestCases(task, stage);
            String upstream = upstreamArtifacts(task, stage);
            if (!cases.isEmpty()) {
                upstream += "\n\n【已确认的可执行用例】\n" + objectMapper.writeValueAsString(cases);
            }
            String userMessage = DevTaskStagePrompts.buildRunInput(
                    task, stage.stageKey(), stage.attemptCount(), stage.repairRound(),
                    workspaceMap, upstream, userMessages(task),
                    latestProgressSummary(task, stage));

            ToolUseContext context = ToolUseContext.of(task.workspaceRoot(), sessionId);
            state = new QueryLoopState(new ArrayList<>(), context);
            Message.UserMessage requestMessage = new Message.UserMessage(
                    java.util.UUID.randomUUID().toString(), Instant.now(),
                    List.of(new ContentBlock.TextBlock(userMessage)), null, null);
            state.addMessage(requestMessage);

            handler = new DevTaskHandler(recorder, cases, frozenInputs);

            QueryEngine.QueryResult result = queryEngine.execute(config, state, handler);
            // 真实 Run ID 由 execute 写入 ToolUseContext；回填链接供取消与对账精确匹配
            String actualRunId = state.getToolUseContext().currentRunId();
            if (actualRunId != null && !actualRunId.isBlank()) {
                sqliteConfig.executeWrite(dbPath, () -> {
                    runLinks.updateRunId(link.id(), actualRunId);
                    return null;
                });
            }
            sqliteConfig.executeWrite(dbPath, () -> {
                runLinks.markFinished(link.id(),
                        result.isSuccess() ? DevTaskRunLink.Status.COMPLETED
                                : DevTaskRunLink.Status.FAILED);
                return null;
            });

            String resultText = extractFinalText(result);
            String structured = extractStructuredResult(resultText);
            recorder.finish(result.turnCount());
            boolean success = result.isSuccess();
            DevTaskTestTrace trace = testTrace(stage, cases, handler, actualRunId);
            return new StageRunOutcome(stage.id(), stage.attemptCount(), success,
                    success ? StageRunOutcome.ExitKind.MODEL_FINISHED : classifyFailure(result),
                    result.stopReason(), success ? null : result.error(),
                    resultText, structured, recorder.summary(), result.totalUsage().inputTokens()
                    + result.totalUsage().outputTokens(), 0.0, result.turnCount(), trace);
        } catch (Throwable failure) {
            log.error("DevTask stage execution failed: task={} stage={}", task.id(), stage.id(), failure);
            sqliteConfig.executeWrite(dbPath, () -> {
                runLinks.markFinished(link.id(), DevTaskRunLink.Status.FAILED);
                return null;
            });
            recorder.finish(-1);
            String runId = state == null ? null : state.getToolUseContext().currentRunId();
            return new StageRunOutcome(stage.id(), stage.attemptCount(), false,
                    StageRunOutcome.ExitKind.ERROR, null,
                    failure.getMessage() == null ? failure.getClass().getSimpleName() : failure.getMessage(),
                    null, null, recorder.summary(), 0, 0.0, 0, testTrace(stage, cases, handler, runId));
        } finally {
            // 阶段 Run 结束即结束执行会话；阶段批准不占用运行中的 Interaction
            sessions.closeSubAgentSession(sessionId);
            log.info("DevTask stage run finished: task={} stage={} attempt={} elapsedMs={}",
                    task.id(), stage.id(), stage.attemptCount(),
                    java.time.Duration.between(startedAt, Instant.now()).toMillis());
        }
    }

    private StageRunOutcome.ExitKind classifyFailure(QueryEngine.QueryResult result) {
        String stop = result.stopReason() == null ? "" : result.stopReason();
        if (stop.contains("cancel")) return StageRunOutcome.ExitKind.CANCELLED;
        if (stop.contains("max_turns")) return StageRunOutcome.ExitKind.INTERRUPTED;
        return StageRunOutcome.ExitKind.ERROR;
    }

    // ───── 输入组装 ─────

    private List<DevTaskTestTrace.PlannedCase> approvedTestCases(DevTask task, DevTaskStage executionStage)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        if (executionStage.stageKey() != DevTaskStage.StageKey.TEST_EXECUTION) return List.of();
        var planStage = stages.findByTaskAndKey(task.id(), DevTaskStage.StageKey.TEST_PLAN).orElse(null);
        if (planStage == null || planStage.status() != DevTaskStage.Status.PASSED) return List.of();
        var artifact = artifacts.findLatestByType(task.id(), DevTaskArtifact.TYPE_TEST_PLAN + "_structured")
                .orElse(null);
        if (artifact == null || !planStage.id().equals(artifact.stageId())) return List.of();
        JsonNode plan = objectMapper.readTree(artifact.content());
        if (plan == null || plan.path("attempt").asInt(-1) != planStage.attemptCount()) return List.of();
        return DevTaskTestTrace.parseCases(plan);
    }

    private DevTaskTestTrace testTrace(DevTaskStage stage, List<DevTaskTestTrace.PlannedCase> cases,
                                      DevTaskHandler handler, String runId) {
        if (cases.isEmpty()) return null;
        List<RunEvent> evidence = List.of();
        if (runId != null && !runId.isBlank()) {
            try {
                evidence = Stream.of("tool_started", "tool_finished", "tool_rejected")
                        .flatMap(type -> runEvents.getEventsByType(runId, type).stream()).toList();
            } catch (RuntimeException error) {
                log.warn("Unable to read recorded test evidence: stage={}", stage.id(), error);
            }
        }
        return DevTaskTestTrace.from(stage.attemptCount(), cases, handler == null ? Map.of() : handler.invocations,
                evidence, objectMapper);
    }

    private String latestWorkspaceMap(DevTask task) {
        return artifacts.findLatestByType(task.id(), DevTaskArtifact.TYPE_WORKSPACE_MAP)
                .map(DevTaskArtifact::content).orElse(null);
    }

    /** 上游已确认阶段产物的摘要版本（最多 6 份，排除 _structured 变体控制输入体量）。 */
    private String upstreamArtifacts(DevTask task, DevTaskStage stage) {
        List<String> parts = new ArrayList<>();
        List<DevTaskArtifact> all = artifacts.findByTask(task.id());
        all.stream()
                .filter(a -> a.stageId() != null && !a.stageId().equals(stage.id()))
                .filter(a -> !a.artifactType().endsWith("_structured"))
                .filter(a -> a.artifactType().startsWith("requirement_")
                        || a.artifactType().startsWith("design")
                        || a.artifactType().startsWith("change_")
                        || a.artifactType().startsWith("test_plan"))
                .limit(6)
                .forEach(a -> parts.add("### " + a.title() + "\n" + truncate(a.content(), 4000)));
        if (stage.stageKey() == DevTaskStage.StageKey.ACCEPTANCE) {
            String history = DevTaskTestTrace.acceptanceHistory(all, objectMapper);
            if (!history.isBlank()) parts.add(history);
        }
        return String.join("\n\n", parts);
    }

    /** 用户在时间线上的补充发言（无活动 Run 时提交的输入）。 */
    private String userMessages(DevTask task) {
        List<String> lines = new ArrayList<>();
        events.listByType(task.id(), "user_message", 20).stream()
                .map(DevTaskEvent::payloadJson)
                .forEach(json -> {
                    try {
                        JsonNode node = objectMapper.readTree(json == null ? "{}" : json);
                        String content = node.path("content").asText("");
                        if (!content.isBlank()) lines.add("- " + content);
                    } catch (Exception ignored) {
                        // 时间线 payload 损坏不阻塞执行
                    }
                });
        return String.join("\n", lines);
    }

    private String latestProgressSummary(DevTask task, DevTaskStage stage) {
        return artifacts.findByTask(task.id()).stream()
                .filter(a -> stage.id().equals(a.stageId()))
                .filter(a -> DevTaskArtifact.TYPE_PROGRESS_SUMMARY.equals(a.artifactType()))
                .findFirst()
                .map(DevTaskArtifact::content)
                .orElse(null);
    }

    // ───── 结果提取 ─────

    /** 取最后一条助手消息的文本块拼接。 */
    private String extractFinalText(QueryEngine.QueryResult result) {
        List<Message> messages = result.messages();
        for (int i = messages.size() - 1; i >= 0; i--) {
            Message message = messages.get(i);
            if (message instanceof Message.AssistantMessage assistant) {
                StringBuilder text = new StringBuilder();
                for (ContentBlock block : assistant.content()) {
                    if (block instanceof ContentBlock.TextBlock textBlock) {
                        text.append(textBlock.text()).append('\n');
                    }
                }
                if (!text.isEmpty()) return text.toString().strip();
            }
        }
        return "";
    }

    /** 解析 DEVTASK_RESULT 结论行（取最后一次出现；缺失返回 null）。 */
    static String extractStructuredResult(String resultText) {
        if (resultText == null || resultText.isBlank()) return null;
        Matcher matcher = RESULT_LINE.matcher(resultText);
        String last = null;
        while (matcher.find()) last = matcher.group(1);
        if (last == null) return null;
        try {
            JsonNode node = new ObjectMapper().readTree(last);
            return node.toString();
        } catch (Exception malformed) {
            return null;
        }
    }

    private static String truncate(String text, int max) {
        if (text == null) return null;
        return text.length() <= max ? text : text.substring(0, max) + "\n…（截断）";
    }

    private String toJson(Map<String, Object> payload) {
        try {
            return objectMapper.writeValueAsString(payload);
        } catch (Exception e) {
            return "{}";
        }
    }

    // ───── 进度记录器 ─────

    /** 把 Run 事件流投影为可持久化的进度摘要（重试输入与受阻说明）。 */
    static final class ProgressRecorder {
        private final List<String> steps = new java.util.concurrent.CopyOnWriteArrayList<>();
        private final Map<String, Integer> toolCounts = new LinkedHashMap<>();
        private volatile int turns = 0;

        void toolStart(String toolName) {
            toolCounts.merge(toolName, 1, Integer::sum);
            steps.add("- 调用工具 " + toolName);
        }

        void toolResult(String brief) {
            if (brief != null && !brief.isBlank()) steps.add("  → " + brief);
        }

        void turnEnd(int turnNumber, String stopReason) {
            turns = turnNumber;
            steps.add("- 第 " + turnNumber + " 轮结束（stopReason=" + stopReason + "）");
        }

        void error(String message) {
            steps.add("- 错误：" + message);
        }

        void finish(int finalTurns) {
            if (finalTurns > 0) turns = finalTurns;
        }

        String summary() {
            StringBuilder sb = new StringBuilder();
            sb.append("共 ").append(toolCounts.values().stream().mapToInt(Integer::intValue).sum())
                    .append(" 次工具调用，").append(turns).append(" 轮。\n");
            toolCounts.forEach((tool, count) -> sb.append(tool).append("×").append(count).append(" "));
            sb.append('\n');
            int max = 60;
            steps.stream().limit(max).forEach(step -> sb.append(step).append('\n'));
            if (steps.size() > max) sb.append("…（其余 ").append(steps.size() - max).append(" 条略）");
            return sb.toString();
        }
    }

    /** 把 QueryEngine 事件投影为进度摘要；不承担消息持久化。 */
    private static final class DevTaskHandler implements QueryMessageHandler {
        private final ProgressRecorder recorder;
        private final Set<String> plannedCommands;
        private final FrozenToolInputFactory frozenInputs;
        private final Map<String, DevTaskTestTrace.Invocation> invocations = new LinkedHashMap<>();

        DevTaskHandler(ProgressRecorder recorder, List<DevTaskTestTrace.PlannedCase> cases,
                       FrozenToolInputFactory frozenInputs) {
            this.recorder = recorder;
            this.plannedCommands = cases.stream().map(DevTaskTestTrace.PlannedCase::command).collect(Collectors.toSet());
            this.frozenInputs = frozenInputs;
        }

        @Override
        public void onTextDelta(String text) {
            // 不逐字投递：任务时间线只保留结构化进度与最终产物
        }

        @Override
        public void onToolUseStart(String toolUseId, String toolName) {
            recorder.toolStart(toolName);
        }

        @Override
        public void onToolUseComplete(String toolUseId, ContentBlock.ToolUseBlock toolUse) {
            if (toolUse.input() != null && toolUse.input().has("command")) {
                String command = toolUse.input().path("command").asText("");
                recorder.toolResult("$ " + truncate(command, 120));
                if ("Bash".equals(toolUse.name()) && plannedCommands.contains(command)) {
                    String inputHash = null;
                    try (var frozen = frozenInputs.freeze("Bash", ToolInput.fromJsonNode(toolUse.input()))) {
                        inputHash = frozen.inputHash();
                    } catch (RuntimeException ignored) {
                        // 无法证明原始输入与最后授权的输入一致时，不给该用例通过。
                    }
                    invocations.put(toolUseId, new DevTaskTestTrace.Invocation(command, inputHash,
                            toolUse.input().path("is_background").asBoolean(false)));
                }
            }
        }

        @Override
        public void onToolResult(String toolUseId, ContentBlock.ToolResultBlock result) {
            recorder.toolResult((result.isError() ? "[err] " : "") + truncate(result.content(), 160));
        }

        @Override
        public void onAssistantMessage(Message.AssistantMessage message) {
            // 最终文本由 QueryResult.messages 提取
        }

        @Override
        public void onTurnEnd(int turnNumber, String stopReason) {
            recorder.turnEnd(turnNumber, stopReason);
        }

        @Override
        public void onError(Throwable error) {
            recorder.error(error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage());
        }
    }
}
