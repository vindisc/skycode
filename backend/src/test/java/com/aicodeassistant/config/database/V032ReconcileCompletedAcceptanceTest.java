package com.aicodeassistant.config.database;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.sqlite.SQLiteDataSource;

import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;

class V032ReconcileCompletedAcceptanceTest {

    @TempDir
    Path temp;

    @Test
    void repairsOnlyCompletedTasksWithAnApprovedAcceptanceWithoutChangingHistory() {
        var source = new SQLiteDataSource();
        source.setUrl("jdbc:sqlite:" + temp.resolve("migration.db"));
        var jdbc = new JdbcTemplate(source);
        new V031_CreateDevTaskSchema(jdbc).execute();
        insertTask(jdbc, "approved", "completed", "waiting_approval", "approved");
        insertTask(jdbc, "open", "waiting_approval", "waiting_approval", "approved");
        insertTask(jdbc, "unapproved", "completed", "waiting_approval", "pending");
        insertTask(jdbc, "skipped", "completed", "skipped", "approved");
        jdbc.update("""
                INSERT INTO dev_task_events (task_id, seq, event_type, created_at)
                VALUES ('approved', 1, 'task_completed', '2026-12-04T13:50:00Z')
                """);

        var migration = new V032_ReconcileCompletedAcceptance(jdbc);
        migration.execute();
        migration.execute();

        assertThat(jdbc.queryForList("""
                SELECT status || ':' || version || ':' || updated_at FROM dev_task_stages ORDER BY task_id
                """, String.class)).containsExactly(
                "passed:4:2026-12-04T13:50:00Z", "waiting_approval:3:2026-12-04T13:49:00Z",
                "skipped:3:2026-12-04T13:49:00Z", "waiting_approval:3:2026-12-04T13:49:00Z");
        assertThat(jdbc.queryForList("SELECT event_type FROM dev_task_events", String.class))
                .containsExactly("task_completed");
    }

    private static void insertTask(JdbcTemplate jdbc, String id, String taskStatus, String stageStatus,
                                   String approvalStatus) {
        jdbc.update("""
                INSERT INTO dev_tasks (id, title, kind, status, created_at, updated_at, completed_at)
                VALUES (?, '测试任务', 'defect', ?, '2026-12-04T13:40:00Z', '2026-12-04T13:50:00Z',
                        CASE WHEN ? = 'completed' THEN '2026-12-04T13:50:00Z' END)
                """, id, taskStatus, taskStatus);
        jdbc.update("""
                INSERT INTO dev_task_stages (id, task_id, stage_key, status, version, created_at, updated_at)
                VALUES (?, ?, 'acceptance', ?, 3, '2026-12-04T13:40:00Z', '2026-12-04T13:49:00Z')
                """, id + "-stage", id, stageStatus);
        jdbc.update("""
                INSERT INTO dev_task_approvals (id, task_id, stage_id, approval_type, status, created_at)
                VALUES (?, ?, ?, 'completion', ?, '2026-12-04T13:49:00Z')
                """, id + "-approval", id, id + "-stage", approvalStatus);
    }
}
