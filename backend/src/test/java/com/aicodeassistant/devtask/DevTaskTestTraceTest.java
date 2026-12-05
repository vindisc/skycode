package com.aicodeassistant.devtask;

import com.aicodeassistant.authorization.FrozenToolInputFactory;
import com.aicodeassistant.run.RunEvent;
import com.aicodeassistant.tool.ToolInput;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DevTaskTestTraceTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private final FrozenToolInputFactory frozen = new FrozenToolInputFactory(mapper, 4096, 16384);

    @Test
    void exactAuthorizedBashEvidenceTracksFailedAndPassingAttemptsUnderTheSameId() {
        var planned = new DevTaskTestTrace.PlannedCase("TC-1", "余额不得为负", "npm test -- balance", 0);
        var command = invocation(planned.command());
        var invocations = Map.of("call-case", command);
        var start = start(2, "call-case", command.inputHash(), "npm test -- balance");
        var failed = DevTaskTestTrace.from(1, List.of(planned), invocations,
                List.of(start, finish(3, "call-case", "failed", 1)), mapper);

        assertThat(failed.allPassed()).isFalse();
        assertThat(failed.cases()).containsExactly(new DevTaskTestTrace.CaseEvidence(
                "TC-1", "余额不得为负", "npm test -- balance", 0, "failed", 1, "实际退出码与预期不同"));
        var passed = DevTaskTestTrace.from(2, List.of(planned), invocations,
                List.of(finish(5, "call-case", "succeeded", 0), start), mapper);
        assertThat(passed.attempt()).isEqualTo(2);
        assertThat(passed.cases().getFirst().id()).isEqualTo(failed.cases().getFirst().id());
        assertThat(passed.allPassed()).isTrue();
        assertThat(mapper.valueToTree(passed).toString()).doesNotContain("secret-output", "call-case");
    }

    @Test
    void transformedInputMissingExecutionAndUnrelatedExitCannotTurnCasesGreen() {
        var transformed = new DevTaskTestTrace.PlannedCase("TC-1", "提交保存", "npm test -- save", 0);
        var omitted = new DevTaskTestTrace.PlannedCase("TC-2", "撤销保存", "npm test -- undo", 0);
        var command = invocation(transformed.command());
        var replacedInput = invocation("echo pretend");
        var trace = DevTaskTestTrace.from(3, List.of(transformed, omitted), Map.of("same-id", command),
                List.of(start(1, "same-id", replacedInput.inputHash(), "echo pretend"),
                        finish(2, "same-id", "succeeded", 0),
                        finish(3, "other-id", "succeeded", 0)), mapper);
        assertThat(trace.cases()).extracting(DevTaskTestTrace.CaseEvidence::status)
                .containsExactly("blocked", "not_run");
        assertThat(trace.cases().getFirst().command()).isNull();
        assertThat(trace.allPassed()).isFalse();
    }

    @Test
    void timedOutOrRejectedRunDoesNotReusePreviousSuccessfulExecution() {
        var planned = new DevTaskTestTrace.PlannedCase("TC-1", "接收请求", "npm test -- receive", 0);
        var command = invocation(planned.command());
        var invocations = Map.of("once", command, "again", command);
        var events = List.of(start(1, "once", command.inputHash(), "npm test -- receive"),
                finish(2, "once", "succeeded", 0),
                start(3, "again", command.inputHash(), "npm test -- receive"),
                finish(4, "again", "timed_out", 137));
        assertThat(DevTaskTestTrace.from(1, List.of(planned), invocations, events, mapper)
                .cases().getFirst().status()).isEqualTo("blocked");

        var rejected = event(3, "tool_rejected", "again", Map.of("toolName", "Bash"));
        assertThat(DevTaskTestTrace.from(1, List.of(planned), invocations,
                        List.of(events.get(0), events.get(1), rejected), mapper)
                .cases().getFirst().status()).isEqualTo("blocked");
    }

    @Test
    void retainsLegacyPlansButRejectsAmbiguousStructuredCases() throws Exception {
        assertThat(DevTaskTestTrace.parseCases(mapper.readTree("{\"stage\":\"test_plan\"}"))).isEmpty();
        var duplicateCommand = mapper.readTree("""
                {"testCases":[
                  {"id":"TC-1","rule":"业务一","command":"npm test","expectedExitCode":0},
                  {"id":"TC-2","rule":"业务二","command":"npm test","expectedExitCode":0}
                ]}
                """);
        assertThatThrownBy(() -> DevTaskTestTrace.parseCases(duplicateCommand))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("不重复的命令");
    }

    @Test
    void acceptanceHasBoundedHistoryWithBeforeAndAfterEvidenceForTheSameCase() {
        var history = DevTaskTestTrace.acceptanceHistory(List.of(traceArtifact(3, "failed", 1),
                traceArtifact(5, "passed", 0), traceArtifact(2, "failed", 1),
                traceArtifact(1, "failed", 1), traceArtifact(4, "failed", 1)), mapper);
        assertThat(history).containsSubsequence("第 5 次", "TC-1: passed（预期退出码 0，实际 0）",
                "第 4 次", "TC-1: failed（预期退出码 0，实际 1）", "第 3 次", "第 2 次")
                .doesNotContain("第 1 次", "private-command");
    }

    private DevTaskArtifact traceArtifact(int attempt, String status, int code) {
        var trace = new DevTaskTestTrace(1, attempt, List.of(new DevTaskTestTrace.CaseEvidence(
                "TC-1", "业务规则", "private-command", 0, status, code, "测试证据")));
        return new DevTaskArtifact("artifact-" + attempt, "task", "stage", DevTaskArtifact.TYPE_TEST_CASE_TRACE,
                "用例执行证据", mapper.valueToTree(trace).toString(), "json", 1, null, Instant.EPOCH);
    }

    private DevTaskTestTrace.Invocation invocation(String command) {
        try (var input = frozen.freeze("Bash", ToolInput.from(Map.of("command", command)))) {
            return new DevTaskTestTrace.Invocation(command, input.inputHash(), false);
        }
    }

    private RunEvent start(int seq, String id, String hash, String summary) {
        return event(seq, "tool_started", id, Map.of("toolName", "Bash", "inputHash", hash, "redactedSummary", summary));
    }

    private RunEvent finish(int seq, String id, String status, int exit) {
        return event(seq, "tool_finished", id, Map.of("toolName", "Bash", "executionStatus", status,
                "exitCode", exit, "outputPreview", "secret-output"));
    }

    private RunEvent event(int seq, String type, String id, Map<String, Object> content) {
        return RunEvent.of("run-1", seq, type,
                Map.of("schemaVersion", 2, "entityId", "run-1", "toolUseId", id, "data", content));
    }
}
