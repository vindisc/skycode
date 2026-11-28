package com.aicodeassistant.devtask;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;

/** dev_task_events 表访问：统一时间线的数据库权威，seq 单调递增。 */
@Repository
public class DevTaskEventRepository {

    private final JdbcTemplate jdbc;

    static final RowMapper<DevTaskEvent> ROW_MAPPER = (rs, rowNum) -> new DevTaskEvent(
            rs.getLong("id"),
            rs.getString("task_id"),
            rs.getLong("seq"),
            rs.getString("event_type"),
            rs.getString("actor_type"),
            rs.getString("actor_id"),
            rs.getString("payload_json"),
            Instant.parse(rs.getString("created_at")));

    public DevTaskEventRepository(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 在当前写事务中追加事件（seq = max+1，写锁串行保证唯一约束不被触发）。 */
    public DevTaskEvent appendInCurrentWrite(String taskId, String type, String actorType,
                                             String actorId, String payloadJson) {
        Integer max = jdbc.queryForObject(
                "SELECT COALESCE(MAX(seq),0) FROM dev_task_events WHERE task_id = ?", Integer.class, taskId);
        long seq = (max == null ? 0 : max) + 1;
        String now = Instant.now().toString();
        jdbc.update("""
                INSERT INTO dev_task_events (task_id, seq, event_type, actor_type, actor_id, payload_json, created_at)
                VALUES (?,?,?,?,?,?,?)
                """, taskId, seq, type, actorType, actorId, payloadJson, now);
        List<DevTaskEvent> rows = jdbc.query(
                "SELECT * FROM dev_task_events WHERE task_id = ? AND seq = ?", ROW_MAPPER, taskId, seq);
        return rows.getFirst();
    }

    /** 断线补取：afterSeq 之后按 seq 升序分页。 */
    public List<DevTaskEvent> listAfter(String taskId, long afterSeq, int limit) {
        return jdbc.query("""
                SELECT * FROM dev_task_events WHERE task_id = ? AND seq > ?
                ORDER BY seq ASC LIMIT ?
                """, ROW_MAPPER, taskId, afterSeq, limit);
    }

    public List<DevTaskEvent> listByType(String taskId, String type, int limit) {
        return jdbc.query("""
                SELECT * FROM dev_task_events WHERE task_id = ? AND event_type = ?
                ORDER BY seq DESC LIMIT ?
                """, ROW_MAPPER, taskId, type, limit);
    }

    public long latestSeq(String taskId) {
        Integer max = jdbc.queryForObject(
                "SELECT COALESCE(MAX(seq),0) FROM dev_task_events WHERE task_id = ?", Integer.class, taskId);
        return max == null ? 0L : max;
    }
}
