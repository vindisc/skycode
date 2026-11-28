package com.aicodeassistant.config.database;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.sqlite.SQLiteDataSource;

import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** V030：sessions.session_kind 列——加列幂等、subagent 回填、validate 校验。 */
class V030AddSessionKindTest {

    @TempDir
    Path temp;
    private JdbcTemplate jdbc;

    @BeforeEach
    void setUp() {
        SQLiteDataSource source = new SQLiteDataSource();
        source.setUrl("jdbc:sqlite:" + temp.resolve("migration.db"));
        jdbc = new JdbcTemplate(source);
        new V002_InitProjectSchema(jdbc).execute();
        jdbc.update("""
                INSERT INTO sessions (id, model, working_dir, status, metadata_json, created_at, updated_at)
                VALUES ('s-normal', 'model', '/w', 'active', NULL, '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')
                """);
        jdbc.update("""
                INSERT INTO sessions (id, model, working_dir, status, metadata_json, created_at, updated_at)
                VALUES ('s-sub', 'subagent', '/w', 'active',
                        '{"type":"subagent","parent_session_id":"s-normal"}',
                        '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')
                """);
    }

    @Test
    void addsColumnAndBackfillsSubagentSessions() {
        new V030_AddSessionKind(jdbc).execute();

        assertThat(jdbc.queryForObject(
                "SELECT session_kind FROM sessions WHERE id = 's-normal'", String.class))
                .isEqualTo("normal");
        assertThat(jdbc.queryForObject(
                "SELECT session_kind FROM sessions WHERE id = 's-sub'", String.class))
                .isEqualTo("subagent");

        new V030_AddSessionKind(jdbc).validate();
    }

    @Test
    void executeIsIdempotent() {
        new V030_AddSessionKind(jdbc).execute();
        // 第二次执行不得因列已存在而失败
        new V030_AddSessionKind(jdbc).execute();
        assertThat(jdbc.queryForList("PRAGMA table_info(sessions)").stream()
                .filter(c -> "session_kind".equals(c.get("name"))).count()).isEqualTo(1);
    }

    @Test
    void validateFailsWithoutColumn() {
        SQLiteDataSource bare = new SQLiteDataSource();
        bare.setUrl("jdbc:sqlite:" + temp.resolve("bare.db"));
        JdbcTemplate empty = new JdbcTemplate(bare);
        empty.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT, working_dir TEXT,"
                + " status TEXT, metadata_json TEXT, created_at TEXT, updated_at TEXT)");
        assertThatThrownBy(() -> new V030_AddSessionKind(empty).validate())
                .isInstanceOf(IllegalStateException.class);
    }
}
