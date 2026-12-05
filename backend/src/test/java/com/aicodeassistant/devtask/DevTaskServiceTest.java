package com.aicodeassistant.devtask;

import com.aicodeassistant.config.database.DatabaseResolver;
import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.config.database.V031_CreateDevTaskSchema;
import com.aicodeassistant.config.database.V033_AddDevTaskTestOnly;
import com.aicodeassistant.devtask.DevTask.Kind;
import com.aicodeassistant.devtask.DevTaskApproval.Type;
import com.aicodeassistant.devtask.DevTaskStage.StageKey;
import com.aicodeassistant.devtask.DevTaskStage.Status;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;

import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CompletableFuture;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 开发任务状态机（真实 SQLite 内存外库）：
 * 创建模板 → 关联工作区 → 阶段启动/审批推进 → 测试修复循环 → 完成取消归档。
 */
@Tag("smoke")
class DevTaskServiceTest {

    @TempDir
    Path temp;
    private SqliteConfig sqlite;
    private JdbcTemplate jdbc;
    private DevTaskService service;
    private DevTaskWorkspaceService workspaces;
    private DevTaskExecutionService execution;

    @AfterEach
    void close() {
        if (sqlite != null) sqlite.destroy();
    }

    @BeforeEach
    void setUp() {
        DatabaseResolver resolver = new DatabaseResolver("", temp.toString());
        sqlite = new SqliteConfig(resolver);
        var dataSource = sqlite.getProjectDataSource(Path.of("ignored"));
        jdbc = new JdbcTemplate(dataSource);
        new V031_CreateDevTaskSchema(jdbc).execute();
        new V033_AddDevTaskTestOnly(jdbc).execute();

        ObjectMapper mapper = new ObjectMapper();
        workspaces = mock(DevTaskWorkspaceService.class);
        execution = mock(DevTaskExecutionService.class);
        var runLinks = new DevTaskRunLinkRepository(jdbc);
        service = new DevTaskService(jdbc, sqlite, resolver,
                new DataSourceTransactionManager(dataSource), mapper,
                mock(ApplicationEventPublisher.class),
                new DevTaskRepository(jdbc), new DevTaskStageRepository(jdbc),
                new DevTaskApprovalRepository(jdbc), new DevTaskEventRepository(jdbc),
                new DevTaskArtifactRepository(jdbc), runLinks,
                workspaces, execution);
        // launch 桩：记录链接行 + 返回未完成的 future（完成由测试直接调 handleStageOutcome 模拟）
        when(execution.launch(any(), any())).thenAnswer(inv -> {
            DevTaskStage st = inv.getArgument(1);
            DevTaskRunLink link = runLinks.insert(st.taskId(), st.id(), st.attemptCount(),
                    "sess-mock-" + st.id(), "run-mock-" + st.id());
            return new DevTaskExecutionService.StageExecution(link, new CompletableFuture<>());
        });
    }

    private DevTask createReadyTask() {
        DevTask task = service.createTask("修复登录超时", Kind.DEFECT, "登录 60 秒即超时", null, null,
                null, null, "tester");
        when(workspaces.associate(any(), any(), any())).thenReturn(
                new DevTaskWorkspaceService.Association("/tmp/workspace", "p1", true, "已登记"));
        return service.associateWorkspace(task.id(), "/tmp/workspace", null, "tester", null);
    }

    private StageRunOutcome successOutcome(String stageId, int attempt, String structured) {
        return new StageRunOutcome(stageId, attempt, true,
                StageRunOutcome.ExitKind.MODEL_FINISHED, "end_turn", null,
                "结论文本", structured, "进度摘要", 100, 0.01, 2);
    }

    // ───── 创建 / 关联 / 启动 ─────

    @Test
    void createTaskInitializesSixStageTemplateAndDraftStatus() {
        DevTask task = service.createTask("标题", Kind.REQUIREMENT, "需求正文", null, null, null, null, "u");
        assertThat(task.testOnly()).isFalse();
        assertThat(task.status()).isEqualTo(DevTask.Status.DRAFT);
        List<DevTaskStage> stages = service.stagesOf(task.id());
        assertThat(stages).hasSize(6);
        assertThat(stages).allSatisfy(s -> assertThat(s.status()).isEqualTo(Status.PENDING));
        assertThat(stages.get(0).stageKey()).isEqualTo(StageKey.REQUIREMENT);
        assertThat(stages.get(5).stageKey()).isEqualTo(StageKey.ACCEPTANCE);
        // 首期默认审批策略：设计/测试方案/验收人工
        assertThat(service.stagesOf(task.id()))
                .extracting(DevTaskStage::approvalPolicy)
                .containsExactly(
                        DevTaskStage.ApprovalPolicy.AUTO, DevTaskStage.ApprovalPolicy.MANUAL,
                        DevTaskStage.ApprovalPolicy.AUTO, DevTaskStage.ApprovalPolicy.MANUAL,
                        DevTaskStage.ApprovalPolicy.AUTO, DevTaskStage.ApprovalPolicy.MANUAL);
        assertThat(service.eventsAfter(task.id(), 0, 50))
                .extracting(DevTaskEvent::type).contains("task_created");
    }

    @Test
    void testOnlyUsesThreeRequiredStagesAndEnforcesReviewBeforeExecution() {
        DevTask task = service.createTask("复测登录", Kind.REQUIREMENT, "确认输入校验", "/tmp/workspace",
                null, null, null, "u", true);
        assertThat(task.testOnly()).isTrue();
        assertThat(task.currentStageKey()).isEqualTo("test_plan");
        assertThat(service.findTasks(null, null, 10)).containsExactly(task);
        List<DevTaskStage> stages = service.stagesOf(task.id());
        assertThat(stages).extracting(DevTaskStage::stageKey)
                .containsExactly(StageKey.TEST_PLAN, StageKey.TEST_EXECUTION, StageKey.ACCEPTANCE);
        assertThat(stages).allMatch(DevTaskStage::required);
        for (DevTaskStage stage : stages) {
            assertThatThrownBy(() -> service.skipStage(task.id(), stage.id(), "跳过", "u", null))
                    .isInstanceOf(DevTaskException.class)
                    .hasFieldOrPropertyWithValue("code", "DEVTASK_TEST_ONLY_STAGE_REQUIRED");
        }
        assertThatThrownBy(() -> service.retryStage(task.id(), stages.getFirst().id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_STATE_CONFLICT");
        assertThatThrownBy(() -> service.retryStage(task.id(), stages.get(1).id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_NOT_CURRENT");
        DevTaskStage plan = service.startStage(task.id(), "u");
        assertThat(plan.stageKey()).isEqualTo(StageKey.TEST_PLAN);
        service.handleStageOutcome(successOutcome(plan.id(), 1, """
                {"stage":"test_plan","verdict":"done","testCases":[]}
                """));
        assertThat(service.requireStage(plan.id()).status()).isEqualTo(Status.WAITING_APPROVAL);
        assertThatThrownBy(() -> service.startStage(task.id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STATE_CONFLICT");
        DevTaskApproval review = service.approvalsOf(task.id()).getFirst();
        service.decideApproval(task.id(), review.id(), true, null, null, "u");
        DevTaskStage execution = service.startStage(task.id(), stages.get(1).id(), "u");
        service.handleStageOutcome(successOutcome(execution.id(), 1, """
                {"stage":"test_execution","verdict":"fail"}
                """));
        assertThat(service.requireStage(execution.id()).status()).isEqualTo(Status.FAILED);
        assertThatThrownBy(() -> service.startStage(task.id(), stages.get(2).id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_NOT_CURRENT");
        assertThatThrownBy(() -> service.startStage(task.id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_STATE_CONFLICT");
        DevTaskStage retried = service.retryStage(task.id(), execution.id(), "u");
        assertThat(retried.attemptCount()).isEqualTo(2);
        service.handleStageOutcome(successOutcome(retried.id(), 2, """
                {"stage":"test_execution","verdict":"pass"}
                """));
        DevTaskStage acceptance = service.startStage(task.id(), stages.get(2).id(), "u");
        service.handleStageOutcome(successOutcome(acceptance.id(), 1, null));
        DevTaskApproval completion = service.approvalsOf(task.id()).stream()
                .filter(approval -> approval.type() == Type.COMPLETION).findFirst().orElseThrow();
        service.decideApproval(task.id(), completion.id(), true, null, null, "u");
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.COMPLETED);
    }

    @Test
    void testOnlyRejectsAutoApprovalAtCreationAndUpdate() {
        assertThatThrownBy(() -> service.createTask("只测", Kind.REQUIREMENT, null, null, null,
                DevTask.PermissionSetting.AUTO_APPROVE, null, "u", true))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_TEST_ONLY_PERMISSION_REQUIRED");
        DevTask task = service.createTask("只测", Kind.REQUIREMENT, null, null, null, null, null, "u", true);
        assertThatThrownBy(() -> service.updateTask(task.id(), null, null, null,
                DevTask.PermissionSetting.AUTO_APPROVE, null, "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_TEST_ONLY_PERMISSION_REQUIRED");
        assertThat(service.requireTask(task.id()).permissionMode()).isEqualTo(DevTask.PermissionSetting.DEFAULT);
        assertThatThrownBy(() -> service.startStage(task.id(), "u"))
                .hasFieldOrPropertyWithValue("code", "DEVTASK_WORKSPACE_REQUIRED");
    }

    @Test
    void startStageWithoutWorkspaceIsRejected() {
        DevTask task = service.createTask("标题", Kind.REQUIREMENT, null, null, null, null, null, "u");
        assertThatThrownBy(() -> service.startStage(task.id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_WORKSPACE_REQUIRED");
    }

    @Test
    void startStageRunsAndRequirementAutoPasses() {
        DevTask task = createReadyTask();
        assertThat(task.status()).isEqualTo(DevTask.Status.READY);

        DevTaskStage launched = service.startStage(task.id(), "u");
        assertThat(launched.stageKey()).isEqualTo(StageKey.REQUIREMENT);
        assertThat(launched.status()).isEqualTo(Status.RUNNING);
        assertThat(launched.attemptCount()).isEqualTo(1);
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.IN_PROGRESS);

        // 并发重复启动被拒绝
        assertThatThrownBy(() -> service.startStage(task.id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_RUNNING");

        // 执行完成（AUTO 策略 → 直接 passed，进入下一阶段）
        service.handleStageOutcome(successOutcome(launched.id(), 1, null));
        assertThat(service.requireStage(launched.id()).status()).isEqualTo(Status.PASSED);
        assertThat(service.requireTask(task.id()).currentStageKey()).isEqualTo("design");
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.IN_PROGRESS);
    }

    // ───── 人工审批流（设计阶段） ─────

    @Test
    void stageLevelStartOnlyAcceptsCurrentOpenStage() {
        DevTask task = createReadyTask();
        DevTaskStage requirement = service.stagesOf(task.id()).stream()
                .filter(s -> s.stageKey() == StageKey.REQUIREMENT).findFirst().orElseThrow();

        // 正确阶段：启动成功
        assertThat(service.startStage(task.id(), requirement.id(), "u").status())
                .isEqualTo(Status.RUNNING);
        service.handleStageOutcome(successOutcome(requirement.id(), 1, null));

        // design 现在是当前可开始阶段；启动 implementation 应被拒
        DevTaskStage implementation = service.stagesOf(task.id()).stream()
                .filter(s -> s.stageKey() == StageKey.IMPLEMENTATION).findFirst().orElseThrow();
        assertThatThrownBy(() -> service.startStage(task.id(), implementation.id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_NOT_CURRENT");

        // design 正确启动
        DevTaskStage design = service.stagesOf(task.id()).stream()
                .filter(s -> s.stageKey() == StageKey.DESIGN).findFirst().orElseThrow();
        assertThat(service.startStage(task.id(), design.id(), "u").status()).isEqualTo(Status.RUNNING);
    }

    @Test
    void designStageWaitsApprovalAndApproveAdvances() throws Exception {
        DevTask task = createReadyTask();
        passThroughRequirement(task.id());

        DevTaskStage design = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(design.id(), 1, null));
        assertThat(service.requireStage(design.id()).status()).isEqualTo(Status.WAITING_APPROVAL);
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.WAITING_APPROVAL);
        assertThat(service.approvalsOf(task.id()))
                .anySatisfy(a -> assertThat(a.type()).isEqualTo(Type.STAGE_RESULT));

        DevTaskApproval approval = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.STAGE_RESULT).findFirst().orElseThrow();
        assertReviewArtifact(approval, DevTaskArtifact.TYPE_DESIGN, 1);
        service.decideApproval(task.id(), approval.id(), true, "方案OK", null, "reviewer");
        assertThat(service.requireStage(design.id()).status()).isEqualTo(Status.PASSED);
        assertThat(service.requireTask(task.id()).currentStageKey()).isEqualTo("implementation");

        // 幂等：重复决定返回现态，不重复推进
        DevTaskApproval again = service.decideApproval(task.id(), approval.id(), true, "再点一次", null, "reviewer");
        assertThat(again.status()).isEqualTo(DevTaskApproval.Status.APPROVED);
        // stage_passed 共 2 次：requirement 自动通过 + design 审批通过；重复决定不再新增
        assertThat(service.eventsAfter(task.id(), 0, 100))
                .extracting(DevTaskEvent::type)
                .filteredOn(t -> t.equals("stage_passed")).hasSize(2);
    }

    @Test
    void rejectingDesignBlocksStageForRework() {
        DevTask task = createReadyTask();
        passThroughRequirement(task.id());
        DevTaskStage design = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(design.id(), 1, null));
        DevTaskApproval approval = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.STAGE_RESULT).findFirst().orElseThrow();

        service.decideApproval(task.id(), approval.id(), false, "方案不考虑数据迁移", null, "reviewer");
        assertThat(service.requireStage(design.id()).status()).isEqualTo(Status.BLOCKED);
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.BLOCKED);

        // 驳回后可重试本阶段
        DevTaskStage retry = service.retryStage(task.id(), design.id(), "reviewer");
        assertThat(retry.status()).isEqualTo(Status.RUNNING);
        assertThat(retry.attemptCount()).isEqualTo(2);
    }

    // ───── 测试修复循环（跨 Run 计数） ─────

    @Test
    void testExecutionRepairLoopCountsAcrossRunsAndEscalatesToHuman() throws Exception {
        DevTask task = createReadyTask();
        passThroughRequirement(task.id());
        passThroughDesign(task.id());
        passThroughImplementation(task.id());
        passThroughTestPlan(task.id());

        String failJson = "{\"stage\":\"test_execution\",\"verdict\":\"fail\",\"summary\":\"2 个用例失败\"}";

        // 第 1、2 轮失败 → failed（可重试）
        DevTaskStage te = service.startStage(task.id(), "u");
        assertThat(te.stageKey()).isEqualTo(StageKey.TEST_EXECUTION);
        service.handleStageOutcome(successOutcome(te.id(), 1, failJson));
        assertThat(service.requireStage(te.id()).status()).isEqualTo(Status.FAILED);
        assertThat(service.requireStage(te.id()).repairRound()).isEqualTo(1);

        service.retryStage(task.id(), te.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 2, failJson));
        assertThat(service.requireStage(te.id()).repairRound()).isEqualTo(2);

        // 第 3 轮（达到上限）→ waiting_approval + REPAIR_LIMIT 审批
        service.retryStage(task.id(), te.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 3, failJson));
        assertThat(service.requireStage(te.id()).status()).isEqualTo(Status.WAITING_APPROVAL);
        assertThat(service.approvalsOf(task.id()))
                .anySatisfy(a -> assertThat(a.type()).isEqualTo(Type.REPAIR_LIMIT));

        // 轮数耗尽后直接 retry 被拒
        assertThatThrownBy(() -> service.retryStage(task.id(), te.id(), "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_REPAIR_LIMIT");

        // 人工确认接受遗留失败 → TEST_EXCEPTION + COMPLETION 审批 → 任务完成
        DevTaskApproval repair = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.REPAIR_LIMIT).findFirst().orElseThrow();
        assertReviewArtifact(repair, DevTaskArtifact.TYPE_TEST_EVIDENCE, 3);
        service.decideApproval(task.id(), repair.id(), true, "遗留失败与本次改动无关", null, "reviewer");
        DevTaskApproval completion = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.COMPLETION && a.pending()).findFirst().orElseThrow();
        assertThat(new ObjectMapper().readTree(completion.payloadJson()).has("reviewArtifactId")).isFalse();
        service.decideApproval(task.id(), completion.id(), true, "接受例外并完成", null, "reviewer");
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.COMPLETED);
        assertThat(service.requireStage(te.id()).status()).isEqualTo(Status.FAILED);
        assertThat(service.requireStage(completion.stageId()).status()).isEqualTo(Status.PENDING);
    }

    @Test
    void observedCaseEvidenceOverridesModelPassAndPersistsRetryHistory() throws Exception {
        DevTask task = createReadyTask();
        passAllBeforeTestExecution(task.id());
        DevTaskStage stage = service.startStage(task.id(), "u");
        String reportedPass = "{\"stage\":\"test_execution\",\"verdict\":\"pass\"}";
        var failed = new DevTaskTestTrace(1, 1, List.of(new DevTaskTestTrace.CaseEvidence(
                "TC-1", "登录支持重试", "npm test", 0, "failed", 1, "退出码不符合预期")));
        service.handleStageOutcome(new StageRunOutcome(stage.id(), 1, true,
                StageRunOutcome.ExitKind.MODEL_FINISHED, "end_turn", null, "模型称通过",
                reportedPass, "进度", 0, 0, 1, failed));
        assertThat(service.requireStage(stage.id()).status()).isEqualTo(Status.FAILED);
        assertThat(service.requireStage(stage.id()).repairRound()).isEqualTo(1);
        var artifacts = new DevTaskArtifactRepository(jdbc);
        var structured = artifacts.findLatestByType(task.id(), "test_evidence_structured").orElseThrow();
        assertThat(new ObjectMapper().readTree(structured.content()).path("verdict").asText()).isEqualTo("fail");

        service.retryStage(task.id(), stage.id(), "u");
        var passed = new DevTaskTestTrace(1, 2, List.of(new DevTaskTestTrace.CaseEvidence(
                "TC-1", "登录支持重试", "npm test", 0, "passed", 0, "实际退出码符合预期")));
        service.handleStageOutcome(new StageRunOutcome(stage.id(), 2, true,
                StageRunOutcome.ExitKind.MODEL_FINISHED, "end_turn", null, "测试通过",
                reportedPass, "进度", 0, 0, 1, passed));
        assertThat(service.requireStage(stage.id()).status()).isEqualTo(Status.PASSED);
        assertThat(service.requireStage(stage.id()).repairRound()).isEqualTo(1);
        var traces = artifacts.findByTask(task.id()).stream()
                .filter(item -> DevTaskArtifact.TYPE_TEST_CASE_TRACE.equals(item.artifactType())).toList();
        assertThat(traces).hasSize(2);
        var mapper = new ObjectMapper();
        assertThat(mapper.readTree(traces.get(0).content()).path("attempt").asInt()).isEqualTo(2);
        assertThat(mapper.readTree(traces.get(1).content()).path("cases").get(0).path("id").asText())
                .isEqualTo("TC-1");
    }

    @Test
    void structuredPlanPersistsServerSideAttemptAndInvalidCasesAreBlocked() throws Exception {
        DevTask task = createReadyTask();
        passThroughRequirement(task.id());
        passThroughDesign(task.id());
        passThroughImplementation(task.id());
        DevTaskStage plan = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(plan.id(), 1, "{\"testCases\":\"任意文本\"}"));
        assertThat(service.requireStage(plan.id()).status()).isEqualTo(Status.BLOCKED);

        service.retryStage(task.id(), plan.id(), "u");
        service.handleStageOutcome(successOutcome(plan.id(), 2, """
                {"stage":"test_plan","attempt":44,"testCases":[
                  {"id":"TC-1","rule":"登录支持重试","command":"npm test","expectedExitCode":0}
                ]}
                """));
        assertThat(service.requireStage(plan.id()).status()).isEqualTo(Status.WAITING_APPROVAL);
        var artifact = new DevTaskArtifactRepository(jdbc)
                .findLatestByType(task.id(), "test_plan_structured").orElseThrow();
        var stored = new ObjectMapper().readTree(artifact.content());
        assertThat(stored.path("attempt").asInt()).isEqualTo(2);
        assertThat(DevTaskTestTrace.parseCases(stored)).hasSize(1);
    }

    @Test
    void repairLimitRejectGrantsOneMoreRound() {
        DevTask task = createReadyTask();
        passAllBeforeTestExecution(task.id());
        String failJson = "{\"stage\":\"test_execution\",\"verdict\":\"fail\"}";

        DevTaskStage te = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 1, failJson));
        service.retryStage(task.id(), te.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 2, failJson));
        service.retryStage(task.id(), te.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 3, failJson));

        DevTaskApproval repair = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.REPAIR_LIMIT).findFirst().orElseThrow();
        service.decideApproval(task.id(), repair.id(), false, "再修一轮", null, "reviewer");
        // 驳回 = 人工授权追加一轮：repair_round 减 1，阶段转 failed 可重试
        assertThat(service.requireStage(te.id()).repairRound()).isEqualTo(2);
        assertThat(service.requireStage(te.id()).status()).isEqualTo(Status.FAILED);
        service.retryStage(task.id(), te.id(), "u");
        assertThat(service.requireStage(te.id()).status()).isEqualTo(Status.RUNNING);
    }

    @Test
    void passingTestsCompleteThroughAcceptanceApproval() throws Exception {
        DevTask task = createReadyTask();
        passAllBeforeTestExecution(task.id());
        String passJson = "{\"stage\":\"test_execution\",\"verdict\":\"pass\",\"summary\":\"全部通过\"}";

        DevTaskStage te = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 1, passJson));
        assertThat(service.requireStage(te.id()).status()).isEqualTo(Status.PASSED);
        assertThat(service.requireTask(task.id()).currentStageKey()).isEqualTo("acceptance");

        // 验收（AUTO 策略不可能：验收恒为 MANUAL）→ waiting_approval + COMPLETION
        service.startStage(task.id(), "u");
        DevTaskStage acceptance = service.stagesOf(task.id()).stream()
                .filter(s -> s.stageKey() == StageKey.ACCEPTANCE).findFirst().orElseThrow();
        service.handleStageOutcome(successOutcome(acceptance.id(), 1, null));
        DevTaskApproval completion = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.COMPLETION && a.pending()).findFirst().orElseThrow();
        assertReviewArtifact(completion, DevTaskArtifact.TYPE_ACCEPTANCE_SUMMARY, 1);
        assertThat(service.requireStage(acceptance.id()).status()).isEqualTo(Status.WAITING_APPROVAL);
        long beforeDecision = service.latestEventSeq(task.id());
        DevTaskApproval approved = service.decideApproval(task.id(), completion.id(), true, null,
                completion.version(), "reviewer");
        assertThat(approved.status()).isEqualTo(DevTaskApproval.Status.APPROVED);
        assertThat(service.requireStage(acceptance.id()).status()).isEqualTo(Status.PASSED);
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.COMPLETED);
        assertThat(service.requireTask(task.id()).completedAt()).isNotNull();
        assertThat(service.decideApproval(task.id(), completion.id(), true, null, null, "reviewer"))
                .isEqualTo(approved);
        assertThat(service.eventsAfter(task.id(), beforeDecision, 10))
                .extracting(DevTaskEvent::type).containsExactly("approval_decided", "stage_passed", "task_completed");
    }

    private void assertReviewArtifact(DevTaskApproval approval, String artifactType, int attempt) throws Exception {
        String artifactId = new ObjectMapper().readTree(approval.payloadJson()).path("reviewArtifactId").asText();
        DevTaskArtifact artifact = new DevTaskArtifactRepository(jdbc).findById(artifactId).orElseThrow();
        assertThat(artifact.taskId()).isEqualTo(approval.taskId());
        assertThat(artifact.stageId()).isEqualTo(approval.stageId());
        assertThat(artifact.artifactType()).isEqualTo(artifactType);
        assertThat(artifact.title()).endsWith("（第 " + attempt + " 次）");
    }

    @Test
    void completionConflictRollsBackApprovalStageAndEvents() {
        DevTask task = createReadyTask();
        passAllBeforeTestExecution(task.id());
        DevTaskStage tests = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(tests.id(), 1, "{\"verdict\":\"pass\"}"));
        DevTaskStage acceptance = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(acceptance.id(), 1, null));
        DevTaskApproval completion = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.COMPLETION && a.pending()).findFirst().orElseThrow();
        long beforeDecision = service.latestEventSeq(task.id());
        jdbc.execute("""
                CREATE TRIGGER simulate_completion_cas_conflict BEFORE UPDATE ON dev_tasks
                WHEN NEW.status = 'completed'
                BEGIN SELECT RAISE(IGNORE); END
                """);

        assertThatThrownBy(() -> service.decideApproval(task.id(), completion.id(), true, null,
                completion.version(), "reviewer"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_VERSION_CONFLICT");

        assertThat(service.approvalsOf(task.id())).contains(completion);
        assertThat(service.requireStage(acceptance.id()).status()).isEqualTo(Status.WAITING_APPROVAL);
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.WAITING_APPROVAL);
        assertThat(service.eventsAfter(task.id(), beforeDecision, 10)).isEmpty();
    }

    // ───── 跳过 / 发言 / 取消 / 归档 ─────

    @Test
    void skipRequiresReasonAndRecordsAudit() {
        DevTask task = createReadyTask();
        DevTaskStage requirement = service.stagesOf(task.id()).stream()
                .filter(s -> s.stageKey() == StageKey.REQUIREMENT).findFirst().orElseThrow();

        assertThatThrownBy(() -> service.skipStage(task.id(), requirement.id(), "  ", "u", null))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_SKIP_REASON_REQUIRED");

        service.skipStage(task.id(), requirement.id(), "需求已口头确认", "u", null);
        assertThat(service.requireStage(requirement.id()).status()).isEqualTo(Status.SKIPPED);
        assertThat(service.eventsAfter(task.id(), 0, 50))
                .extracting(DevTaskEvent::type).contains("stage_skipped");
        assertThat(service.requireTask(task.id()).currentStageKey()).isEqualTo("design");
    }

    @Test
    void userMessageRejectedWhileStageRunning() {
        DevTask task = createReadyTask();
        service.startStage(task.id(), "u");
        assertThatThrownBy(() -> service.addUserMessage(task.id(), "补充一下", "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_RUNNING");
    }

    @Test
    void userMessageAcceptedWithoutActiveRun() {
        DevTask task = createReadyTask();
        DevTaskEvent event = service.addUserMessage(task.id(), "补充：必须兼容旧版本", "u");
        assertThat(event.type()).isEqualTo("user_message");
        assertThat(event.payloadJson()).contains("兼容旧版本");
    }

    @Test
    void cancelTaskBlocksRunningStageAndCancelsApprovals() {
        DevTask task = createReadyTask();
        service.startStage(task.id(), "u");
        service.cancelTask(task.id(), "u");
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.CANCELLED);
        assertThat(service.stagesOf(task.id()))
                .filteredOn(s -> s.status() == Status.RUNNING).isEmpty();
        assertThatThrownBy(() -> service.addUserMessage(task.id(), "后续", "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_TERMINAL");
    }

    @Test
    void archiveRejectedWhileStageRunning() {
        DevTask task = createReadyTask();
        service.startStage(task.id(), "u");
        assertThatThrownBy(() -> service.archiveTask(task.id(), null))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_RUNNING");
    }

    // ───── 2026-11-29 审计修复回归 ─────

    @Test
    void patchPartialUpdateDoesNotThrowAndPersistsTitle() {
        // 回归：List.of 对 null 元素抛 NPE，部分更新必失败；title 从不落库
        DevTask task = createReadyTask();
        DevTask updated = service.updateTask(task.id(), null, "  修复登录超时（新）  ", null, null, null, "u");
        assertThat(updated.title()).isEqualTo("修复登录超时（新）");
        assertThat(service.requireTask(task.id()).title()).isEqualTo("修复登录超时（新）");
        // 再验证 requirement 单字段部分更新（title 传 null 不得 NPE，且不改 title）
        DevTask updated2 = service.updateTask(task.id(), updated.version(), null, "新需求正文", null, null, "u");
        assertThat(updated2.requirement()).isEqualTo("新需求正文");
        assertThat(updated2.title()).isEqualTo("修复登录超时（新）");
        assertThat(service.eventsAfter(task.id(), 0, 50))
                .extracting(DevTaskEvent::type).contains("task_updated");
    }

    @Test
    void patchRejectsInvalidRepairRounds() {
        DevTask task = createReadyTask();
        assertThatThrownBy(() -> service.updateTask(task.id(), null, null, null, null, 11, "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_REPAIR_ROUNDS_INVALID");
        assertThatThrownBy(() -> service.updateTask(task.id(), null, null, null, null, -1, "u"))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_REPAIR_ROUNDS_INVALID");
    }

    @Test
    void staleAttemptOutcomeIsIgnoredAndCurrentAttemptAdvances() {
        DevTask task = createReadyTask();
        DevTaskStage stage = service.startStage(task.id(), "u");
        assertThat(stage.attemptCount()).isEqualTo(1);
        // 旧 attempt（取消后重试窗口）的迟到结果不得推进阶段
        service.handleStageOutcome(successOutcome(stage.id(), 2, null));
        assertThat(service.requireStage(stage.id()).status()).isEqualTo(Status.RUNNING);
        // 当前 attempt 的结果正常推进
        service.handleStageOutcome(successOutcome(stage.id(), 1, null));
        assertThat(service.requireStage(stage.id()).status()).isEqualTo(Status.PASSED);
    }

    @Test
    void missingVerdictIsTreatedAsFailNotPass() {
        // 回归：verdict 缺失/坏 JSON 原实现按「非 fail」放行 → 测试阶段假绿
        DevTask task = createReadyTask();
        passAllBeforeTestExecution(task.id());
        DevTaskStage te = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 1, null)); // 无结构化结论
        assertThat(service.requireStage(te.id()).status()).isEqualTo(Status.FAILED);
        assertThat(service.requireStage(te.id()).repairRound()).isEqualTo(1);
        // 坏 JSON 同样按 fail
        service.retryStage(task.id(), te.id(), "u");
        service.handleStageOutcome(successOutcome(te.id(), 2, "{broken json"));
        assertThat(service.requireStage(te.id()).repairRound()).isEqualTo(2);
    }

    @Test
    void skippingTestExecutionStillForcesCompletionApprovalWhenAcceptanceSkipped() {
        // 回归：跳过测试 + 跳过验收不得绕过完成人工确认
        DevTask task = createReadyTask();
        service.skipStage(task.id(),
                service.stagesOf(task.id()).stream()
                        .filter(st -> st.stageKey() == StageKey.TEST_EXECUTION).findFirst().orElseThrow().id(),
                "回归风险低，本轮不执行", "u", null);
        DevTaskStage acceptance = service.skipStage(task.id(),
                service.stagesOf(task.id()).stream()
                        .filter(st -> st.stageKey() == StageKey.ACCEPTANCE).findFirst().orElseThrow().id(),
                "无测试执行，人工验收无对象", "u", null);
        DevTaskApproval completion = service.approvalsOf(task.id()).stream()
                .filter(a -> a.type() == Type.COMPLETION && a.pending()).findFirst().orElseThrow();
        service.decideApproval(task.id(), completion.id(), true, "确认跳过测试和验收", null, "reviewer");
        assertThat(service.requireTask(task.id()).status()).isEqualTo(DevTask.Status.COMPLETED);
        assertThat(service.requireStage(acceptance.id()).status()).isEqualTo(Status.SKIPPED);
    }

    @Test
    void associateWorkspaceRejectedWhileStageRunningOrApprovalPending() {
        DevTask task = createReadyTask();
        DevTaskStage requirement = service.startStage(task.id(), "u");
        assertThatThrownBy(() -> service.associateWorkspace(task.id(), "/tmp/other", null, "u", null))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_STAGE_RUNNING");
        // 回到可推进态后制造待审批：设计阶段 MANUAL → waiting_approval
        service.handleStageOutcome(successOutcome(requirement.id(), 1, null));
        DevTaskStage design = service.startStage(task.id(), "u");
        service.handleStageOutcome(successOutcome(design.id(), 1, null));
        assertThatThrownBy(() -> service.associateWorkspace(task.id(), "/tmp/other", null, "u", null))
                .isInstanceOf(DevTaskException.class)
                .hasFieldOrPropertyWithValue("code", "DEVTASK_APPROVAL_PENDING");
    }

    // ───── 快进夹具 ─────

    private void passThroughRequirement(String taskId) {
        DevTaskStage stage = service.startStage(taskId, "fixture");
        service.handleStageOutcome(successOutcome(stage.id(), 1, null));
    }

    private void passThroughDesign(String taskId) {
        DevTaskStage stage = service.startStage(taskId, "fixture");
        service.handleStageOutcome(successOutcome(stage.id(), 1, null));
        DevTaskApproval approval = service.approvalsOf(taskId).stream()
                .filter(a -> a.type() == Type.STAGE_RESULT && a.pending()).findFirst().orElseThrow();
        service.decideApproval(taskId, approval.id(), true, null, null, "fixture");
    }

    private void passThroughImplementation(String taskId) {
        DevTaskStage stage = service.startStage(taskId, "fixture");
        service.handleStageOutcome(successOutcome(stage.id(), 1, null));
    }

    private void passThroughTestPlan(String taskId) {
        DevTaskStage stage = service.startStage(taskId, "fixture");
        service.handleStageOutcome(successOutcome(stage.id(), 1, null));
        DevTaskApproval approval = service.approvalsOf(taskId).stream()
                .filter(a -> a.type() == Type.STAGE_RESULT && a.pending()).findFirst().orElseThrow();
        service.decideApproval(taskId, approval.id(), true, null, null, "fixture");
    }

    private void passAllBeforeTestExecution(String taskId) {
        passThroughRequirement(taskId);
        passThroughDesign(taskId);
        passThroughImplementation(taskId);
        passThroughTestPlan(taskId);
    }
}
