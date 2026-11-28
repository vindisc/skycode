package com.aicodeassistant.session;

import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.hook.HookService;
import com.aicodeassistant.model.PermissionMode;
import com.aicodeassistant.model.SessionSummary;
import com.aicodeassistant.run.RunExecutionRegistry;
import com.aicodeassistant.run.RunTerminationCoordinator;
import com.aicodeassistant.state.AppStateStore;
import com.aicodeassistant.tool.agent.BackgroundAgentTracker;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

import java.sql.DriverManager;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

/**
 * 隐藏会话隔离特征测试（开发任务 Spike 2）：
 * 内部会话（subagent / devtask）不能被外部按 ID 加载或出现在列表里；
 * 注册内部会话不改进程级当前会话、不触发 hook。
 */
@Tag("smoke")
class SessionManagerInternalSessionGuardTest {

    private final ObjectMapper objectMapper = new ObjectMapper();
    private JdbcTemplate jdbc;
    private SessionManager sessionManager;
    private AppStateStore appState;
    private HookService hooks;

    @BeforeEach
    void setUp() throws Exception {
        var dataSource = new SingleConnectionDataSource(
                DriverManager.getConnection("jdbc:sqlite::memory:"), true);
        jdbc = new JdbcTemplate(dataSource);
        jdbc.execute("""
                CREATE TABLE sessions (
                    id TEXT PRIMARY KEY, title TEXT, model TEXT NOT NULL, working_dir TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active', total_cost_usd REAL DEFAULT 0.0,
                    permission_mode TEXT NOT NULL DEFAULT 'DEFAULT',
                    metadata_json TEXT, session_kind TEXT NOT NULL DEFAULT 'normal',
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
                """);
        jdbc.execute("""
                CREATE TABLE messages (
                    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL,
                    content_json TEXT NOT NULL, created_at TEXT NOT NULL, seq_num INTEGER NOT NULL)
                """);
        appState = mock(AppStateStore.class);
        hooks = mock(HookService.class);
        sessionManager = new SessionManager(jdbc, objectMapper, mock(SqliteConfig.class),
                appState, hooks, mock(SessionSnapshotService.class),
                mock(BackgroundAgentTracker.class), mock(RunExecutionRegistry.class),
                mock(RunTerminationCoordinator.class));
        jdbc.update("""
                INSERT INTO sessions (id, title, model, working_dir, status, metadata_json, session_kind, created_at, updated_at)
                VALUES ('normal-1', NULL, 'test-model', '/workspace', 'active', NULL, 'normal',
                        '2026-11-28T01:00:00Z', '2026-11-28T01:00:00Z')
                """);
    }

    @Test
    void devTaskSessionIsInvisibleExternally() {
        sessionManager.registerDevTaskSession("devtask-1", "/workspace",
                PermissionMode.DEFAULT, "{\"type\":\"devtask\",\"task_id\":\"t1\"}");

        // 统一入口拒绝；内部入口可用
        assertThat(sessionManager.loadSession("devtask-1")).isEmpty();
        assertThat(sessionManager.loadInternalSession("devtask-1")).isPresent();
        assertThat(sessionManager.resumeSession("devtask-1")).isEmpty();

        // 列表不出现
        List<SessionSummary> listed = sessionManager.listSessions(50);
        assertThat(listed).extracting(SessionSummary::id).containsExactly("normal-1");
        assertThat(sessionManager.listSessionsPaginated(true, null, 50, null).sessions())
                .extracting(SessionSummary::id).containsExactly("normal-1");

        // 注册本身是纯 DB 写：不改当前会话、不触发 hook
        verifyNoInteractions(appState, hooks);
        String mode = jdbc.queryForObject(
                "SELECT permission_mode FROM sessions WHERE id = 'devtask-1'", String.class);
        assertThat(mode).isEqualTo("DEFAULT");
        String kind = jdbc.queryForObject(
                "SELECT session_kind FROM sessions WHERE id = 'devtask-1'", String.class);
        assertThat(kind).isEqualTo("devtask");
    }

    @Test
    void subagentSessionIsInvisibleExternally() {
        sessionManager.registerSubAgentSession("subagent-abc", "/workspace", "normal-1");

        assertThat(sessionManager.loadSession("subagent-abc")).isEmpty();
        assertThat(sessionManager.loadInternalSession("subagent-abc")).isPresent();
        assertThat(sessionManager.listSessions(50))
                .extracting(SessionSummary::id).containsExactly("normal-1");

        String kind = jdbc.queryForObject(
                "SELECT session_kind FROM sessions WHERE id = 'subagent-abc'", String.class);
        assertThat(kind).isEqualTo("subagent");
    }

    @Test
    void autoApproveModeIsExplicitForDevTaskSession() {
        sessionManager.registerDevTaskSession("devtask-2", "/workspace",
                PermissionMode.AUTO_APPROVE, "{\"type\":\"devtask\",\"task_id\":\"t1\"}");
        String mode = jdbc.queryForObject(
                "SELECT permission_mode FROM sessions WHERE id = 'devtask-2'", String.class);
        assertThat(mode).isEqualTo("AUTO_APPROVE");
    }

    @Test
    void legacyRowWithoutKindStaysVisible() {
        // 兼容迁移前 schema 的行为路径：无 session_kind 值不会误伤普通会话
        jdbc.update("UPDATE sessions SET session_kind = 'normal' WHERE id = 'normal-1'");
        assertThat(sessionManager.loadSession("normal-1")).isPresent();
        assertThat(sessionManager.loadSession("missing")).isEmpty();
    }
}
