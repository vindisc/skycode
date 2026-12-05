package com.aicodeassistant.devtask;

import com.aicodeassistant.config.database.DatabaseResolver;
import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.config.database.V002_InitProjectSchema;
import com.aicodeassistant.config.database.V014_RebuildRunV2Schema;
import com.aicodeassistant.config.database.V031_CreateDevTaskSchema;
import com.aicodeassistant.config.database.V033_AddDevTaskTestOnly;
import com.aicodeassistant.devtask.DevTaskStage.Status;
import com.aicodeassistant.run.RunExecutionRegistry;
import com.aicodeassistant.run.RunEnvelopeRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;

import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 启动/周期对账：Run 已被标记 interrupted 后，running 的阶段转 blocked、
 * 保存恢复说明与进度摘要、任务转 blocked；活动执行线程存在时不误杀。
 */
@Tag("smoke")
class DevTaskReconcilerTest {

    @TempDir
    Path temp;
    private SqliteConfig sqlite;
    private JdbcTemplate jdbc;
    private DevTaskReconciler reconciler;
    private RunExecutionRegistry registry;
    private DevTaskRepository tasks;
    private DevTaskStageRepository stages;
    private DevTaskRunLinkRepository runLinks;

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
        new V002_InitProjectSchema(jdbc).execute();
        // V014 会清理三张旧表；按 QueryEnginePromptHashIntegrationTest 先例建最小桩表
        jdbc.execute("CREATE TABLE agent_checkpoints(id TEXT PRIMARY KEY)");
        jdbc.execute("CREATE TABLE artifact_entries(id TEXT PRIMARY KEY)");
        jdbc.execute("CREATE TABLE artifact_manifests(id TEXT PRIMARY KEY)");
        new V014_RebuildRunV2Schema(jdbc).execute();
        new V031_CreateDevTaskSchema(jdbc).execute();
        new V033_AddDevTaskTestOnly(jdbc).execute();

        tasks = new DevTaskRepository(jdbc);
        stages = new DevTaskStageRepository(jdbc);
        runLinks = new DevTaskRunLinkRepository(jdbc);
        registry = mock(RunExecutionRegistry.class);
        reconciler = new DevTaskReconciler(jdbc, sqlite, resolver,
                new DataSourceTransactionManager(dataSource),
                new RunEnvelopeRepository(jdbc), stages, tasks, runLinks,
                new DevTaskEventRepository(jdbc), new DevTaskArtifactRepository(jdbc), registry);
    }

    @Test
    void startupReconcilesStaleStageToBlockedWithRecoveryNotes() {
        DevTask task = tasks.insert(new DevTask("t-rec", "重启恢复用例",
                DevTask.Kind.DEFECT, null, DevTask.Status.IN_PROGRESS, "/tmp/ws", "p1", true,
                DevTask.PermissionSetting.DEFAULT, 3, "test_execution", false, 3, "u",
                Instant.now(), Instant.now(), null, null, false));
        stages.insertTemplate(task.id(), java.util.Map.of());
        DevTaskStage stage = stages.findByTaskAndKey(task.id(), DevTaskStage.StageKey.TEST_EXECUTION)
                .orElseThrow();
        stages.casTransition(stage.id(), stage.version(), stage.status().dbValue(),
                Status.RUNNING.dbValue(), null, null, "run-1", "devtask-session", 1, 0, 3);
        runLinks.insert(task.id(), stage.id(), 1, "devtask-session", "run-1");
        // RunControlService 启动对账已把该 Run 置 interrupted
        jdbc.update("""
                INSERT INTO sessions (id, model, working_dir, status, created_at, updated_at)
                VALUES ('devtask-session', 'devtask', '/tmp/ws', 'closed',
                        '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')
                """);
        jdbc.update("""
                INSERT INTO run_envelopes (id, session_id, parent_run_id, status, version, agent_type,
                    model, started_at, total_tokens, total_cost_usd, tool_call_count, turn_count,
                    verification_status, created_at, updated_at, terminal_at, exit_reason)
                VALUES ('run-1','devtask-session',NULL,'interrupted',1,'query','m',
                        '2026-11-28T00:00:00Z',0,0,0,0,'not_requested',
                        '2026-11-28T00:00:00Z','2026-11-28T00:01:00Z','2026-11-28T00:01:00Z','service_restart')
                """);

        when(registry.activeRunForSession("devtask-session")).thenReturn(Optional.empty());
        reconciler.reconcileOnStartup();

        DevTaskStage after = stages.findById(stage.id()).orElseThrow();
        assertThat(after.status()).isEqualTo(Status.BLOCKED);
        assertThat(runLinks.findById(runLinks.findByStage(stage.id()).getFirst().id()).orElseThrow().status())
                .isEqualTo(DevTaskRunLink.Status.INTERRUPTED);
        assertThat(tasks.findById(task.id()).orElseThrow().status()).isEqualTo(DevTask.Status.BLOCKED);
        List<DevTaskEvent> events = new DevTaskEventRepository(jdbc).listAfter(task.id(), 0, 50);
        assertThat(events).extracting(DevTaskEvent::type).contains("stage_reconciled");
        assertThat(new DevTaskArtifactRepository(jdbc)
                .findLatestByType(task.id(), DevTaskArtifact.TYPE_PROGRESS_SUMMARY)).isPresent();

        // 幂等：再次对账不产生新事件
        reconciler.reconcilePeriodically();
        assertThat(new DevTaskEventRepository(jdbc).listAfter(task.id(), 0, 50))
                .extracting(DevTaskEvent::type)
                .filteredOn("stage_reconciled"::equals).hasSize(1);
    }

    @Test
    void missingRunEnvelopeRowIsReconciledAsCancelledAndDoesNotBlockOtherLinks() {
        // 链接 A：launch 事务已提交但 run_envelopes 行尚未创建（崩溃窗口）→ 按 CANCELLED 归位
        DevTask taskA = tasks.insert(new DevTask("t-orphan", "孤儿链接用例",
                DevTask.Kind.REQUIREMENT, null, DevTask.Status.IN_PROGRESS, "/tmp/ws", null, false,
                DevTask.PermissionSetting.DEFAULT, 3, "requirement", false, 3, "u",
                Instant.now(), Instant.now(), null, null, false));
        stages.insertTemplate(taskA.id(), java.util.Map.of());
        DevTaskStage stageA = stages.findByTaskAndKey(taskA.id(), DevTaskStage.StageKey.REQUIREMENT)
                .orElseThrow();
        stages.casTransition(stageA.id(), stageA.version(), stageA.status().dbValue(),
                Status.RUNNING.dbValue(), null, null, "run-orphan", "devtask-orphan", 1, 0, 1);
        runLinks.insert(taskA.id(), stageA.id(), 1, "devtask-orphan", "devtask-orphan");
        // 不插 sessions / run_envelopes 行：正是对账要兜底的悬垂引用形态

        // 链接 B：正常 stale 链接，验证坏链接不阻塞其余恢复
        DevTask taskB = tasks.insert(new DevTask("t-normal", "正常链接用例",
                DevTask.Kind.REQUIREMENT, null, DevTask.Status.IN_PROGRESS, "/tmp/ws", null, false,
                DevTask.PermissionSetting.DEFAULT, 3, "requirement", false, 3, "u",
                Instant.now(), Instant.now(), null, null, false));
        stages.insertTemplate(taskB.id(), java.util.Map.of());
        DevTaskStage stageB = stages.findByTaskAndKey(taskB.id(), DevTaskStage.StageKey.REQUIREMENT)
                .orElseThrow();
        stages.casTransition(stageB.id(), stageB.version(), stageB.status().dbValue(),
                Status.RUNNING.dbValue(), null, null, "run-normal", "devtask-normal", 1, 0, 1);
        runLinks.insert(taskB.id(), stageB.id(), 1, "devtask-normal", "run-normal");
        jdbc.update("""
                INSERT INTO sessions (id, model, working_dir, status, created_at, updated_at)
                VALUES ('devtask-normal', 'devtask', '/tmp/ws', 'closed',
                        '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')
                """);
        jdbc.update("""
                INSERT INTO run_envelopes (id, session_id, parent_run_id, status, version, agent_type,
                    model, started_at, total_tokens, total_cost_usd, tool_call_count, turn_count,
                    verification_status, created_at, updated_at, terminal_at, exit_reason)
                VALUES ('run-normal','devtask-normal',NULL,'interrupted',1,'query','m',
                        '2026-11-28T00:00:00Z',0,0,0,0,'not_requested',
                        '2026-11-28T00:00:00Z','2026-11-28T00:01:00Z','2026-11-28T00:01:00Z','service_restart')
                """);
        when(registry.activeRunForSession("devtask-orphan")).thenReturn(Optional.empty());
        when(registry.activeRunForSession("devtask-normal")).thenReturn(Optional.empty());

        // 不抛异常：坏链接被就地归位，不拖垮启动恢复
        reconciler.reconcileOnStartup();

        assertThat(runLinks.findRunning()).isEmpty();
        assertThat(runLinks.findByStage(stageA.id()).getFirst().status())
                .isEqualTo(DevTaskRunLink.Status.CANCELLED);
        assertThat(stages.findById(stageA.id()).orElseThrow().status()).isEqualTo(Status.BLOCKED);
        assertThat(tasks.findById(taskA.id()).orElseThrow().status()).isEqualTo(DevTask.Status.BLOCKED);

        assertThat(runLinks.findByStage(stageB.id()).getFirst().status())
                .isEqualTo(DevTaskRunLink.Status.INTERRUPTED);
        assertThat(stages.findById(stageB.id()).orElseThrow().status()).isEqualTo(Status.BLOCKED);
    }

    @Test
    void activeExecutionThreadIsNotInterrupted() {
        DevTask task = tasks.insert(new DevTask("t-live", "活动执行用例",
                DevTask.Kind.REQUIREMENT, null, DevTask.Status.IN_PROGRESS, "/tmp/ws", null, false,
                DevTask.PermissionSetting.DEFAULT, 3, "requirement", false, 3, "u",
                Instant.now(), Instant.now(), null, null, false));
        stages.insertTemplate(task.id(), java.util.Map.of());
        DevTaskStage stage = stages.findByTaskAndKey(task.id(), DevTaskStage.StageKey.REQUIREMENT)
                .orElseThrow();
        stages.casTransition(stage.id(), stage.version(), stage.status().dbValue(),
                Status.RUNNING.dbValue(), null, null, "run-live", "devtask-live", 1, 0, 1);
        runLinks.insert(task.id(), stage.id(), 1, "devtask-live", "run-live");
        jdbc.update("""
                INSERT INTO sessions (id, model, working_dir, status, created_at, updated_at)
                VALUES ('devtask-live', 'devtask', '/tmp/ws', 'active',
                        '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')
                """);
        jdbc.update("""
                INSERT INTO run_envelopes (id, session_id, parent_run_id, status, version, agent_type,
                    model, started_at, total_tokens, total_cost_usd, tool_call_count, turn_count,
                    verification_status, created_at, updated_at)
                VALUES ('run-live','devtask-live',NULL,'running',1,'query','m',
                        '2026-11-28T00:00:00Z',0,0,0,0,'not_requested',
                        '2026-11-28T00:00:00Z','2026-11-28T00:00:00Z')
                """);

        when(registry.activeRunForSession("devtask-live")).thenReturn(Optional.of("run-live"));
        reconciler.reconcilePeriodically();

        assertThat(stages.findById(stage.id()).orElseThrow().status()).isEqualTo(Status.RUNNING);
        assertThat(tasks.findById(task.id()).orElseThrow().status()).isEqualTo(DevTask.Status.IN_PROGRESS);
    }
}
