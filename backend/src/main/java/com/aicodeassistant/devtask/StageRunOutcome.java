package com.aicodeassistant.devtask;

/**
 * 一次阶段 Run 的执行结果，由执行适配器上报给 DevTaskService 做状态推进。
 * 不携带内部 session/run 标识出 API；仅在任务域内部流转。
 */
public record StageRunOutcome(
        String stageId,
        int attempt,
        boolean success,
        ExitKind exitKind,
        String stopReason,
        String error,
        String resultText,
        String structuredResultJson,
        String progressSummary,
        int totalTokens,
        double totalCostUsd,
        int turnCount,
        DevTaskTestTrace testTrace) {

    public StageRunOutcome(String stageId, int attempt, boolean success, ExitKind exitKind,
                           String stopReason, String error, String resultText, String structuredResultJson,
                           String progressSummary, int totalTokens, double totalCostUsd, int turnCount) {
        this(stageId, attempt, success, exitKind, stopReason, error, resultText, structuredResultJson,
                progressSummary, totalTokens, totalCostUsd, turnCount, null);
    }

    /** 归一化的退出类别（不等于 Run 状态枚举，避免把执行域语义漏进任务域）。 */
    public enum ExitKind {
        /** 模型正常结束。 */
        MODEL_FINISHED,
        /** 用户/系统取消。 */
        CANCELLED,
        /** 超时、中断、服务重启。 */
        INTERRUPTED,
        /** 基础设施或运行错误。 */
        ERROR
    }

    public static StageRunOutcome failed(String stageId, int attempt, ExitKind kind,
                                         String stopReason, String error, String progressSummary) {
        return new StageRunOutcome(stageId, attempt, false, kind, stopReason, error,
                null, null, progressSummary, 0, 0.0, 0);
    }
}
