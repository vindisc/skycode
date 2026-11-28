package com.aicodeassistant.devtask;

import java.time.Instant;
import java.util.Arrays;

/**
 * 阶段实例。{@link StageKey} 的枚举顺序即首期固定模板顺序；
 * 阶段允许跳过，跳过同样留下审计记录。
 * latestRunId / latestSessionId 仅后端内部使用，API 不返回。
 */
public record DevTaskStage(
        String id,
        String taskId,
        StageKey stageKey,
        Status status,
        boolean required,
        ApprovalPolicy approvalPolicy,
        int attemptCount,
        int maxAttempts,
        int repairRound,
        String skipReason,
        String resultSummary,
        String latestRunId,
        String latestSessionId,
        long version,
        Instant createdAt,
        Instant updatedAt) {

    /** 首期固定模板：需求分析 → 技术方案 → 编码实现 → 测试方案 → 测试执行 → 人工验收。 */
    public enum StageKey {
        REQUIREMENT("requirement"),
        DESIGN("design"),
        IMPLEMENTATION("implementation"),
        TEST_PLAN("test_plan"),
        TEST_EXECUTION("test_execution"),
        ACCEPTANCE("acceptance");

        private final String dbValue;

        StageKey(String dbValue) { this.dbValue = dbValue; }

        public String dbValue() { return dbValue; }

        public static StageKey fromDb(String value) {
            return Arrays.stream(values()).filter(k -> k.dbValue.equals(value)).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("未知阶段: " + value));
        }

        /** 是否为「测试失败后修复并重新验证」的循环阶段。 */
        public boolean isRepairLoop() { return this == TEST_EXECUTION; }
    }

    public enum Status {
        PENDING, RUNNING, WAITING_APPROVAL, BLOCKED, PASSED, FAILED, SKIPPED;

        public String dbValue() { return name().toLowerCase(); }

        public static Status fromDb(String value) {
            return value == null ? null : Status.valueOf(value.toUpperCase());
        }
    }

    public enum ApprovalPolicy { MANUAL, AUTO;

        public String dbValue() { return name().toLowerCase(); }

        public static ApprovalPolicy fromDb(String value) {
            return value == null ? MANUAL : ApprovalPolicy.valueOf(value.toUpperCase());
        }
    }

    /** 测试—修复循环上限：attempt_count 达到该值后不再自动进入下一轮修复。 */
    public boolean repairLimitReached() {
        return stageKey.isRepairLoop() && repairRound >= maxAttempts;
    }

    public boolean isActive() {
        return status == Status.RUNNING || status == Status.WAITING_APPROVAL;
    }
}
