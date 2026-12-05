package com.aicodeassistant.devtask;

import java.time.Instant;

/**
 * 阶段资料与证据：需求摘要、工作区地图、技术方案、变更摘要、测试证据等。
 * 任务生命周期内持久保留，不依赖 Run 事件日志（有 30 天清理期）。
 * sourceRunId 仅后端内部使用，API 不返回。
 */
public record DevTaskArtifact(
        String id,
        String taskId,
        String stageId,
        String artifactType,
        String title,
        String content,
        String contentType,
        int version,
        String sourceRunId,
        Instant createdAt) {

    public static final String TYPE_WORKSPACE_MAP = "workspace_map";
    public static final String TYPE_REQUIREMENT_SUMMARY = "requirement_summary";
    public static final String TYPE_DESIGN = "design";
    public static final String TYPE_CHANGE_SUMMARY = "change_summary";
    public static final String TYPE_TEST_PLAN = "test_plan";
    public static final String TYPE_TEST_EVIDENCE = "test_evidence";
    public static final String TYPE_TEST_CASE_TRACE = "test_case_trace";
    public static final String TYPE_ACCEPTANCE_SUMMARY = "acceptance_summary";
    public static final String TYPE_PROGRESS_SUMMARY = "progress_summary";
}
