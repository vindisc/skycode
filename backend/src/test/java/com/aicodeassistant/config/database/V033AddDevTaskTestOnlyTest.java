package com.aicodeassistant.config.database;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.sqlite.SQLiteDataSource;

import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;

class V033AddDevTaskTestOnlyTest {
    @TempDir
    Path temp;

    @Test
    void legacyTasksRetainTheirStageAndDefaultToDevelopment() {
        var source = new SQLiteDataSource();
        source.setUrl("jdbc:sqlite:" + temp.resolve("migration.db"));
        var jdbc = new JdbcTemplate(source);
        new V031_CreateDevTaskSchema(jdbc).execute();
        jdbc.update("""
                INSERT INTO dev_tasks (id, title, kind, status, created_at, updated_at)
                VALUES ('old', '历史缺陷', 'defect', 'completed', '2026-12-04T13:40:00Z', '2026-12-04T13:50:00Z')
                """);
        jdbc.update("""
                INSERT INTO dev_task_stages (id, task_id, stage_key, status, created_at, updated_at)
                VALUES ('old-stage', 'old', 'acceptance', 'passed', '2026-12-04T13:40:00Z', '2026-12-04T13:50:00Z')
                """);

        var migration = new V033_AddDevTaskTestOnly(jdbc);
        migration.execute();
        migration.execute();
        migration.validate();
        assertThat(jdbc.queryForObject("SELECT test_only FROM dev_tasks WHERE id = 'old'", Integer.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT status FROM dev_task_stages WHERE id = 'old-stage'", String.class))
                .isEqualTo("passed");
    }
}
