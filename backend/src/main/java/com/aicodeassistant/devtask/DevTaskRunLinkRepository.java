package com.aicodeassistant.devtask;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * dev_task_run_links 表访问：阶段尝试 → 隐藏会话/Run 映射，仅供后端内部使用。
 * 删除任务时需显式清理该表并连带处理 Run envelope/事件（run_envelopes 对 sessions 无外键）。
 */
@Repository
public class DevTaskRunLinkRepository {

    private final JdbcTemplate jdbc;

    static final RowMapper<DevTaskRunLink> ROW_MAPPER = (rs, rowNum) -> new DevTaskRunLink(
            rs.getString("id"),
            rs.getString("task_id"),
            rs.getString("stage_id"),
            rs.getInt("attempt"),
            rs.getString("session_id"),
            rs.getString("run_id"),
            DevTaskRunLink.Status.fromDb(rs.getString("status")),
            Instant.parse(rs.getString("started_at")),
            strToInstant(rs.getString("finished_at")));

    private static Instant strToInstant(String v) {
        return v == null ? null : Instant.parse(v);
    }

    public DevTaskRunLinkRepository(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public DevTaskRunLink insert(String taskId, String stageId, int attempt,
                                 String sessionId, String runId) {
        String id = UUID.randomUUID().toString();
        jdbc.update("""
                INSERT INTO dev_task_run_links (id, task_id, stage_id, attempt, session_id, run_id,
                    status, started_at, finished_at)
                VALUES (?,?,?,?,?,?,'running',?,NULL)
                """, id, taskId, stageId, attempt, sessionId, runId, Instant.now().toString());
        return findById(id).orElseThrow();
    }

    public Optional<DevTaskRunLink> findById(String id) {
        List<DevTaskRunLink> rows = jdbc.query("SELECT * FROM dev_task_run_links WHERE id = ?",
                ROW_MAPPER, id);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public Optional<DevTaskRunLink> findByRunId(String runId) {
        List<DevTaskRunLink> rows = jdbc.query(
                "SELECT * FROM dev_task_run_links WHERE run_id = ?", ROW_MAPPER, runId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public Optional<DevTaskRunLink> findBySessionId(String sessionId) {
        List<DevTaskRunLink> rows = jdbc.query(
                "SELECT * FROM dev_task_run_links WHERE session_id = ? ORDER BY started_at DESC LIMIT 1",
                ROW_MAPPER, sessionId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public List<DevTaskRunLink> findByTask(String taskId) {
        return jdbc.query("SELECT * FROM dev_task_run_links WHERE task_id = ? ORDER BY started_at",
                ROW_MAPPER, taskId);
    }

    /** 任务全部隐藏会话 ID（交互补投用）。 */
    public List<String> findSessionIdsByTask(String taskId) {
        return jdbc.queryForList(
                "SELECT DISTINCT session_id FROM dev_task_run_links WHERE task_id = ?", String.class, taskId);
    }

    /** 对账入口：所有仍标记 running 的链接（进程崩溃/重启后残留）。 */
    public List<DevTaskRunLink> findRunning() {
        return jdbc.query("SELECT * FROM dev_task_run_links WHERE status = 'running'", ROW_MAPPER);
    }

    public List<DevTaskRunLink> findByStage(String stageId) {
        return jdbc.query(
                "SELECT * FROM dev_task_run_links WHERE stage_id = ? ORDER BY attempt", ROW_MAPPER, stageId);
    }

    public int markFinished(String id, DevTaskRunLink.Status status) {
        return jdbc.update(
                "UPDATE dev_task_run_links SET status = ?, finished_at = ? WHERE id = ? AND status = 'running'",
                status.dbValue(), Instant.now().toString(), id);
    }

    /** Run 真实 ID 出现后回填（占位为 sessionId）。 */
    public void updateRunId(String id, String runId) {
        jdbc.update("UPDATE dev_task_run_links SET run_id = ? WHERE id = ? AND run_id = session_id",
                runId, id);
    }

    public int deleteByTask(String taskId) {
        return jdbc.update("DELETE FROM dev_task_run_links WHERE task_id = ?", taskId);
    }
}
