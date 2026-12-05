package com.aicodeassistant.devtask;

import java.time.Instant;

/**
 * 开发任务聚合根：一次需求或缺陷的持久开发空间。
 * 不等于一个聊天会话，也不等于一次 Agent Run。
 */
public record DevTask(
        String id,
        String title,
        Kind kind,
        String requirement,
        Status status,
        String workspaceRoot,
        String projectId,
        boolean projectRegistered,
        PermissionSetting permissionMode,
        int maxRepairRounds,
        String currentStageKey,
        boolean archived,
        long version,
        String createdBy,
        Instant createdAt,
        Instant updatedAt,
        Instant completedAt,
        Instant cancelledAt,
        boolean testOnly) {

    public enum Kind { REQUIREMENT, DEFECT }

    public enum PermissionSetting { DEFAULT, AUTO_APPROVE }

    /** dbValue 与 dev_tasks.status CHECK 约束一致。 */
    public enum Status {
        DRAFT, READY, IN_PROGRESS, WAITING_APPROVAL, BLOCKED, COMPLETED, CANCELLED;

        public String dbValue() { return name().toLowerCase(); }

        public static Status fromDb(String value) {
            return value == null ? null : Status.valueOf(value.toUpperCase());
        }

        public boolean terminal() { return this == COMPLETED || this == CANCELLED; }
    }

    public boolean hasWorkspace() {
        return workspaceRoot != null && !workspaceRoot.isBlank();
    }
}
