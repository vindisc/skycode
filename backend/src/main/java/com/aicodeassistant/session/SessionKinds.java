package com.aicodeassistant.session;

/**
 * 会话类型（sessions.session_kind，V030）。
 * <p>
 * `normal`  用户可见的普通聊天会话；
 * `subagent` 子代理/fork 等合成会话（历史行为，原来靠 metadata_json LIKE 判断）；
 * `devtask`  开发任务内部执行会话（外部不可按 ID 直达）。
 * <p>
 * 所有「用户可见会话」列表类查询必须使用 {@link #ONLY_NORMAL_SQL} 共享谓词，
 * 不得再散落 metadata LIKE 判断；按 ID 加载的统一守卫在 SessionManager.loadSession。
 */
public final class SessionKinds {

    public static final String NORMAL = "normal";
    public static final String SUBAGENT = "subagent";
    public static final String DEVTASK = "devtask";

    /** 列表类查询的共享过滤谓词（要求 FROM sessions s 别名）。 */
    public static final String ONLY_NORMAL_SQL = "(s.session_kind = 'normal')";

    private SessionKinds() {
    }

    /** 内部会话（子代理/开发任务）不对外暴露。 */
    public static boolean isInternal(String kind) {
        return kind != null && !NORMAL.equals(kind);
    }

    /**
     * 按会话 ID 判断是否内部会话。优先读 session_kind 列；
     * 列不存在（迁移前的手工 schema）回落 metadata_json 判断，保持历史行为。
     */
    public static boolean isInternalSession(org.springframework.jdbc.core.JdbcTemplate jdbc, String sessionId) {
        try {
            var kinds = jdbc.queryForList("SELECT session_kind FROM sessions WHERE id = ?", String.class, sessionId);
            return !kinds.isEmpty() && isInternal(kinds.getFirst());
        } catch (org.springframework.dao.DataAccessException missingColumn) {
            var rows = jdbc.queryForList("SELECT metadata_json FROM sessions WHERE id = ?", sessionId);
            if (rows.isEmpty()) return false;
            Object metadata = rows.getFirst().get("metadata_json");
            return metadata != null && metadata.toString().contains("\"type\":\"subagent\"");
        }
    }
}
