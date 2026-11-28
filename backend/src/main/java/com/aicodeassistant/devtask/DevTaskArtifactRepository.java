package com.aicodeassistant.devtask;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** dev_task_artifacts 表访问。sourceRunId 不对外返回。 */
@Repository
public class DevTaskArtifactRepository {

    private final JdbcTemplate jdbc;

    static final RowMapper<DevTaskArtifact> ROW_MAPPER = (rs, rowNum) -> new DevTaskArtifact(
            rs.getString("id"),
            rs.getString("task_id"),
            rs.getString("stage_id"),
            rs.getString("artifact_type"),
            rs.getString("title"),
            rs.getString("content"),
            rs.getString("content_type"),
            rs.getInt("version"),
            rs.getString("source_run_id"),
            Instant.parse(rs.getString("created_at")));

    public DevTaskArtifactRepository(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public DevTaskArtifact insert(String taskId, String stageId, String artifactType,
                                  String title, String content, String contentType, String sourceRunId) {
        String id = UUID.randomUUID().toString();
        jdbc.update("""
                INSERT INTO dev_task_artifacts (id, task_id, stage_id, artifact_type, title, content,
                    content_type, version, source_run_id, created_at)
                VALUES (?,?,?,?,?,?,?,1,?,?)
                """, id, taskId, stageId, artifactType, title, content, contentType, sourceRunId,
                Instant.now().toString());
        return findById(id).orElseThrow();
    }

    public Optional<DevTaskArtifact> findById(String artifactId) {
        List<DevTaskArtifact> rows = jdbc.query(
                "SELECT * FROM dev_task_artifacts WHERE id = ?", ROW_MAPPER, artifactId);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    public List<DevTaskArtifact> findByTask(String taskId) {
        return jdbc.query("""
                SELECT * FROM dev_task_artifacts WHERE task_id = ?
                ORDER BY created_at DESC, id DESC
                """, ROW_MAPPER, taskId);
    }

    /** 同阶段同类型最新版本（工作区地图等按版本迭代的产物）。 */
    public Optional<DevTaskArtifact> findLatestByType(String taskId, String artifactType) {
        List<DevTaskArtifact> rows = jdbc.query("""
                SELECT * FROM dev_task_artifacts WHERE task_id = ? AND artifact_type = ?
                ORDER BY created_at DESC, id DESC LIMIT 1
                """, ROW_MAPPER, taskId, artifactType);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }
}
