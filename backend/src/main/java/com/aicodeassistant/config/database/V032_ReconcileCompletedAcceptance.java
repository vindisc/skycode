package com.aicodeassistant.config.database;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** 补齐旧版本已通过完成审批但验收阶段仍为待审批的记录。 */
@Component
@Order(32)
public final class V032_ReconcileCompletedAcceptance implements Migration {

    private static final String RECONCILE_SQL = """
            UPDATE dev_task_stages AS stage
            SET status = 'passed', version = stage.version + 1,
                updated_at = COALESCE(task.completed_at, stage.updated_at)
            FROM dev_tasks AS task
            WHERE task.id = stage.task_id AND task.status = 'completed'
              AND stage.stage_key = 'acceptance' AND stage.status = 'waiting_approval'
              AND EXISTS (
                  SELECT 1 FROM dev_task_approvals AS approval
                  WHERE approval.task_id = task.id AND approval.stage_id = stage.id
                    AND approval.approval_type = 'completion' AND approval.status = 'approved'
              )
            """;

    private final JdbcTemplate jdbc;

    public V032_ReconcileCompletedAcceptance(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public String checksum() {
        return MigrationChecksums.sha256(RECONCILE_SQL);
    }

    @Override
    public void execute() {
        jdbc.update(RECONCILE_SQL);
    }
}
