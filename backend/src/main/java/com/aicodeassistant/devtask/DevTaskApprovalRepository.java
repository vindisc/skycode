package com.aicodeassistant.devtask;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** dev_task_approvals 表访问：持久审批与决定，重复决定由 version CAS 幂等防护。 */
@Repository
public class DevTaskApprovalRepository {

    private final JdbcTemplate jdbc;

    static final RowMapper<DevTaskApproval> ROW_MAPPER = (rs, rowNum) -> new DevTaskApproval(
            rs.getString("id"),
            rs.getString("task_id"),
            rs.getString("stage_id"),
            DevTaskApproval.Type.valueOf(rs.getString("approval_type").toUpperCase()),
            DevTaskApproval.Status.fromDb(rs.getString("status")),
            rs.getString("payload_json"),
            rs.getString("decision"),
            rs.getString("decided_by"),
            rs.getString("reason"),
            rs.getLong("version"),
            Instant.parse(rs.getString("created_at")),
            stringOrNull(rs.getString("decided_at")));

    private static Instant stringOrNull(String value) {
        return value == null ? null : Instant.parse(value);
    }

    public DevTaskApprovalRepository(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public DevTaskApproval insert(String taskId, String stageId, DevTaskApproval.Type type, String payloadJson) {
        String id = UUID.randomUUID().toString();
        String now = Instant.now().toString();
        jdbc.update("""
                INSERT INTO dev_task_approvals (id, task_id, stage_id, approval_type, status, payload_json,
                    decision, decided_by, reason, version, created_at, decided_at)
                VALUES (?,?,?,?,'pending',?,NULL,NULL,NULL,0,?,NULL)
                """, id, taskId, stageId, type.name().toLowerCase(), payloadJson, now);
        return findById(id).orElseThrow();
    }

    public Optional<DevTaskApproval> findById(String approvalId) {
        List<DevTaskApproval> rows = jdbc.query(
                "SELECT * FROM dev_task_approvals WHERE id = ?", ROW_MAPPER, approvalId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public List<DevTaskApproval> findByTask(String taskId) {
        return jdbc.query(
                "SELECT * FROM dev_task_approvals WHERE task_id = ? ORDER BY created_at DESC", ROW_MAPPER, taskId);
    }

    public List<DevTaskApproval> findPendingByTask(String taskId) {
        return jdbc.query(
                "SELECT * FROM dev_task_approvals WHERE task_id = ? AND status = 'pending' ORDER BY created_at",
                ROW_MAPPER, taskId);
    }

    /** 同一任务同一阶段同一类型仅一个待审批（部分唯一索引兜底），先查后插。 */
    public Optional<DevTaskApproval> findPending(String taskId, String stageId, DevTaskApproval.Type type) {
        List<DevTaskApproval> rows = jdbc.query("""
                SELECT * FROM dev_task_approvals
                WHERE task_id = ? AND stage_id IS ? AND approval_type = ? AND status = 'pending'
                ORDER BY created_at DESC LIMIT 1
                """, ROW_MAPPER, taskId, stageId, type.name().toLowerCase());
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    /** 决定 CAS：仅 pending + version 匹配时可写入决定。 */
    public int casDecide(String approvalId, long expectedVersion, String decision,
                         String decidedBy, String reason) {
        return jdbc.update("""
                UPDATE dev_task_approvals
                SET status = ?, decision = ?, decided_by = ?, reason = ?, decided_at = ?, version = version + 1
                WHERE id = ? AND status = 'pending' AND version = ?
                """, decision, decision, decidedBy, reason, Instant.now().toString(),
                approvalId, expectedVersion);
    }

    /** 审批随阶段跳过/取消而作废。 */
    public int cancelPendingByStage(String stageId) {
        return jdbc.update("""
                UPDATE dev_task_approvals SET status = 'cancelled', decided_at = ?, version = version + 1
                WHERE stage_id = ? AND status = 'pending'
                """, Instant.now().toString(), stageId);
    }

    public int cancelPendingByTask(String taskId) {
        return jdbc.update("""
                UPDATE dev_task_approvals SET status = 'cancelled', decided_at = ?, version = version + 1
                WHERE task_id = ? AND status = 'pending'
                """, Instant.now().toString(), taskId);
    }
}
