package com.aicodeassistant.devtask;

import com.aicodeassistant.config.database.DatabaseResolver;
import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.devtask.DevTaskStage.Status;
import com.aicodeassistant.run.RunEnvelope;
import com.aicodeassistant.run.RunEnvelopeRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.DependsOn;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.file.Path;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 开发任务对账：以 Run 持久状态为准，不依赖 Bean 初始化顺序，也不尝试从内存续跑。
 * <p>
 * - 启动后（RunControlService 已把活动 Run 置 interrupted）把仍在 running 的阶段链接
 *   归位：对应阶段转 blocked、保存恢复说明与进度摘要占位，任务转 blocked；
 * - 周期补偿漏投影：链接已终态但阶段仍 running（适配器在「Run 结束→阶段写入」之间崩溃）。
 */
@Component
@DependsOn({"migrationRunner", "runControlService"})
public class DevTaskReconciler {

    private static final Logger log = LoggerFactory.getLogger(DevTaskReconciler.class);

    private final JdbcTemplate jdbc;
    private final SqliteConfig sqliteConfig;
    private final Path dbPath;
    private final TransactionTemplate transaction;
    private final RunEnvelopeRepository runEnvelopes;
    private final DevTaskStageRepository stages;
    private final DevTaskRepository tasks;
    private final DevTaskRunLinkRepository runLinks;
    private final DevTaskEventRepository events;
    private final DevTaskArtifactRepository artifacts;
    private final com.aicodeassistant.run.RunExecutionRegistry runExecutions;

    public DevTaskReconciler(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc,
                             SqliteConfig sqliteConfig, DatabaseResolver resolver,
                             @Qualifier("projectTransactionManager") PlatformTransactionManager txManager,
                             RunEnvelopeRepository runEnvelopes, DevTaskStageRepository stages,
                             DevTaskRepository tasks, DevTaskRunLinkRepository runLinks,
                             DevTaskEventRepository events, DevTaskArtifactRepository artifacts,
                             com.aicodeassistant.run.RunExecutionRegistry runExecutions) {
        this.jdbc = jdbc;
        this.sqliteConfig = sqliteConfig;
        this.dbPath = resolver.getProjectDbPath(Path.of(System.getProperty("user.dir")));
        this.transaction = new TransactionTemplate(txManager);
        this.runEnvelopes = runEnvelopes;
        this.stages = stages;
        this.tasks = tasks;
        this.runLinks = runLinks;
        this.events = events;
        this.artifacts = artifacts;
        this.runExecutions = runExecutions;
    }

    /** ApplicationReadyEvent 触发：此时 RunControlService 的 @PostConstruct 中断已完成。 */
    @EventListener(ApplicationReadyEvent.class)
    public void reconcileOnStartup() {
        List<DevTaskRunLink> stale = runLinks.findRunning();
        if (stale.isEmpty()) return;
        log.warn("DevTask reconciler: {} running run-link(s) found after restart", stale.size());
        for (DevTaskRunLink link : stale) {
            // 单条坏链接（如 run 行缺失）不阻塞其余链接的恢复
            try {
                reconcileLink(link, "service_restart");
            } catch (Exception e) {
                log.warn("DevTask startup reconcile failed for link {}: {}", link.id(), e.getMessage());
            }
        }
    }

    /** 周期对账：补偿「Run 已终态但阶段仍 running」的漏投影。 */
    @Scheduled(fixedDelay = 60_000, initialDelay = 90_000)
    public void reconcilePeriodically() {
        for (DevTaskRunLink link : runLinks.findRunning()) {
            try {
                reconcileLink(link, "periodic_check");
            } catch (Exception e) {
                log.warn("DevTask periodic reconcile failed for link {}: {}", link.id(), e.getMessage());
            }
        }
    }

    private void reconcileLink(DevTaskRunLink link, String source) {
        write(() -> {
            DevTaskRunLink fresh = runLinks.findById(link.id()).orElse(null);
            if (fresh == null || fresh.status() != DevTaskRunLink.Status.RUNNING) return null;
            DevTaskStage stage = stages.findById(fresh.stageId()).orElse(null);
            if (stage == null || stage.status() != Status.RUNNING) {
                runLinks.markFinished(fresh.id(), DevTaskRunLink.Status.CANCELLED);
                return null;
            }
            DevTask task = tasks.findById(fresh.taskId()).orElse(null);
            if (task == null || task.status().terminal()) return null;

            // 执行线程仍在跑（RunExecutionRegistry 有活动注册）时不误杀；重启后注册表为空
            if (runExecutions.activeRunForSession(fresh.sessionId()).isPresent()) return null;

            // 以 Run 持久状态为准（启动对账后活动 Run 已被置 interrupted）；
            // run 行可能尚未创建（launch 与 execute 之间崩溃），缺失按 CANCELLED 归位
            String runStatus = jdbc.queryForList(
                    "SELECT status FROM run_envelopes WHERE id = ?", String.class, fresh.runId())
                    .stream().findFirst().orElse(null);
            DevTaskRunLink.Status linkStatus = mapRunStatus(runStatus);
            runLinks.markFinished(fresh.id(), linkStatus);

            int updated = stages.casTransition(stage.id(), stage.version(),
                    Status.RUNNING.dbValue(), Status.BLOCKED.dbValue(),
                    null, "服务重启/对账中断：" + source, null, null, 0, 0, null);
            if (updated != 1) return null;

            DevTaskEvent recovery = events.appendInCurrentWrite(task.id(), "stage_reconciled",
                    DevTaskEvent.ACTOR_SYSTEM, null, toJson(Map.of(
                            "stageId", stage.id(),
                            "stageKey", stage.stageKey().dbValue(),
                            "source", source,
                            "runStatus", String.valueOf(runStatus),
                            "note", "该阶段上次执行被中断；工作区半成品可能存在，重试前请核对当前文件状态。")));

            artifacts.insert(task.id(), stage.id(), DevTaskArtifact.TYPE_PROGRESS_SUMMARY,
                    "中断恢复说明（第 " + stage.attemptCount() + " 次尝试）",
                    "上次执行在 " + source + " 时被中断。\n"
                            + "- 已完成/尝试的动作无法从内存恢复，需以当前工作区状态为准重新核对；\n"
                            + "- 重新执行本阶段会注入本次恢复说明与最新工作区地图；\n"
                            + "- 恢复事件 seq=" + recovery.seq() + "。",
                    "markdown", null);

            tasks.casUpdate(task.id(), tasks.findById(task.id()).map(DevTask::version).orElse(0L),
                    null, DevTask.Status.BLOCKED.dbValue(), null, null, null, stage.stageKey().dbValue(),
                    null, null, null);
            log.info("DevTask reconciled stage to blocked: task={} stage={} source={}",
                    task.id(), stage.id(), source);
            return null;
        });
    }

    private static DevTaskRunLink.Status mapRunStatus(String runStatus) {
        if (runStatus == null) return DevTaskRunLink.Status.CANCELLED;
        try {
            RunEnvelope.RunStatus status = RunEnvelope.RunStatus.valueOf(runStatus.toUpperCase());
            return switch (status) {
                case RUNNING, QUEUED, WAITING_INTERACTION, CANCELLING -> DevTaskRunLink.Status.INTERRUPTED;
                case COMPLETED -> DevTaskRunLink.Status.COMPLETED;
                case FAILED -> DevTaskRunLink.Status.FAILED;
                case CANCELLED -> DevTaskRunLink.Status.CANCELLED;
                case INTERRUPTED -> DevTaskRunLink.Status.INTERRUPTED;
            };
        } catch (IllegalArgumentException unknown) {
            return DevTaskRunLink.Status.CANCELLED;
        }
    }

    private String toJson(Map<String, Object> payload) {
        try {
            return new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(payload);
        } catch (Exception e) {
            return "{}";
        }
    }

    private <T> T write(java.util.function.Supplier<T> operation) {
        return sqliteConfig.executeWrite(dbPath,
                () -> transaction.execute(status -> operation.get()));
    }
}
