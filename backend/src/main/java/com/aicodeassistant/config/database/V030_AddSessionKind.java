package com.aicodeassistant.config.database;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * 会话类型列（session_kind）：以列取代散落的 metadata_json LIKE 判断。
 * <p>
 * 回填既有 subagent 会话；默认 normal 保证历史会话可见性不变，
 * 列可安全回滚（删除列即回到 metadata 判断语义）。
 */
@Component
@Order(30)
public final class V030_AddSessionKind implements Migration {
    private static final String ADD_COLUMN = """
            ALTER TABLE sessions ADD COLUMN session_kind TEXT NOT NULL DEFAULT 'normal'
            """;
    private static final String BACKFILL_SUBAGENT = """
            UPDATE sessions SET session_kind = 'subagent'
                WHERE metadata_json LIKE '%"type":"subagent"%'
            """;
    /** checksum 覆盖加列与回填两条语句。 */
    private static final String CHECKSUM_SQL = ADD_COLUMN + "\n" + BACKFILL_SUBAGENT;

    private final JdbcTemplate jdbc;

    public V030_AddSessionKind(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override public String checksum() { return MigrationChecksums.sha256(CHECKSUM_SQL); }

    @Override
    public void execute() {
        if (jdbc.queryForList("PRAGMA table_info(sessions)").stream()
                .noneMatch(column -> "session_kind".equals(column.get("name")))) {
            jdbc.execute(ADD_COLUMN);
        }
        jdbc.execute(BACKFILL_SUBAGENT);
    }

    @Override
    public void validate() {
        boolean valid = jdbc.queryForList("PRAGMA table_info(sessions)").stream()
                .anyMatch(column -> "session_kind".equals(column.get("name"))
                        && "TEXT".equalsIgnoreCase(String.valueOf(column.get("type")))
                        && ((Number) column.get("notnull")).intValue() == 1
                        && "'normal'".equals(column.get("dflt_value")));
        if (!valid) throw new IllegalStateException("V030 sessions.session_kind schema incomplete");
        Long remaining = jdbc.queryForObject(
                "SELECT COUNT(*) FROM sessions WHERE session_kind = 'normal' AND metadata_json LIKE ?",
                Long.class, "%\"type\":\"subagent\"%");
        if (remaining != null && remaining > 0) {
            throw new IllegalStateException("V030 subagent backfill incomplete: " + remaining);
        }
    }
}
