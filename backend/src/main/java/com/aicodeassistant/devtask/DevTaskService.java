package com.aicodeassistant.devtask;

import com.aicodeassistant.config.database.DatabaseResolver;
import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.devtask.DevTask.Kind;
import com.aicodeassistant.devtask.DevTask.PermissionSetting;
import com.aicodeassistant.devtask.DevTask.Status;
import com.aicodeassistant.devtask.DevTaskApproval.Type;
import com.aicodeassistant.devtask.DevTaskStage.ApprovalPolicy;
import com.aicodeassistant.devtask.DevTaskStage.StageKey;
import com.fasterxml.jackson.core.JacksonException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.DependsOn;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

/**
 * 开发任务域应用服务：任务/阶段状态的单一数据库权威。
 * <p>
 * 状态推进全部走「sqlite 写锁 + 事务 + 版本 CAS」，重复审批/重复启动不会产生双 Run
 * 或重复推进；每次状态写入都追加时间线事件并在事务提交后发布投影事件（STOMP 通知）。
 * 阶段执行本身委托 {@link DevTaskExecutionService}（隐藏会话 + Run），本服务不持有
 * 任何进程级当前会话状态。
 */
@Service
@DependsOn({"migrationRunner", "runControlService"})
public class DevTaskService {

    private static final Logger log = LoggerFactory.getLogger(DevTaskService.class);

    private final JdbcTemplate jdbc;
    private final SqliteConfig sqliteConfig;
    private final Path dbPath;
    private final TransactionTemplate transaction;
    private final ObjectMapper objectMapper;
    private final ApplicationEventPublisher publisher;

    private final DevTaskRepository tasks;
    private final DevTaskStageRepository stages;
    private final DevTaskApprovalRepository approvals;
    private final DevTaskEventRepository events;
    private final DevTaskArtifactRepository artifacts;
    private final DevTaskRunLinkRepository runLinks;
    private final DevTaskWorkspaceService workspaces;
    private final DevTaskExecutionService execution;

    /** 默认阶段审批策略：设计/测试方案需人工确认；分析、编码、测试执行自动推进；验收恒为人工。 */
    static final Map<StageKey, ApprovalPolicy> DEFAULT_APPROVAL_POLICIES = Map.of(
            StageKey.REQUIREMENT, ApprovalPolicy.AUTO,
            StageKey.DESIGN, ApprovalPolicy.MANUAL,
            StageKey.IMPLEMENTATION, ApprovalPolicy.AUTO,
            StageKey.TEST_PLAN, ApprovalPolicy.MANUAL,
            StageKey.TEST_EXECUTION, ApprovalPolicy.AUTO,
            StageKey.ACCEPTANCE, ApprovalPolicy.MANUAL);

    public DevTaskService(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc,
                          SqliteConfig sqliteConfig, DatabaseResolver resolver,
                          @Qualifier("projectTransactionManager") PlatformTransactionManager txManager,
                          ObjectMapper objectMapper, ApplicationEventPublisher publisher,
                          DevTaskRepository tasks, DevTaskStageRepository stages,
                          DevTaskApprovalRepository approvals, DevTaskEventRepository events,
                          DevTaskArtifactRepository artifacts, DevTaskRunLinkRepository runLinks,
                          DevTaskWorkspaceService workspaces, DevTaskExecutionService execution) {
        this.jdbc = jdbc;
        this.sqliteConfig = sqliteConfig;
        this.dbPath = resolver.getProjectDbPath(Path.of(System.getProperty("user.dir")));
        this.transaction = new TransactionTemplate(txManager);
        this.objectMapper = objectMapper;
        this.publisher = publisher;
        this.tasks = tasks;
        this.stages = stages;
        this.approvals = approvals;
        this.events = events;
        this.artifacts = artifacts;
        this.runLinks = runLinks;
        this.workspaces = workspaces;
        this.execution = execution;
    }

    // ───── 创建 / 更新 / 关联 ─────

    public DevTask createTask(String title, Kind kind, String requirement, String workspaceRoot,
                              String projectId, PermissionSetting permissionMode, Integer maxRepairRounds,
                              String actorId) {
        return createTask(title, kind, requirement, workspaceRoot, projectId, permissionMode, maxRepairRounds,
                actorId, false);
    }

    public DevTask createTask(String title, Kind kind, String requirement, String workspaceRoot,
                              String projectId, PermissionSetting permissionMode, Integer maxRepairRounds,
                              String actorId, boolean testOnly) {
        if (title == null || title.isBlank()) {
            throw DevTaskException.badRequest("DEVTASK_TITLE_REQUIRED", "任务标题不能为空");
        }
        if (title.strip().length() > 200) {
            throw DevTaskException.badRequest("DEVTASK_TITLE_TOO_LONG", "任务标题不能超过 200 字");
        }
        if (requirement != null && requirement.length() > 50_000) {
            throw DevTaskException.badRequest("DEVTASK_REQUIREMENT_TOO_LONG", "需求描述不能超过 50000 字");
        }
        if (maxRepairRounds != null && (maxRepairRounds < 0 || maxRepairRounds > 10)) {
            throw DevTaskException.badRequest("DEVTASK_REPAIR_ROUNDS_INVALID", "修复轮数须在 0-10 之间");
        }
        requireTestOnlyPermission(testOnly, permissionMode);
        DevTask task = new DevTask(DevTaskRepository.newId(), title.strip(),
                kind == null ? Kind.REQUIREMENT : kind, requirement,
                Status.DRAFT, workspaceRoot, projectId, false,
                permissionMode == null ? PermissionSetting.DEFAULT : permissionMode,
                maxRepairRounds == null ? 3 : maxRepairRounds,
                testOnly ? StageKey.TEST_PLAN.dbValue() : null, false, 0, actorId,
                Instant.now(), Instant.now(), null, null, testOnly);
        return write(() -> {
            DevTask inserted = tasks.insert(task);
            stages.insertTemplate(inserted.id(), DEFAULT_APPROVAL_POLICIES, inserted.testOnly());
            appendEvent(inserted.id(), "task_created", DevTaskEvent.ACTOR_USER, actorId,
                    Map.of("title", inserted.title(), "kind", inserted.kind().name().toLowerCase(),
                            "hasWorkspace", inserted.hasWorkspace(), "testOnly", inserted.testOnly()));
            return inserted;
        });
    }

    private static void requireTestOnlyPermission(boolean testOnly, PermissionSetting permissionMode) {
        if (testOnly && permissionMode == PermissionSetting.AUTO_APPROVE) {
            throw DevTaskException.badRequest("DEVTASK_TEST_ONLY_PERMISSION_REQUIRED", "测试任务需要人工确认工具授权");
        }
    }

    public DevTask associateWorkspace(String taskId, String workspacePath, String projectId,
                                      String actorId, Long expectedVersion) {
        DevTask task = requireTask(taskId);
        return write(() -> {
            DevTask fresh = requireTask(taskId);
            if (fresh.status().terminal()) {
                throw DevTaskException.conflict("DEVTASK_TERMINAL", "任务已结束，不能变更工作区");
            }
            stages.findRunning().stream()
                    .filter(s -> s.taskId().equals(taskId))
                    .findAny()
                    .ifPresent(s -> {
                        throw DevTaskException.conflict("DEVTASK_STAGE_RUNNING", "阶段执行中，不能变更工作区");
                    });
            if (!approvals.findPendingByTask(taskId).isEmpty()) {
                throw DevTaskException.conflict("DEVTASK_APPROVAL_PENDING", "存在待审批项，不能变更工作区");
            }
            DevTaskWorkspaceService.Association association =
                    workspaces.associate(fresh, workspacePath, projectId);
            long expected = expectedVersion == null ? fresh.version() : expectedVersion;
            int updated = tasks.casUpdate(taskId, expected, null, null, null, null,
                    null, null, null, null, null);
            if (updated != 1) throw DevTaskException.conflict("DEVTASK_VERSION_CONFLICT", "任务已被并发修改，请刷新后重试");
            int withWorkspace = jdbc.update("""
                    UPDATE dev_tasks SET workspace_root = ?, project_id = ?, project_registered = ?,
                        status = ?, updated_at = ?, version = version + 1
                    WHERE id = ? AND status IN ('draft','ready','in_progress','waiting_approval','blocked')
                    """, association.workspaceRoot(), association.projectId(),
                    association.projectRegistered() ? 1 : 0,
                    Status.READY.dbValue(), Instant.now().toString(), taskId);
            if (withWorkspace != 1) {
                throw DevTaskException.conflict("DEVTASK_WORKSPACE_ASSOCIATION_CONFLICT", "工作区关联状态冲突");
            }
            appendEvent(taskId, "workspace_associated", DevTaskEvent.ACTOR_USER, actorId, Map.of(
                    "workspaceRoot", association.workspaceRoot(),
                    "projectId", association.projectId() == null ? "" : association.projectId(),
                    "projectRegistered", association.projectRegistered(),
                    "registrationNote", association.note() == null ? "" : association.note()));
            return requireTask(taskId);
        });
    }

    public DevTask updateTask(String taskId, Long expectedVersion, String title, String requirement,
                              PermissionSetting permissionMode, Integer maxRepairRounds, String actorId) {
        return write(() -> {
            DevTask fresh = requireTask(taskId);
            if (fresh.status().terminal()) {
                throw DevTaskException.conflict("DEVTASK_TERMINAL", "任务已结束，不能修改");
            }
            long expected = expectedVersion == null ? fresh.version() : expectedVersion;
            if (title != null) {
                if (title.isBlank()) throw DevTaskException.badRequest("DEVTASK_TITLE_REQUIRED", "任务标题不能为空");
                if (title.strip().length() > 200) throw DevTaskException.badRequest("DEVTASK_TITLE_TOO_LONG", "任务标题不能超过 200 字");
            }
            if (maxRepairRounds != null && (maxRepairRounds < 0 || maxRepairRounds > 10)) {
                throw DevTaskException.badRequest("DEVTASK_REPAIR_ROUNDS_INVALID", "修复轮数须在 0-10 之间");
            }
            requireTestOnlyPermission(fresh.testOnly(), permissionMode);
            int updated = tasks.casUpdate(taskId, expected, title == null ? null : title.strip(),
                    null, requirement,
                    permissionMode == null ? null : permissionMode.name(),
                    maxRepairRounds, null, null, null, null);
            if (updated != 1) throw DevTaskException.conflict("DEVTASK_VERSION_CONFLICT", "任务已被并发修改，请刷新后重试");
            Map<String, Object> payload = new LinkedHashMap<>();
            List<String> fields = new ArrayList<>();
            if (title != null) fields.add("title");
            if (requirement != null) fields.add("requirement");
            if (permissionMode != null) fields.add("permissionMode");
            if (maxRepairRounds != null) fields.add("maxRepairRounds");
            payload.put("fields", fields);
            appendEvent(taskId, "task_updated", DevTaskEvent.ACTOR_USER, actorId, payload);
            return requireTask(taskId);
        });
    }

    // ───── 阶段执行 ─────

    /** 开始当前阶段（必须是 pending）。并发重复启动由阶段 version CAS 幂等防护。 */
    public DevTaskStage startStage(String taskId, String actorId) {
        DevTask task = requireTask(taskId);
        if (!task.hasWorkspace()) {
            throw DevTaskException.conflict("DEVTASK_WORKSPACE_REQUIRED", "请先关联工作区，才能开始任务");
        }
        workspaces.requireUsable(task.workspaceRoot());
        return launchStage(task, null, actorId, false);
    }

    /**
     * 阶段级启动（判断菱形「是」入口）：仅当指定阶段正是当前可开始阶段（第一个未完结阶段）
     * 且为 pending 时启动，走同一条 launch/Run 路径；否则拒绝，避免泛化 start 启动错误阶段。
     */
    public DevTaskStage startStage(String taskId, String stageId, String actorId) {
        DevTask task = requireTask(taskId);
        if (!task.hasWorkspace()) {
            throw DevTaskException.conflict("DEVTASK_WORKSPACE_REQUIRED", "请先关联工作区，才能开始任务");
        }
        workspaces.requireUsable(task.workspaceRoot());
        DevTaskStage target = requireStage(stageId);
        if (!target.taskId().equals(taskId)) {
            throw DevTaskException.notFound("DEVTASK_STAGE_NOT_FOUND", "阶段不属于该任务");
        }
        DevTaskStage open = stages.firstOpenStage(taskId, task.testOnly())
                .orElseThrow(() -> DevTaskException.conflict("DEVTASK_NO_OPEN_STAGE", "没有待执行的阶段"));
        if (!open.id().equals(stageId)) {
            throw DevTaskException.conflict("DEVTASK_STAGE_NOT_CURRENT",
                    "该阶段不是当前可开始阶段（当前应为：" + open.stageKey().dbValue() + "）");
        }
        if (target.status() != DevTaskStage.Status.PENDING) {
            throw DevTaskException.conflict("DEVTASK_STAGE_STATE_CONFLICT",
                    "阶段状态为 " + target.status().dbValue() + "，不能启动");
        }
        return launchStage(task, target, actorId, false);
    }

    /** 重试受阻/失败阶段：新建 Run，注入上次进度摘要；不尝试从内存续跑。 */
    public DevTaskStage retryStage(String taskId, String stageId, String actorId) {
        DevTask task = requireTask(taskId);
        DevTaskStage stage = requireStage(stageId);
        if (!stage.taskId().equals(taskId)) {
            throw DevTaskException.notFound("DEVTASK_STAGE_NOT_FOUND", "阶段不属于该任务");
        }
        if (stage.stageKey().isRepairLoop() && stage.repairRound() >= task.maxRepairRounds()) {
            throw DevTaskException.conflict("DEVTASK_REPAIR_LIMIT",
                    "测试修复轮数已达上限（" + task.maxRepairRounds() + "），请通过人工确认处理");
        }
        return launchStage(task, stage, actorId, true);
    }

    private DevTaskStage launchStage(DevTask task, DevTaskStage explicitStage, String actorId, boolean retry) {
        return write(() -> {
            DevTask fresh = requireTask(task.id());
            if (fresh.status().terminal() || fresh.status() == Status.WAITING_APPROVAL) {
                throw DevTaskException.conflict("DEVTASK_STATE_CONFLICT",
                        "任务当前状态为 " + fresh.status().dbValue() + "，不能启动阶段执行");
            }
            stages.findRunning().stream()
                    .filter(s -> s.taskId().equals(task.id()))
                    .findAny()
                    .ifPresent(s -> {
                        throw DevTaskException.conflict("DEVTASK_STAGE_RUNNING",
                                "阶段 " + s.stageKey().dbValue() + " 正在执行，不能并发启动");
                    });

            DevTaskStage stage = explicitStage == null
                    ? stages.firstOpenStage(task.id(), fresh.testOnly()).orElseThrow(() ->
                            DevTaskException.conflict("DEVTASK_NO_OPEN_STAGE", "没有待执行的阶段"))
                    : requireStage(explicitStage.id());
            if (fresh.testOnly()) {
                if (explicitStage != null && stages.firstOpenStage(task.id(), true)
                        .filter(open -> open.id().equals(stage.id())).isEmpty()) {
                    throw DevTaskException.conflict("DEVTASK_STAGE_NOT_CURRENT", "请先完成测试任务的前置阶段");
                }
                if (retry && stage.status() != DevTaskStage.Status.BLOCKED
                        && stage.status() != DevTaskStage.Status.FAILED) {
                    throw DevTaskException.conflict("DEVTASK_STAGE_STATE_CONFLICT", "只有失败或受阻的阶段可以重试");
                }
            }
            if (stage.status() == DevTaskStage.Status.RUNNING
                    || stage.status() == DevTaskStage.Status.WAITING_APPROVAL
                    || stage.status() == DevTaskStage.Status.PASSED
                    || stage.status() == DevTaskStage.Status.SKIPPED) {
                throw DevTaskException.conflict("DEVTASK_STAGE_STATE_CONFLICT",
                        "阶段状态为 " + stage.status().dbValue() + "，不能启动");
            }
            if (!retry && stage.status() != DevTaskStage.Status.PENDING) {
                throw DevTaskException.conflict("DEVTASK_STAGE_STATE_CONFLICT",
                        "新启动要求阶段为 pending，当前为 " + stage.status().dbValue());
            }

            // 阶段 CAS：pending/blocked/failed → running；记录尝试数与修复上限
            int maxRepair = stage.stageKey().isRepairLoop() ? fresh.maxRepairRounds() : 1;
            int updated = stages.casTransition(stage.id(), stage.version(),
                    stage.status().dbValue(), DevTaskStage.Status.RUNNING.dbValue(),
                    null, null, null, null, 1, 0, maxRepair);
            if (updated != 1) {
                throw DevTaskException.conflict("DEVTASK_STAGE_VERSION_CONFLICT", "阶段已被并发修改，请刷新后重试");
            }
            // 任务 CAS：ready/in_progress/blocked → in_progress
            int taskUpdated = tasks.casUpdate(task.id(), fresh.version(), null,
                    fresh.status() == Status.COMPLETED ? null : Status.IN_PROGRESS.dbValue(),
                    null, null, null, stage.stageKey().dbValue(), null, null, null);
            if (taskUpdated != 1) {
                throw DevTaskException.conflict("DEVTASK_VERSION_CONFLICT", "任务已被并发修改，请刷新后重试");
            }

            DevTaskStage launched = requireStage(stage.id());
            appendEvent(task.id(), retry ? "stage_retry_started" : "stage_started",
                    DevTaskEvent.ACTOR_USER, actorId, Map.of(
                            "stageId", launched.id(),
                            "stageKey", launched.stageKey().dbValue(),
                            "attempt", launched.attemptCount(),
                            "repairRound", launched.repairRound()));

            // 异步执行；完成回调推进阶段状态（CompletableFuture 避免循环 Bean 依赖）
            DevTaskExecutionService.StageExecution exec = execution.launch(requireTask(task.id()), launched);
            exec.future().whenComplete((outcome, failure) -> {
                StageRunOutcome resolved = failure != null
                        ? StageRunOutcome.failed(launched.id(), launched.attemptCount(),
                                StageRunOutcome.ExitKind.ERROR, null, String.valueOf(failure.getCause()), null)
                        : outcome;
                try {
                    handleStageOutcome(resolved);
                } catch (Exception e) {
                    log.error("DevTask stage outcome handling failed: stage={}", launched.id(), e);
                }
            });
            return launched;
        });
    }

    /** 阶段 Run 结束后的状态推进（可从重试/对账路径再次进入，必须幂等）。 */
    public void handleStageOutcome(StageRunOutcome outcome) {
        write(() -> {
            DevTaskStage stage = stages.findById(outcome.stageId()).orElse(null);
            if (stage == null) return null;
            if (stage.status() != DevTaskStage.Status.RUNNING) {
                log.info("Stage outcome ignored (stage not running): stage={} status={}",
                        stage.id(), stage.status().dbValue());
                return null;
            }
            if (outcome.attempt() != stage.attemptCount()) {
                // 迟到的旧尝试结果（取消后重试等）：新 attempt 的 Run 才拥有阶段状态权
                log.info("Stage outcome ignored (stale attempt {} != current {}): stage={}",
                        outcome.attempt(), stage.attemptCount(), stage.id());
                return null;
            }
            DevTask task = requireTask(stage.taskId());
            if (task.status().terminal()) return null;

            String structured = outcome.structuredResultJson();
            if (stage.stageKey() == StageKey.TEST_PLAN && outcome.success()) {
                try {
                    structured = testPlanWithAttempt(outcome);
                } catch (IllegalArgumentException invalidPlan) {
                    blockedStageRun(task, stage, StageRunOutcome.failed(stage.id(), outcome.attempt(),
                            StageRunOutcome.ExitKind.ERROR, outcome.stopReason(), invalidPlan.getMessage(),
                            outcome.progressSummary()));
                    return null;
                }
            }
            if (stage.stageKey() == StageKey.TEST_EXECUTION && outcome.testTrace() != null) {
                artifacts.insert(task.id(), stage.id(), DevTaskArtifact.TYPE_TEST_CASE_TRACE,
                        "用例执行证据（第 " + outcome.attempt() + " 次）",
                        objectMapper.valueToTree(outcome.testTrace()).toString(), "json", null);
            }
            boolean success = outcome.success();
            if (success) {
                DevTaskArtifact reviewArtifact = persistStageOutput(task, stage, outcome, structured);
                DevTaskStage.Status target = stage.approvalPolicy() == ApprovalPolicy.MANUAL
                        ? DevTaskStage.Status.WAITING_APPROVAL
                        : DevTaskStage.Status.PASSED;
                if (stage.stageKey() == StageKey.TEST_EXECUTION) {
                    target = resolveTestExecutionTarget(stage, outcome);
                }
                finishStageRun(task, stage, outcome, target, reviewArtifact.id());
            } else {
                blockedStageRun(task, stage, outcome);
            }
            return null;
        });
    }

    /** 测试执行阶段：按结构化结论判定通过 / 修复轮未满 / 轮数耗尽。 */
    private DevTaskStage.Status resolveTestExecutionTarget(DevTaskStage stage, StageRunOutcome outcome) {
        // 输出契约：verdict 缺失/坏 JSON = 「无法证明通过」= 按 fail 走修复轮（绝不默认放行）
        String verdict = effectiveVerdict(outcome);
        if ("pass".equalsIgnoreCase(verdict)) {
            return stage.approvalPolicy() == ApprovalPolicy.MANUAL
                    ? DevTaskStage.Status.WAITING_APPROVAL : DevTaskStage.Status.PASSED;
        }
        if (stage.repairRound() + 1 < stage.maxAttempts()) {
            // 修复轮未满：阶段置 failed，用户可发起下一轮修复（retryStage 计数校验）
            return DevTaskStage.Status.FAILED;
        }
        return DevTaskStage.Status.WAITING_APPROVAL; // 轮数耗尽 → 人工确认
    }

    private void finishStageRun(DevTask task, DevTaskStage stage, StageRunOutcome outcome,
                                DevTaskStage.Status target, String reviewArtifactId) {
        String summary = evidenceOverridesPass(outcome)
                ? "已确认用例尚未全部取得通过证据" : firstLine(outcome.resultText());
        int updated = stages.casTransition(stage.id(), stage.version(),
                DevTaskStage.Status.RUNNING.dbValue(), target.dbValue(),
                null, summary, null, null,
                0, repairDelta(stage, outcome), null);
        if (updated != 1) {
            log.warn("Stage finish CAS lost: stage={}", stage.id());
            return;
        }
        appendEvent(task.id(), "stage_run_finished", DevTaskEvent.ACTOR_AGENT, task.id(), Map.of(
                "stageId", stage.id(),
                "stageKey", stage.stageKey().dbValue(),
                "attempt", outcome.attempt(),
                "success", true,
                "stopReason", outcome.stopReason() == null ? "" : outcome.stopReason(),
                "verdict", effectiveVerdict(outcome)));

        DevTaskStage after = requireStage(stage.id());
        switch (target) {
            case PASSED -> {
                advanceToNextStage(task, after);
                appendEvent(task.id(), "stage_passed", DevTaskEvent.ACTOR_AGENT, task.id(),
                        Map.of("stageId", stage.id(), "stageKey", stage.stageKey().dbValue()));
            }
            case WAITING_APPROVAL -> createStageApproval(task, after, outcome, reviewArtifactId);
            case FAILED -> appendEvent(task.id(), "test_round_failed", DevTaskEvent.ACTOR_AGENT, task.id(),
                    Map.of("stageId", stage.id(), "repairRound", after.repairRound(),
                            "maxRepairRounds", task.maxRepairRounds(),
                            "repairPlanProvided", outcome.structuredResultJson() != null));
            default -> { /* 不会发生 */ }
        }
        syncTaskStatusAfterStageChange(task, after);
    }

    private void blockedStageRun(DevTask task, DevTaskStage stage, StageRunOutcome outcome) {
        // 受阻：保留错误、进度摘要与产物，用户可重试；不产生双 Run
        if (outcome.progressSummary() != null && !outcome.progressSummary().isBlank()) {
            artifacts.insert(task.id(), stage.id(), DevTaskArtifact.TYPE_PROGRESS_SUMMARY,
                    "第 " + outcome.attempt() + " 次尝试进度摘要", outcome.progressSummary(), "markdown", null);
        }
        int updated = stages.casTransition(stage.id(), stage.version(),
                DevTaskStage.Status.RUNNING.dbValue(), DevTaskStage.Status.BLOCKED.dbValue(),
                null, truncate(outcome.error(), 400), null, null, 0, 0, null);
        if (updated != 1) return;
        appendEvent(task.id(), "stage_blocked", DevTaskEvent.ACTOR_SYSTEM, null, Map.of(
                "stageId", stage.id(),
                "stageKey", stage.stageKey().dbValue(),
                "exitKind", outcome.exitKind() == null ? "ERROR" : outcome.exitKind().name(),
                "reason", outcome.error() == null ? "" : truncate(outcome.error(), 300)));
        DevTaskStage after = requireStage(stage.id());
        int taskUpdated = tasks.casUpdate(task.id(), requireTask(task.id()).version(), null,
                Status.BLOCKED.dbValue(), null, null, null, after.stageKey().dbValue(), null, null, null);
        if (taskUpdated != 1) {
            log.warn("Task blocked CAS lost: task={}", task.id());
        }
    }

    /** repair_round 记录失败的测试轮数（结论非显式 pass 时 +1）。 */
    private Integer repairDelta(DevTaskStage stage, StageRunOutcome outcome) {
        return stage.stageKey() == StageKey.TEST_EXECUTION
                && !"pass".equalsIgnoreCase(effectiveVerdict(outcome)) ? 1 : 0;
    }

    private static boolean evidenceOverridesPass(StageRunOutcome outcome) {
        return outcome.testTrace() != null && !outcome.testTrace().allPassed()
                && "pass".equalsIgnoreCase(extractVerdict(outcome.structuredResultJson()));
    }

    private static String effectiveVerdict(StageRunOutcome outcome) {
        return evidenceOverridesPass(outcome) ? "fail" : extractVerdict(outcome.structuredResultJson());
    }

    private void createStageApproval(DevTask task, DevTaskStage stage, StageRunOutcome outcome,
                                     String reviewArtifactId) {
        Type type = stage.stageKey() == StageKey.ACCEPTANCE
                ? Type.COMPLETION
                : (stage.stageKey() == StageKey.TEST_EXECUTION ? Type.REPAIR_LIMIT : Type.STAGE_RESULT);
        approvals.findPending(task.id(), stage.id(), type).orElseGet(() -> {
            ObjectNode payload = objectMapper.createObjectNode();
            payload.put("stageId", stage.id());
            payload.put("stageKey", stage.stageKey().dbValue());
            payload.put("attempt", outcome.attempt());
            payload.put("reviewArtifactId", reviewArtifactId);
            payload.put("resultSummary", firstLine(outcome.resultText()));
            if (stage.stageKey() == StageKey.TEST_EXECUTION) {
                payload.put("repairRoundsUsed", stage.repairRound());
                payload.put("maxRepairRounds", task.maxRepairRounds());
                payload.put("hint", "测试修复轮数已用尽：请确认接受遗留失败（可记录例外与归因）或安排继续修复");
            }
            DevTaskApproval approval = approvals.insert(task.id(), stage.id(), type, payload.toString());
            appendEvent(task.id(), "approval_requested", DevTaskEvent.ACTOR_SYSTEM, null, Map.of(
                    "approvalId", approval.id(),
                    "approvalType", type.name().toLowerCase(),
                    "stageId", stage.id(),
                    "stageKey", stage.stageKey().dbValue()));
            return approval;
        });
    }

    /** 阶段通过后把下一个阶段置为可执行目标（保持 pending），并记录 current_stage_key。 */
    private void advanceToNextStage(DevTask task, DevTaskStage passed) {
        stages.findByTask(task.id()).stream()
                .filter(s -> s.stageKey().ordinal() > passed.stageKey().ordinal())
                .filter(s -> s.status() == DevTaskStage.Status.PENDING)
                .findFirst()
                .ifPresentOrElse(
                        next -> tasks.casUpdate(task.id(), requireTask(task.id()).version(),
                                null, null, null, null, null, next.stageKey().dbValue(), null, null, null),
                        () -> tasks.casUpdate(task.id(), requireTask(task.id()).version(),
                                null, null, null, null, null, null, null, null, null));
    }

    /** 阶段状态变化后同步任务态：全部终了且无待审批 → 保持 in_progress（完成只由 COMPLETION 审批驱动）。 */
    private void syncTaskStatusAfterStageChange(DevTask task, DevTaskStage stage) {
        // 有待审批项 → waiting_approval；其余阶段状态变化统一归 in_progress（完成只由 COMPLETION 审批驱动）
        Status target = DevTaskStage.Status.WAITING_APPROVAL == stage.status() || !approvals.findPendingByTask(task.id()).isEmpty()
                ? Status.WAITING_APPROVAL
                : Status.IN_PROGRESS;
        tasks.casUpdate(task.id(), requireTask(task.id()).version(), null,
                target.dbValue(), null, null, null, null, null, null, null);
    }

    // ───── 跳过 / 审批 / 发言 / 取消 / 归档 ─────

    public DevTaskStage skipStage(String taskId, String stageId, String reason, String actorId, Long expectedVersion) {
        if (reason == null || reason.isBlank()) {
            throw DevTaskException.badRequest("DEVTASK_SKIP_REASON_REQUIRED", "跳过阶段必须填写理由（审计要求）");
        }
        return write(() -> {
            DevTask task = requireTask(taskId);
            DevTaskStage stage = requireStage(stageId);
            if (!stage.taskId().equals(taskId)) {
                throw DevTaskException.notFound("DEVTASK_STAGE_NOT_FOUND", "阶段不属于该任务");
            }
            if (task.testOnly()) {
                throw DevTaskException.conflict("DEVTASK_TEST_ONLY_STAGE_REQUIRED", "测试任务的方案、执行和验收阶段不能跳过");
            }
            if (stage.status() == DevTaskStage.Status.RUNNING || stage.status() == DevTaskStage.Status.WAITING_APPROVAL) {
                throw DevTaskException.conflict("DEVTASK_STAGE_ACTIVE", "阶段正在执行或待审批，不能跳过");
            }
            if (stage.status() == DevTaskStage.Status.SKIPPED || stage.status() == DevTaskStage.Status.PASSED) {
                throw DevTaskException.conflict("DEVTASK_STAGE_STATE_CONFLICT",
                        "阶段已处于 " + stage.status().dbValue());
            }
            long expected = expectedVersion == null ? stage.version() : expectedVersion;
            int updated = stages.casTransition(stageId, expected, stage.status().dbValue(),
                    DevTaskStage.Status.SKIPPED.dbValue(), reason.strip(), null, null, null, 0, 0, null);
            if (updated != 1) {
                throw DevTaskException.conflict("DEVTASK_STAGE_VERSION_CONFLICT", "阶段已被并发修改，请刷新后重试");
            }
            approvals.cancelPendingByStage(stageId);
            appendEvent(taskId, "stage_skipped", DevTaskEvent.ACTOR_USER, actorId, Map.of(
                    "stageId", stageId,
                    "stageKey", stage.stageKey().dbValue(),
                    "reason", reason.strip()));

            DevTaskStage skipped = requireStage(stageId);
            // 跳过验收但测试未全部通过时，完成仍需人工确认 → 转为完成审批
            if (skipped.stageKey() == StageKey.ACCEPTANCE && hasUnresolvedTestFailures(taskId)) {
                createCompletionApproval(taskId, "验收阶段被跳过且存在未通过的测试项，完成需要人工确认");
            }
            advancePastStage(taskId, skipped.stageKey());
            syncTaskStatusAfterStageChange(task, skipped);
            return requireStage(stageId);
        });
    }

    /** 审批决定：approve/reject；重复决定由 version CAS 幂等（返回现态或冲突）。 */
    public DevTaskApproval decideApproval(String taskId, String approvalId, boolean approve,
                                          String reason, Long expectedVersion, String decidedBy) {
        return write(() -> {
            DevTask task = requireTask(taskId);
            DevTaskApproval approval = approvals.findById(approvalId)
                    .orElseThrow(() -> DevTaskException.notFound("DEVTASK_APPROVAL_NOT_FOUND", "审批不存在"));
            if (!approval.taskId().equals(taskId)) {
                throw DevTaskException.notFound("DEVTASK_APPROVAL_NOT_FOUND", "审批不属于该任务");
            }
            if (!approval.pending()) {
                if (expectedVersion != null && expectedVersion != approval.version()) {
                    throw DevTaskException.conflict("DEVTASK_APPROVAL_VERSION_CONFLICT", "审批已被处理");
                }
                return approval; // 幂等：返回现态
            }
            long expected = expectedVersion == null ? approval.version() : expectedVersion;
            String decision = approve ? "approve" : "reject";
            int updated = approvals.casDecide(approvalId, expected,
                    (approve ? DevTaskApproval.Status.APPROVED : DevTaskApproval.Status.REJECTED).dbValue(),
                    decidedBy == null ? "local" : decidedBy, reason);
            if (updated != 1) {
                throw DevTaskException.conflict("DEVTASK_APPROVAL_VERSION_CONFLICT", "审批已被并发处理");
            }
            DevTaskApproval decided = approvals.findById(approvalId).orElseThrow();
            appendEvent(taskId, "approval_decided", DevTaskEvent.ACTOR_USER, decidedBy, Map.of(
                    "approvalId", approvalId,
                    "approvalType", approval.type().name().toLowerCase(),
                    "decision", approve ? "approve" : "reject",
                    "reason", reason == null ? "" : reason));
            applyApprovalEffect(requireTask(taskId), decided, approve, reason);
            return decided;
        });
    }

    private void applyApprovalEffect(DevTask task, DevTaskApproval approval, boolean approve, String reason) {
        switch (approval.type()) {
            case STAGE_RESULT -> {
                if (approval.stageId() == null) return;
                DevTaskStage stage = stages.findById(approval.stageId()).orElse(null);
                if (stage == null || stage.status() != DevTaskStage.Status.WAITING_APPROVAL) return;
                if (approve) {
                    stages.casTransition(stage.id(), stage.version(),
                            DevTaskStage.Status.WAITING_APPROVAL.dbValue(),
                            DevTaskStage.Status.PASSED.dbValue(), null, null, null, null, 0, 0, null);
                    DevTaskStage passed = requireStage(stage.id());
                    appendEvent(task.id(), "stage_passed", DevTaskEvent.ACTOR_USER, approval.decidedBy(),
                            Map.of("stageId", stage.id(), "stageKey", stage.stageKey().dbValue()));
                    advanceToNextStage(task, passed);
                    syncTaskStatusAfterStageChange(task, passed);
                } else {
                    // 方案被驳回 → 阶段转入 blocked（可重试=重新执行本阶段）
                    stages.casTransition(stage.id(), stage.version(),
                            DevTaskStage.Status.WAITING_APPROVAL.dbValue(),
                            DevTaskStage.Status.BLOCKED.dbValue(), null,
                            "方案被驳回：" + (reason == null ? "" : reason), null, null, 0, 0, null);
                    tasks.casUpdate(task.id(), requireTask(task.id()).version(), null,
                            Status.BLOCKED.dbValue(), null, null, null, stage.stageKey().dbValue(),
                            null, null, null);
                }
            }
            case REPAIR_LIMIT -> {
                DevTaskStage stage = approval.stageId() == null ? null
                        : stages.findById(approval.stageId()).orElse(null);
                if (stage == null || stage.status() != DevTaskStage.Status.WAITING_APPROVAL) return;
                if (approve) {
                    // 接受遗留失败：记录例外待处置，进入完成流程
                    stages.casTransition(stage.id(), stage.version(),
                            DevTaskStage.Status.WAITING_APPROVAL.dbValue(),
                            DevTaskStage.Status.FAILED.dbValue(), null, "遗留失败经人工确认接受", null, null, 0, 0, null);
                    approvals.insert(task.id(), stage.id(), Type.TEST_EXCEPTION, "{\"hint\":\"修复轮数用尽后接受的失败需要例外处置\"}");
                    createCompletionApproval(task.id(), "存在经确认接受的遗留测试失败，完成需要人工确认");
                } else {
                    // 继续修复：人工授权额外一轮
                    stages.casTransition(stage.id(), stage.version(),
                            DevTaskStage.Status.WAITING_APPROVAL.dbValue(),
                            DevTaskStage.Status.FAILED.dbValue(), null, "人工授权追加修复轮", null, null, 0, -1, null);
                }
                syncTaskStatusAfterStageChange(task, requireStage(stage.id()));
            }
            case COMPLETION -> {
                if (approve) {
                    completeTask(task, approval, reason);
                } else {
                    // 驳回完成 → 验收阶段转 failed，允许继续处理后重新验收
                    if (approval.stageId() != null) {
                        stages.findById(approval.stageId()).ifPresent(stage -> stages.casTransition(
                                stage.id(), stage.version(),
                                DevTaskStage.Status.WAITING_APPROVAL.dbValue(),
                                DevTaskStage.Status.FAILED.dbValue(), null,
                                "完成被驳回：" + (reason == null ? "" : reason), null, null, 0, 0, null));
                    }
                    tasks.casUpdate(task.id(), requireTask(task.id()).version(), null,
                            Status.IN_PROGRESS.dbValue(), null, null, null, null, null, null, null);
                }
            }
            case TEST_EXCEPTION -> appendEvent(task.id(), "test_exception_recorded",
                    DevTaskEvent.ACTOR_USER, approval.decidedBy(), Map.of(
                            "decision", approve ? "accept" : "reject",
                            "reason", reason == null ? "" : reason));
        }
    }

    private void completeTask(DevTask task, DevTaskApproval approval, String reason) {
        // 例外审批同样可以完成任务，但未执行或已跳过的验收必须保留真实状态。
        DevTaskStage acceptance = approval.stageId() == null ? null
                : stages.findById(approval.stageId()).orElse(null);
        if (acceptance != null && acceptance.taskId().equals(task.id())
                && acceptance.stageKey() == StageKey.ACCEPTANCE
                && acceptance.status() == DevTaskStage.Status.WAITING_APPROVAL) {
            int stageUpdated = stages.casTransition(acceptance.id(), acceptance.version(),
                    DevTaskStage.Status.WAITING_APPROVAL.dbValue(), DevTaskStage.Status.PASSED.dbValue(),
                    null, null, null, null, 0, 0, null);
            if (stageUpdated != 1) {
                throw DevTaskException.conflict("DEVTASK_STAGE_VERSION_CONFLICT", "阶段已被并发修改，请刷新后重试");
            }
            appendEvent(task.id(), "stage_passed", DevTaskEvent.ACTOR_USER, approval.decidedBy(),
                    Map.of("stageId", acceptance.id(), "stageKey", acceptance.stageKey().dbValue()));
        }

        int taskUpdated = tasks.casUpdate(task.id(), task.version(), null,
                Status.COMPLETED.dbValue(), null, null, null, null, null, Instant.now().toString(), null);
        if (taskUpdated != 1) {
            throw DevTaskException.conflict("DEVTASK_VERSION_CONFLICT", "任务已被并发修改，请刷新后重试");
        }
        appendEvent(task.id(), "task_completed", DevTaskEvent.ACTOR_USER, approval.decidedBy(),
                Map.of("approvalId", approval.id(), "reason", reason == null ? "" : reason));
    }

    /** 用户发言：只在无活动 Run 时接受，进入统一时间线并作为后续阶段输入。 */
    public DevTaskEvent addUserMessage(String taskId, String content, String actorId) {
        if (content == null || content.isBlank()) {
            throw DevTaskException.badRequest("DEVTASK_MESSAGE_EMPTY", "发言内容不能为空");
        }
        return write(() -> {
            DevTask task = requireTask(taskId);
            if (task.status().terminal()) {
                throw DevTaskException.conflict("DEVTASK_TERMINAL", "任务已结束，不能发言");
            }
            stages.findRunning().stream()
                    .filter(s -> s.taskId().equals(taskId))
                    .findAny()
                    .ifPresent(s -> {
                        throw DevTaskException.conflict("DEVTASK_STAGE_RUNNING",
                                "阶段执行期间不支持插话，请等待当前阶段结束");
                    });
            return appendEvent(taskId, "user_message", DevTaskEvent.ACTOR_USER, actorId,
                    Map.of("content", content.strip()));
        });
    }

    public DevTask cancelTask(String taskId, String actorId) {
        return write(() -> {
            DevTask task = requireTask(taskId);
            if (task.status().terminal()) return task;
            stages.findRunning().stream()
                    .filter(s -> s.taskId().equals(taskId))
                    .forEach(s -> runLinks.findByStage(s.id()).stream()
                            .filter(l -> l.status() == DevTaskRunLink.Status.RUNNING)
                            .forEach(l -> execution.cancelRun(l)));
            stages.findRunning().stream().filter(s -> s.taskId().equals(taskId)).forEach(s ->
                    stages.casTransition(s.id(), s.version(), DevTaskStage.Status.RUNNING.dbValue(),
                            DevTaskStage.Status.BLOCKED.dbValue(), "任务被取消", null, null, null, 0, 0, null));
            approvals.cancelPendingByTask(taskId);
            int updated = tasks.casUpdate(taskId, requireTask(taskId).version(), null,
                    Status.CANCELLED.dbValue(), null, null, null, null, null, null,
                    Instant.now().toString());
            if (updated != 1) throw DevTaskException.conflict("DEVTASK_VERSION_CONFLICT", "任务已被并发修改");
            appendEvent(taskId, "task_cancelled", DevTaskEvent.ACTOR_USER, actorId, Map.of());
            return requireTask(taskId);
        });
    }

    /** 首期软删除/归档；硬删除必须显式清理隐藏 Session 与 Run，暂不提供。 */
    public DevTask archiveTask(String taskId, Long expectedVersion) {
        return write(() -> {
            DevTask task = requireTask(taskId);
            stages.findRunning().stream()
                    .filter(s -> s.taskId().equals(taskId))
                    .findAny()
                    .ifPresent(s -> {
                        throw DevTaskException.conflict("DEVTASK_STAGE_RUNNING", "阶段执行中，不能归档");
                    });
            if (!approvals.findPendingByTask(taskId).isEmpty()) {
                throw DevTaskException.conflict("DEVTASK_APPROVAL_PENDING", "存在待审批项，不能归档");
            }
            long expected = expectedVersion == null ? task.version() : expectedVersion;
            int updated = tasks.casUpdate(taskId, expected, null, null, null, null, null, null, 1, null, null);
            if (updated != 1) throw DevTaskException.conflict("DEVTASK_VERSION_CONFLICT", "任务已被并发修改");
            appendEvent(taskId, "task_archived", DevTaskEvent.ACTOR_USER, null, Map.of());
            return requireTask(taskId);
        });
    }

    // ───── 查询辅助（供 Controller 与对账） ─────

    public DevTask requireTask(String taskId) {
        return tasks.findById(taskId)
                .orElseThrow(() -> DevTaskException.notFound("DEVTASK_NOT_FOUND", "任务不存在"));
    }

    /** 未归档任务分页（供 REST 列表）。 */
    public List<DevTask> findTasks(Instant beforeCreatedAt, String beforeId, int limit) {
        return tasks.findPage(beforeCreatedAt, beforeId, limit);
    }

    /** 按工作区根列未归档任务（工作台入口：从当前目录建/找任务）。 */
    public List<DevTask> findTasksByWorkspaceRoot(String workspaceRoot) {
        return tasks.findActiveByWorkspaceRoot(workspaceRoot);
    }

    public DevTaskStage requireStage(String stageId) {
        return stages.findById(stageId)
                .orElseThrow(() -> DevTaskException.notFound("DEVTASK_STAGE_NOT_FOUND", "阶段不存在"));
    }

    public List<DevTaskStage> stagesOf(String taskId) {
        requireTask(taskId);
        return stages.findByTask(taskId);
    }

    public List<DevTaskApproval> approvalsOf(String taskId) {
        requireTask(taskId);
        return approvals.findByTask(taskId);
    }

    public List<DevTaskEvent> eventsAfter(String taskId, long afterSeq, int limit) {
        requireTask(taskId);
        return events.listAfter(taskId, afterSeq, Math.min(Math.max(limit, 1), 500));
    }

    public long latestEventSeq(String taskId) {
        requireTask(taskId);
        return events.latestSeq(taskId);
    }

    public boolean hasUnresolvedTestFailures(String taskId) {
        // FAILED 与 SKIPPED 都算未解决：跳过测试 + 跳过验收不能绕过完成人工确认
        return stages.findByTaskAndKey(taskId, StageKey.TEST_EXECUTION)
                .map(s -> s.status() == DevTaskStage.Status.FAILED
                        || s.status() == DevTaskStage.Status.SKIPPED)
                .orElse(false);
    }

    private void createCompletionApproval(String taskId, String hint) {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("hint", hint);
        approvals.findPending(taskId, stages.findByTaskAndKey(taskId, StageKey.ACCEPTANCE)
                        .map(DevTaskStage::id).orElse(null), Type.COMPLETION)
                .orElseGet(() -> {
                    DevTaskApproval approval = approvals.insert(taskId,
                            stages.findByTaskAndKey(taskId, StageKey.ACCEPTANCE)
                                    .map(DevTaskStage::id).orElse(null),
                            Type.COMPLETION, payload.toString());
                    appendEvent(taskId, "approval_requested", DevTaskEvent.ACTOR_SYSTEM, null, Map.of(
                            "approvalId", approval.id(),
                            "approvalType", "completion",
                            "hint", hint));
                    return approval;
                });
    }

    /** 跳过后的目标推进：current_stage_key 指向下一个未终了阶段。 */
    private void advancePastStage(String taskId, StageKey skipped) {
        stages.findByTask(taskId).stream()
                .filter(s -> s.stageKey().ordinal() > skipped.ordinal())
                .filter(s -> s.status() == DevTaskStage.Status.PENDING
                        || s.status() == DevTaskStage.Status.BLOCKED
                        || s.status() == DevTaskStage.Status.FAILED)
                .findFirst()
                .ifPresent(next -> tasks.casUpdate(taskId, requireTask(taskId).version(),
                        null, null, null, null, null, next.stageKey().dbValue(), null, null, null));
    }

    // ───── 内部工具 ─────

    private DevTaskArtifact persistStageOutput(DevTask task, DevTaskStage stage, StageRunOutcome outcome,
                                               String structured) {
        String artifactType = switch (stage.stageKey()) {
            case REQUIREMENT -> DevTaskArtifact.TYPE_REQUIREMENT_SUMMARY;
            case DESIGN -> DevTaskArtifact.TYPE_DESIGN;
            case IMPLEMENTATION -> DevTaskArtifact.TYPE_CHANGE_SUMMARY;
            case TEST_PLAN -> DevTaskArtifact.TYPE_TEST_PLAN;
            case TEST_EXECUTION -> DevTaskArtifact.TYPE_TEST_EVIDENCE;
            case ACCEPTANCE -> DevTaskArtifact.TYPE_ACCEPTANCE_SUMMARY;
        };
        String resultText = outcome.resultText() == null ? "" : outcome.resultText();
        if (evidenceOverridesPass(outcome)) {
            resultText = "**系统判定：已确认用例尚未全部取得通过证据。请查看本次用例执行证据。**\n\n" + resultText;
        }
        DevTaskArtifact reviewArtifact = artifacts.insert(task.id(), stage.id(), artifactType,
                stageTitle(stage) + "（第 " + outcome.attempt() + " 次）",
                resultText, "markdown", null);
        if (structured != null && evidenceOverridesPass(outcome)) {
            ObjectNode resolved = objectMapper.valueToTree(Map.of("verdict", "fail", "reportedVerdict", "pass",
                    "summary", "已确认用例尚未全部取得通过证据"));
            try {
                var reported = objectMapper.readTree(structured);
                if (reported instanceof ObjectNode object) {
                    object.setAll(resolved);
                    resolved = object;
                }
            } catch (JacksonException ignored) {
                // 仍保留系统可确认的结构化结论。
            }
            structured = resolved.toString();
        }
        if (structured != null) {
            artifacts.insert(task.id(), stage.id(), artifactType + "_structured",
                    stageTitle(stage) + " 结构化结论（第 " + outcome.attempt() + " 次）",
                    structured, "json", null);
        }
        if (outcome.progressSummary() != null && !outcome.progressSummary().isBlank()) {
            artifacts.insert(task.id(), stage.id(), DevTaskArtifact.TYPE_PROGRESS_SUMMARY,
                    "第 " + outcome.attempt() + " 次尝试进度摘要", outcome.progressSummary(), "markdown", null);
        }
        return reviewArtifact;
    }

    private String testPlanWithAttempt(StageRunOutcome outcome) {
        String structured = outcome.structuredResultJson();
        if (structured == null) return null;
        try {
            if (objectMapper.readTree(structured) instanceof ObjectNode plan) {
                DevTaskTestTrace.parseCases(plan);
                return plan.put("attempt", outcome.attempt()).toString();
            }
            return structured;
        } catch (JacksonException malformed) {
            throw new IllegalArgumentException("测试方案结构化用例无法读取", malformed);
        }
    }

    private static String stageTitle(DevTaskStage stage) {
        return switch (stage.stageKey()) {
            case REQUIREMENT -> "需求分析";
            case DESIGN -> "技术方案";
            case IMPLEMENTATION -> "编码实现";
            case TEST_PLAN -> "测试方案";
            case TEST_EXECUTION -> "测试执行";
            case ACCEPTANCE -> "人工验收";
        };
    }

    /** 从结构化结论 JSON 里取 verdict（容错：非法 JSON 视为空）。 */
    static String extractVerdict(String structuredResultJson) {
        if (structuredResultJson == null || structuredResultJson.isBlank()) return "";
        try {
            JsonNode node = new ObjectMapper().readTree(structuredResultJson);
            return node.path("verdict").asText("");
        } catch (JacksonException malformed) {
            return "";
        }
    }

    private DevTaskEvent appendEvent(String taskId, String type, String actorType, String actorId,
                                     Map<String, Object> payload) {
        String payloadJson = toJson(payload);
        DevTaskEvent event = events.appendInCurrentWrite(taskId, type, actorType, actorId,
                payloadJson);
        publisher.publishEvent(new DevTaskEventAppended(taskId, event.seq(), event.id(), type, payloadJson));
        return event;
    }

    private String toJson(Map<String, Object> payload) {
        try {
            return objectMapper.writeValueAsString(payload);
        } catch (JacksonException e) {
            return "{}";
        }
    }

    private static String firstLine(String text) {
        if (text == null || text.isBlank()) return "";
        return text.strip().lines().findFirst().orElse("");
    }

    private static String truncate(String text, int max) {
        if (text == null) return null;
        return text.length() <= max ? text : text.substring(0, max);
    }

    private <T> T write(java.util.function.Supplier<T> operation) {
        return sqliteConfig.executeWrite(dbPath,
                () -> transaction.execute(status -> operation.get()));
    }

    /** 任务域投影事件（事务提交后发布；WS 通知器监听并推给订阅者）。 */
    public record DevTaskEventAppended(String taskId, long seq, long eventId, String type,
                                       String payloadJson) {
        public long getSeq() { return seq; }
        public String getTaskId() { return taskId; }
        public long getEventId() { return eventId; }
        public String getType() { return type; }
        public String getPayloadJson() { return payloadJson; }
    }

    /** 预留：供启动对账直接标记阶段受阻（不在此类里引入 reconciler 依赖）。 */
    @PostConstruct
    void logReady() {
        log.info("DevTaskService ready (db={})", dbPath.getFileName());
    }
}
