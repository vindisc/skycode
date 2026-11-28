package com.aicodeassistant.config.database;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 开发任务域（首期）：任务聚合根、阶段实例、持久审批、统一时间线、阶段产物、内部 Run 映射。
 * <p>
 * 表放在项目库（与 sessions/run_envelopes 同库）以便事务关联；
 * workspace 依赖以规范化路径快照 + 可空 project_id 引用保存，跨库不建外键。
 * latest_run_id / latest_session_id / source_run_id 为后端内部字段，禁止出现在 API 响应中。
 */
@Component
@Order(31)
public final class V031_CreateDevTaskSchema implements Migration {

    private static final String DEV_TASKS = """
            CREATE TABLE IF NOT EXISTS dev_tasks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('requirement','defect')),
                requirement TEXT,
                status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','ready','in_progress','waiting_approval','blocked','completed','cancelled')),
                workspace_root TEXT,
                project_id TEXT,
                project_registered INTEGER NOT NULL DEFAULT 0,
                permission_mode TEXT NOT NULL DEFAULT 'DEFAULT' CHECK(permission_mode IN ('DEFAULT','AUTO_APPROVE')),
                max_repair_rounds INTEGER NOT NULL DEFAULT 3,
                current_stage_key TEXT,
                archived INTEGER NOT NULL DEFAULT 0,
                version INTEGER NOT NULL DEFAULT 0,
                created_by TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                completed_at TEXT,
                cancelled_at TEXT
            )
            """;

    private static final String DEV_TASK_STAGES = """
            CREATE TABLE IF NOT EXISTS dev_task_stages (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES dev_tasks(id) ON DELETE CASCADE,
                stage_key TEXT NOT NULL CHECK(stage_key IN ('requirement','design','implementation','test_plan','test_execution','acceptance')),
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','waiting_approval','blocked','passed','failed','skipped')),
                required INTEGER NOT NULL DEFAULT 1,
                approval_policy TEXT NOT NULL DEFAULT 'manual' CHECK(approval_policy IN ('manual','auto')),
                attempt_count INTEGER NOT NULL DEFAULT 0,
                max_attempts INTEGER NOT NULL DEFAULT 1,
                repair_round INTEGER NOT NULL DEFAULT 0,
                skip_reason TEXT,
                result_summary TEXT,
                latest_run_id TEXT,
                latest_session_id TEXT,
                version INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(task_id, stage_key)
            )
            """;

    private static final String DEV_TASK_APPROVALS = """
            CREATE TABLE IF NOT EXISTS dev_task_approvals (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES dev_tasks(id) ON DELETE CASCADE,
                stage_id TEXT REFERENCES dev_task_stages(id) ON DELETE SET NULL,
                approval_type TEXT NOT NULL CHECK(approval_type IN ('stage_result','test_exception','repair_limit','completion')),
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
                payload_json TEXT,
                decision TEXT,
                decided_by TEXT,
                reason TEXT,
                version INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                decided_at TEXT
            )
            """;

    private static final String DEV_TASK_EVENTS = """
            CREATE TABLE IF NOT EXISTS dev_task_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id TEXT NOT NULL REFERENCES dev_tasks(id) ON DELETE CASCADE,
                seq INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                actor_type TEXT NOT NULL DEFAULT 'system',
                actor_id TEXT,
                payload_json TEXT,
                created_at TEXT NOT NULL,
                UNIQUE(task_id, seq)
            )
            """;

    private static final String DEV_TASK_ARTIFACTS = """
            CREATE TABLE IF NOT EXISTS dev_task_artifacts (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES dev_tasks(id) ON DELETE CASCADE,
                stage_id TEXT REFERENCES dev_task_stages(id) ON DELETE SET NULL,
                artifact_type TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT,
                content_type TEXT NOT NULL DEFAULT 'markdown',
                version INTEGER NOT NULL DEFAULT 1,
                source_run_id TEXT,
                created_at TEXT NOT NULL
            )
            """;

    private static final String DEV_TASK_RUN_LINKS = """
            CREATE TABLE IF NOT EXISTS dev_task_run_links (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES dev_tasks(id) ON DELETE CASCADE,
                stage_id TEXT NOT NULL REFERENCES dev_task_stages(id) ON DELETE CASCADE,
                attempt INTEGER NOT NULL,
                session_id TEXT NOT NULL,
                run_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','completed','failed','cancelled','interrupted')),
                started_at TEXT NOT NULL,
                finished_at TEXT,
                UNIQUE(stage_id, attempt)
            )
            """;

    static final String CHECKSUM_SQL = String.join("\n", DEV_TASKS, DEV_TASK_STAGES, DEV_TASK_APPROVALS,
            DEV_TASK_EVENTS, DEV_TASK_ARTIFACTS, DEV_TASK_RUN_LINKS, """
            CREATE INDEX IF NOT EXISTS idx_dev_task_events_task_seq ON dev_task_events(task_id, seq)
            CREATE INDEX IF NOT EXISTS idx_dev_task_artifacts_task ON dev_task_artifacts(task_id, artifact_type)
            CREATE INDEX IF NOT EXISTS idx_dev_task_run_links_run ON dev_task_run_links(run_id)
            CREATE INDEX IF NOT EXISTS idx_dev_task_run_links_session ON dev_task_run_links(session_id)
            CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_task_pending_approval ON dev_task_approvals(task_id, COALESCE(stage_id,''), approval_type) WHERE status='pending'
            """);

    private static final List<String> TABLES = List.of(
            "dev_tasks", "dev_task_stages", "dev_task_approvals",
            "dev_task_events", "dev_task_artifacts", "dev_task_run_links");

    private final JdbcTemplate jdbc;

    public V031_CreateDevTaskSchema(@Qualifier("projectJdbcTemplate") JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override public String checksum() { return MigrationChecksums.sha256(CHECKSUM_SQL); }

    @Override
    public void execute() {
        jdbc.execute(DEV_TASKS);
        jdbc.execute(DEV_TASK_STAGES);
        jdbc.execute(DEV_TASK_APPROVALS);
        jdbc.execute(DEV_TASK_EVENTS);
        jdbc.execute(DEV_TASK_ARTIFACTS);
        jdbc.execute(DEV_TASK_RUN_LINKS);
        jdbc.execute("CREATE INDEX IF NOT EXISTS idx_dev_task_events_task_seq ON dev_task_events(task_id, seq)");
        jdbc.execute("CREATE INDEX IF NOT EXISTS idx_dev_task_artifacts_task ON dev_task_artifacts(task_id, artifact_type)");
        jdbc.execute("CREATE INDEX IF NOT EXISTS idx_dev_task_run_links_run ON dev_task_run_links(run_id)");
        jdbc.execute("CREATE INDEX IF NOT EXISTS idx_dev_task_run_links_session ON dev_task_run_links(session_id)");
        jdbc.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_task_pending_approval "
                + "ON dev_task_approvals(task_id, COALESCE(stage_id,''), approval_type) WHERE status='pending'");
    }

    @Override
    public void validate() {
        for (String table : TABLES) {
            if (jdbc.queryForList("PRAGMA table_info(" + table + ")").isEmpty()) {
                throw new IllegalStateException("V031 table missing: " + table);
            }
        }
        Long pendingApprovalIndex = jdbc.queryForObject(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='uq_dev_task_pending_approval'",
                Long.class);
        if (pendingApprovalIndex == null || pendingApprovalIndex != 1) {
            throw new IllegalStateException("V031 uq_dev_task_pending_approval index missing");
        }
    }
}
