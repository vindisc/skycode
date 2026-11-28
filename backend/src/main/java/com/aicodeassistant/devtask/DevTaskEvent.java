package com.aicodeassistant.devtask;

import java.time.Instant;

/**
 * 统一时间线事件。数据库记录（dev_task_events）是权威，
 * seq 单调递增并作为 REST 补取与推送去重的游标；STOMP 只作低延迟通知。
 */
public record DevTaskEvent(
        long id,
        String taskId,
        long seq,
        String type,
        String actorType,
        String actorId,
        String payloadJson,
        Instant createdAt) {

    public static final String ACTOR_USER = "user";
    public static final String ACTOR_AGENT = "agent";
    public static final String ACTOR_SYSTEM = "system";
}
