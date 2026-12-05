package com.aicodeassistant.config.database;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** 记录独立测试模式，已有任务沿用原开发流程。 */
@Component
@Order(33)
public final class V033_AddDevTaskTestOnly implements Migration {
    private static final String ADD_COLUMN = """
            ALTER TABLE dev_tasks ADD COLUMN test_only INTEGER NOT NULL DEFAULT 0 CHECK(test_only IN (0, 1))
            """;
    private final JdbcTemplate jdbc;

    public V033_AddDevTaskTestOnly(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override public String checksum() { return MigrationChecksums.sha256(ADD_COLUMN); }

    @Override
    public void execute() {
        if (jdbc.queryForList("PRAGMA table_info(dev_tasks)").stream()
                .noneMatch(column -> "test_only".equals(column.get("name")))) {
            jdbc.execute(ADD_COLUMN);
        }
    }

    @Override
    public void validate() {
        boolean valid = jdbc.queryForList("PRAGMA table_info(dev_tasks)").stream()
                .anyMatch(column -> "test_only".equals(column.get("name"))
                        && "INTEGER".equalsIgnoreCase(String.valueOf(column.get("type")))
                        && ((Number) column.get("notnull")).intValue() == 1
                        && "0".equals(String.valueOf(column.get("dflt_value"))));
        if (!valid) throw new IllegalStateException("V033 dev_tasks.test_only schema incomplete");
    }
}
