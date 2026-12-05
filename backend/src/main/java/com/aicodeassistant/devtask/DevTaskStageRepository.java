package com.aicodeassistant.devtask;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** dev_task_stages 表访问。latest_run_id / latest_session_id 不对外返回。 */
@Repository
public class DevTaskStageRepository {

    private final JdbcTemplate jdbc;

    private static final String SELECT_COLUMNS = """
            id, task_id, stage_key, status, required, approval_policy, attempt_count, max_attempts,
            repair_round, skip_reason, result_summary, latest_run_id, latest_session_id, version, created_at, updated_at
            """;

    static final RowMapper<DevTaskStage> ROW_MAPPER = (rs, rowNum) -> new DevTaskStage(
            rs.getString("id"),
            rs.getString("task_id"),
            DevTaskStage.StageKey.fromDb(rs.getString("stage_key")),
            DevTaskStage.Status.fromDb(rs.getString("status")),
            rs.getInt("required") == 1,
            DevTaskStage.ApprovalPolicy.fromDb(rs.getString("approval_policy")),
            rs.getInt("attempt_count"),
            rs.getInt("max_attempts"),
            rs.getInt("repair_round"),
            rs.getString("skip_reason"),
            rs.getString("result_summary"),
            rs.getString("latest_run_id"),
            rs.getString("latest_session_id"),
            rs.getLong("version"),
            Instant.parse(rs.getString("created_at")),
            Instant.parse(rs.getString("updated_at")));

    public DevTaskStageRepository(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 按模板顺序初始化任务阶段实例（幂等：已存在不覆盖）。 */
    public void insertTemplate(String taskId, java.util.Map<DevTaskStage.StageKey, DevTaskStage.ApprovalPolicy> policies) {
        insertTemplate(taskId, policies, false);
    }

    public void insertTemplate(String taskId, java.util.Map<DevTaskStage.StageKey, DevTaskStage.ApprovalPolicy> policies,
                               boolean testOnly) {
        String now = Instant.now().toString();
        for (DevTaskStage.StageKey key : DevTaskStage.StageKey.values()) {
            if (testOnly && key.ordinal() < DevTaskStage.StageKey.TEST_PLAN.ordinal()) continue;
            DevTaskStage.ApprovalPolicy policy = policies.getOrDefault(key, DevTaskStage.ApprovalPolicy.MANUAL);
            jdbc.update("""
                    INSERT OR IGNORE INTO dev_task_stages
                        (id, task_id, stage_key, status, required, approval_policy, attempt_count, max_attempts,
                         repair_round, skip_reason, result_summary, latest_run_id, latest_session_id,
                         version, created_at, updated_at)
                    VALUES (?,?,?, 'pending', 1, ?, 0, 1, 0, NULL, NULL, NULL, NULL, 0, ?, ?)
                    """,
                    UUID.randomUUID().toString(), taskId, key.dbValue(), policy.dbValue(), now, now);
        }
    }

    /** 按模板顺序（stage_key 枚举序）返回任务阶段，不按字母序。 */
    public List<DevTaskStage> findByTask(String taskId) {
        return jdbc.query("""
                SELECT %s FROM dev_task_stages WHERE task_id = ?
                ORDER BY CASE stage_key
                    WHEN 'requirement' THEN 1 WHEN 'design' THEN 2 WHEN 'implementation' THEN 3
                    WHEN 'test_plan' THEN 4 WHEN 'test_execution' THEN 5 WHEN 'acceptance' THEN 6 END
                """.formatted(SELECT_COLUMNS), ROW_MAPPER, taskId);
    }

    public Optional<DevTaskStage> findById(String stageId) {
        List<DevTaskStage> rows = jdbc.query(
                "SELECT " + SELECT_COLUMNS + " FROM dev_task_stages WHERE id = ?", ROW_MAPPER, stageId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public Optional<DevTaskStage> findByTaskAndKey(String taskId, DevTaskStage.StageKey key) {
        List<DevTaskStage> rows = jdbc.query(
                "SELECT " + SELECT_COLUMNS + " FROM dev_task_stages WHERE task_id = ? AND stage_key = ?",
                ROW_MAPPER, taskId, key.dbValue());
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    /**
     * 阶段状态 CAS 迁移：仅当 version 与期望状态都匹配时更新。
     * 返回更新行数（0 = 冲突/不存在）。
     */
    public int casTransition(String stageId, long expectedVersion, String expectedStatus,
                             String targetStatus, String skipReason, String resultSummary,
                             String latestRunId, String latestSessionId,
                             Integer attemptCountDelta, Integer repairRoundDelta, Integer maxAttempts) {
        StringBuilder sql = new StringBuilder(
                "UPDATE dev_task_stages SET updated_at = ?, version = version + 1, status = ?");
        List<Object> args = new ArrayList<>();
        args.add(Instant.now().toString());
        args.add(targetStatus);
        if (skipReason != null) { sql.append(", skip_reason = ?"); args.add(skipReason); }
        if (resultSummary != null) { sql.append(", result_summary = ?"); args.add(resultSummary); }
        if (latestRunId != null) { sql.append(", latest_run_id = ?"); args.add(latestRunId); }
        if (latestSessionId != null) { sql.append(", latest_session_id = ?"); args.add(latestSessionId); }
        if (attemptCountDelta != null && attemptCountDelta != 0) {
            sql.append(", attempt_count = attempt_count + ?");
            args.add(attemptCountDelta);
        }
        if (repairRoundDelta != null && repairRoundDelta != 0) {
            sql.append(", repair_round = repair_round + ?");
            args.add(repairRoundDelta);
        }
        if (maxAttempts != null) { sql.append(", max_attempts = ?"); args.add(maxAttempts); }
        sql.append(" WHERE id = ? AND version = ?");
        args.add(stageId);
        args.add(expectedVersion);
        if (expectedStatus != null) { sql.append(" AND status = ?"); args.add(expectedStatus); }
        return jdbc.update(sql.toString(), args.toArray());
    }

    /** 按模板顺序找待处理阶段；独立测试任务还需处理失败阶段后才能推进。 */
    public Optional<DevTaskStage> firstOpenStage(String taskId, boolean includeFailed) {
        List<DevTaskStage> rows = jdbc.query("""
                SELECT %s FROM dev_task_stages
                WHERE task_id = ? AND (status IN ('pending','running','waiting_approval','blocked')
                    OR (? = 1 AND status = 'failed'))
                ORDER BY CASE stage_key
                    WHEN 'requirement' THEN 1 WHEN 'design' THEN 2 WHEN 'implementation' THEN 3
                    WHEN 'test_plan' THEN 4 WHEN 'test_execution' THEN 5 WHEN 'acceptance' THEN 6 END
                LIMIT 1
                """.formatted(SELECT_COLUMNS), ROW_MAPPER, taskId, includeFailed ? 1 : 0);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public List<DevTaskStage> findRunning() {
        return jdbc.query(
                "SELECT " + SELECT_COLUMNS + " FROM dev_task_stages WHERE status = 'running'", ROW_MAPPER);
    }

    public static String newId() {
        return UUID.randomUUID().toString();
    }
}
