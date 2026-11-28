package com.aicodeassistant.config.database;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.sqlite.SQLiteDataSource;

import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** V031：开发任务域六张表 + 待审批部分唯一索引。 */
@Tag("smoke")
class V031CreateDevTaskSchemaTest {

    @TempDir
    Path temp;
    private JdbcTemplate jdbc;

    @BeforeEach
    void setUp() {
        SQLiteDataSource source = new SQLiteDataSource();
        source.setUrl("jdbc:sqlite:" + temp.resolve("migration.db"));
        jdbc = new JdbcTemplate(source);
        new V002_InitProjectSchema(jdbc).execute();
    }

    @Test
    void createsAllTablesAndPendingApprovalUniqueIndex() {
        new V031_CreateDevTaskSchema(jdbc).execute();
        new V031_CreateDevTaskSchema(jdbc).validate();

        for (String table : new String[]{"dev_tasks", "dev_task_stages", "dev_task_approvals",
                "dev_task_events", "dev_task_artifacts", "dev_task_run_links"}) {
            assertThat(jdbc.queryForList("PRAGMA table_info(" + table + ")")).isNotEmpty();
        }
        // 同任务同阶段同类型只允许一个待审批（partial unique index）
        jdbc.update("""
                INSERT INTO dev_tasks (id, title, kind, status, permission_mode, created_at, updated_at)
                VALUES ('t1','标题','requirement','draft','DEFAULT','2026-11-28T00:00:00Z','2026-11-28T00:00:00Z')
                """);
        jdbc.update("""
                INSERT INTO dev_task_approvals (id, task_id, approval_type, status, created_at)
                VALUES ('a1','t1','completion','pending','2026-11-28T00:00:00Z')
                """);
        assertThatThrownBy(() -> jdbc.update("""
                INSERT INTO dev_task_approvals (id, task_id, approval_type, status, created_at)
                VALUES ('a2','t1','completion','pending','2026-11-28T00:01:00Z')
                """)).isInstanceOf(Exception.class);
        // 已决定的行不受唯一索引约束
        jdbc.update("""
                INSERT INTO dev_task_approvals (id, task_id, approval_type, status, created_at, decided_at)
                VALUES ('a3','t1','completion','approved','2026-11-28T00:02:00Z','2026-11-28T00:03:00Z')
                """);
    }

    @Test
    void cascadeDeleteRemovesChildRows() throws Exception {
        // 生产库（SqliteConfig）强制外键；级联行为需在 FK 开启的连接上验证
        org.sqlite.SQLiteConfig fkConfig = new org.sqlite.SQLiteConfig();
        fkConfig.enforceForeignKeys(true);
        try (var conn = java.sql.DriverManager.getConnection(
                "jdbc:sqlite:" + temp.resolve("fk.db"), fkConfig.toProperties())) {
            var fkJdbc = new JdbcTemplate(new org.springframework.jdbc.datasource.SingleConnectionDataSource(conn, true));
            new V031_CreateDevTaskSchema(fkJdbc).execute();
            fkJdbc.update("""
                    INSERT INTO dev_tasks (id, title, kind, status, permission_mode, created_at, updated_at)
                    VALUES ('t2','标题','defect','draft','DEFAULT','2026-11-28T00:00:00Z','2026-11-28T00:00:00Z')
                    """);
            fkJdbc.update("""
                    INSERT INTO dev_task_stages (id, task_id, stage_key, status, required, approval_policy,
                        attempt_count, max_attempts, repair_round, version, created_at, updated_at)
                    VALUES ('st1','t2','requirement','pending',1,'manual',0,1,0,0,
                            '2026-11-28T00:00:00Z','2026-11-28T00:00:00Z')
                    """);
            fkJdbc.update("DELETE FROM dev_tasks WHERE id = 't2'");
            assertThat(fkJdbc.queryForObject("SELECT COUNT(*) FROM dev_task_stages", Integer.class)).isZero();
        }
    }

    @Test
    void validateFailsWhenTablesMissing() {
        SQLiteDataSource bare = new SQLiteDataSource();
        bare.setUrl("jdbc:sqlite:" + temp.resolve("bare.db"));
        JdbcTemplate empty = new JdbcTemplate(bare);
        assertThatThrownBy(() -> new V031_CreateDevTaskSchema(empty).validate())
                .isInstanceOf(IllegalStateException.class);
    }
}
