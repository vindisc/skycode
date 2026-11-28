package com.aicodeassistant.devtask;

import java.time.Instant;

/**
 * 内部关联：阶段尝试 → 隐藏执行会话与 Run 的映射。
 * 只供后端查找、投递与清理使用，禁止 API 序列化。
 */
public record DevTaskRunLink(
        String id,
        String taskId,
        String stageId,
        int attempt,
        String sessionId,
        String runId,
        Status status,
        Instant startedAt,
        Instant finishedAt) {

    public enum Status {
        RUNNING, COMPLETED, FAILED, CANCELLED, INTERRUPTED;

        public String dbValue() { return name().toLowerCase(); }

        public static Status fromDb(String value) {
            return value == null ? null : Status.valueOf(value.toUpperCase());
        }
    }
}
