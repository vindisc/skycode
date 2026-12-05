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

/** dev_tasks 表访问。事务边界在 DevTaskService（sqlite 写锁 + TransactionTemplate）。 */
@Repository
public class DevTaskRepository {

    private final JdbcTemplate jdbc;

    static final RowMapper<DevTask> ROW_MAPPER = (rs, rowNum) -> new DevTask(
            rs.getString("id"),
            rs.getString("title"),
            DevTask.Kind.valueOf(rs.getString("kind").toUpperCase()),
            rs.getString("requirement"),
            DevTask.Status.fromDb(rs.getString("status")),
            rs.getString("workspace_root"),
            rs.getString("project_id"),
            rs.getInt("project_registered") == 1,
            DevTask.PermissionSetting.valueOf(rs.getString("permission_mode")),
            rs.getInt("max_repair_rounds"),
            rs.getString("current_stage_key"),
            rs.getInt("archived") == 1,
            rs.getLong("version"),
            rs.getString("created_by"),
            instant(rs.getString("created_at")),
            instant(rs.getString("updated_at")),
            instant(rs.getString("completed_at")),
            instant(rs.getString("cancelled_at")),
            rs.getInt("test_only") == 1);

    private static Instant instant(String value) {
        return value == null ? null : Instant.parse(value);
    }

    public DevTaskRepository(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public DevTask insert(DevTask task) {
        Instant now = Instant.now();
        jdbc.update("""
                INSERT INTO dev_tasks (id, title, kind, requirement, status, workspace_root, project_id,
                    project_registered, permission_mode, max_repair_rounds, current_stage_key, archived,
                    version, created_by, created_at, updated_at, completed_at, cancelled_at, test_only)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?)
                """,
                task.id(), task.title(), task.kind().name().toLowerCase(), task.requirement(),
                task.status().dbValue(), task.workspaceRoot(), task.projectId(),
                task.projectRegistered() ? 1 : 0, task.permissionMode().name(), task.maxRepairRounds(),
                task.currentStageKey(), task.archived() ? 1 : 0, task.createdBy(),
                now.toString(), now.toString(), null, null, task.testOnly() ? 1 : 0);
        return findById(task.id()).orElseThrow();
    }

    public Optional<DevTask> findById(String taskId) {
        List<DevTask> rows = jdbc.query("SELECT * FROM dev_tasks WHERE id = ?", ROW_MAPPER, taskId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    /** 未归档任务分页（created_at|id 倒序游标）。 */
    public List<DevTask> findPage(Instant beforeCreatedAtExclusive, String beforeIdExclusive, int limit) {
        if (beforeCreatedAtExclusive == null) {
            return jdbc.query("""
                    SELECT * FROM dev_tasks WHERE archived = 0
                    ORDER BY created_at DESC, id DESC LIMIT ?
                    """, ROW_MAPPER, limit);
        }
        return jdbc.query("""
                SELECT * FROM dev_tasks WHERE archived = 0
                  AND (created_at < ? OR (created_at = ? AND id < ?))
                ORDER BY created_at DESC, id DESC LIMIT ?
                """, ROW_MAPPER, beforeCreatedAtExclusive.toString(), beforeCreatedAtExclusive.toString(),
                beforeIdExclusive, limit);
    }

    public List<DevTask> findActiveByWorkspaceRoot(String workspaceRoot) {
        return jdbc.query(
                "SELECT * FROM dev_tasks WHERE archived = 0 AND workspace_root = ? ORDER BY created_at DESC",
                ROW_MAPPER, workspaceRoot);
    }

    /**
     * 通用版本 CAS 更新：仅当 version 匹配时应用非空字段并自增版本。
     * 返回更新行数（0 = 版本冲突或不存在）。
     */
    public int casUpdate(String taskId, long expectedVersion, String title, String status,
                         String requirement, String permissionMode, Integer maxRepairRounds,
                         String currentStageKey, Integer archived, String completedAt, String cancelledAt) {
        StringBuilder sql = new StringBuilder("UPDATE dev_tasks SET updated_at = ?, version = version + 1");
        List<Object> args = new ArrayList<>();
        args.add(Instant.now().toString());
        if (title != null) { sql.append(", title = ?"); args.add(title); }
        if (status != null) { sql.append(", status = ?"); args.add(status); }
        if (requirement != null) { sql.append(", requirement = ?"); args.add(requirement); }
        if (permissionMode != null) { sql.append(", permission_mode = ?"); args.add(permissionMode); }
        if (maxRepairRounds != null) { sql.append(", max_repair_rounds = ?"); args.add(maxRepairRounds); }
        if (currentStageKey != null) { sql.append(", current_stage_key = ?"); args.add(currentStageKey); }
        if (archived != null) { sql.append(", archived = ?"); args.add(archived); }
        if (completedAt != null) { sql.append(", completed_at = ?"); args.add(completedAt); }
        if (cancelledAt != null) { sql.append(", cancelled_at = ?"); args.add(cancelledAt); }
        sql.append(" WHERE id = ? AND version = ?");
        args.add(taskId);
        args.add(expectedVersion);
        return jdbc.update(sql.toString(), args.toArray());
    }

    public static String newId() {
        return UUID.randomUUID().toString();
    }
}
