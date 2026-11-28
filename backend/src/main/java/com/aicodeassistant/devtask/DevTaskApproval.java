package com.aicodeassistant.devtask;

import java.time.Instant;

/**
 * 任务域持久审批：与 Agent 运行时工具授权（interaction）严格区分。
 * Run 结束后仍可等待数小时/数日，不占用 Agent 进程、不受交互时限控制。
 */
public record DevTaskApproval(
        String id,
        String taskId,
        String stageId,
        Type type,
        Status status,
        String payloadJson,
        String decision,
        String decidedBy,
        String reason,
        long version,
        Instant createdAt,
        Instant decidedAt) {

    public enum Type {
        /** 阶段产物人工确认（技术方案 / 测试方案等）。 */
        STAGE_RESULT,
        /** 测试例外处置：遗留问题 / 与本次改动无关的失败。 */
        TEST_EXCEPTION,
        /** 测试修复轮数超限，转人工裁决。 */
        REPAIR_LIMIT,
        /** 最终完成确认（人工验收）。 */
        COMPLETION
    }

    public enum Status { PENDING, APPROVED, REJECTED, CANCELLED;

        public String dbValue() { return name().toLowerCase(); }

        public static Status fromDb(String value) {
            return value == null ? null : Status.valueOf(value.toUpperCase());
        }
    }

    public boolean pending() { return status == Status.PENDING; }
}
