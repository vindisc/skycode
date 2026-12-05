package com.aicodeassistant.devtask;

import com.aicodeassistant.run.RunEvent;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.StringJoiner;
import java.util.stream.StreamSupport;

/** 将已确认方案绑定到本次 Run 的授权输入及进程退出码。 */
record DevTaskTestTrace(int schemaVersion, int attempt, List<CaseEvidence> cases) {
    private static final int MAX_CASES = 20;
    private static final Set<String> ENVIRONMENT_FAILURES = Set.of(
            "BASH_NEEDS_HUMAN", "BASH_RETRYABLE", "BASH_TIMEOUT", "PROCESS_TERMINATION_UNCONFIRMED");

    record PlannedCase(String id, String rule, String command, int expectedExitCode) { }

    record Invocation(String command, String inputHash, boolean background) { }

    record CaseEvidence(String id, String rule, String command, int expectedExitCode,
                        String status, Integer exitCode, String detail) { }

    boolean allPassed() {
        return cases.stream().allMatch(item -> "passed".equals(item.status()));
    }

    /** 只把最近四次的用例状态与退出码交给验收，避免复制命令及完整报告。 */
    static String acceptanceHistory(List<DevTaskArtifact> artifacts, ObjectMapper mapper) {
        List<JsonNode> traced = new ArrayList<>();
        for (DevTaskArtifact artifact : artifacts) {
            if (!DevTaskArtifact.TYPE_TEST_CASE_TRACE.equals(artifact.artifactType())) continue;
            try {
                JsonNode trace = mapper.readTree(artifact.content());
                if (trace != null && trace.path("schemaVersion").asInt() == 1
                        && trace.path("attempt").asInt() > 0 && trace.path("cases").isArray()) {
                    traced.add(trace);
                }
            } catch (Exception ignored) {
                // 历史报告损坏时，仍能总结其余可读报告。
            }
        }
        var history = new StringJoiner("\n\n");
        traced.stream().sorted(Comparator.comparingInt((JsonNode t) -> t.path("attempt").asInt()).reversed())
                .limit(4).forEach(trace -> {
                    var attempt = new StringJoiner("\n");
                    attempt.add("### 用例执行证据（第 " + trace.path("attempt").asInt() + " 次）");
                    StreamSupport.stream(trace.path("cases").spliterator(), false).limit(MAX_CASES)
                            .forEach(row -> {
                                String id = text(row, "id");
                                String status = text(row, "status");
                                if (validId(id) && Set.of("passed", "failed", "blocked", "not_run").contains(status)) {
                                    attempt.add("- " + id + ": " + status + "（预期退出码 "
                                            + exitText(row.path("expectedExitCode")) + "，实际 "
                                            + exitText(row.path("exitCode")) + "）");
                                }
                            });
                    history.add(attempt.toString());
                });
        return history.toString();
    }

    private static String exitText(JsonNode node) {
        return node.isIntegralNumber() && node.canConvertToInt() ? Integer.toString(node.intValue()) : "无";
    }

    static List<PlannedCase> parseCases(JsonNode plan) {
        if (plan == null || !plan.has("testCases")) return List.of();
        JsonNode rows = plan.path("testCases");
        if (!rows.isArray() || rows.size() > MAX_CASES) {
            throw new IllegalArgumentException("测试方案的 testCases 必须为最多 20 条的数组");
        }
        Set<String> ids = new HashSet<>();
        Set<String> commands = new HashSet<>();
        List<PlannedCase> result = new ArrayList<>(rows.size());
        for (JsonNode row : rows) {
            String id = text(row, "id");
            String rule = text(row, "rule");
            String command = text(row, "command");
            JsonNode exit = row.path("expectedExitCode");
            if (!validId(id) || rule.isBlank()
                    || rule.length() > 400 || command.isBlank() || command.length() > 1200
                    || !exit.isIntegralNumber() || !exit.canConvertToInt()
                    || exit.intValue() < 0 || exit.intValue() > 255
                    || !ids.add(id) || !commands.add(command)) {
                throw new IllegalArgumentException("测试用例必须包含唯一编号、业务规则、不重复的命令及有效预期退出码");
            }
            result.add(new PlannedCase(id, rule, command, exit.intValue()));
        }
        return List.copyOf(result);
    }

    private static boolean validId(String id) {
        return id.matches("[A-Za-z0-9][A-Za-z0-9_-]{0,31}");
    }

    static DevTaskTestTrace from(int attempt, List<PlannedCase> cases, Map<String, Invocation> invocations,
                                 List<RunEvent> events, ObjectMapper mapper) {
        Map<String, JsonNode> starts = new HashMap<>();
        Map<String, CommandResult> results = new LinkedHashMap<>();
        Set<String> observed = new HashSet<>();
        for (RunEvent event : events.stream().sorted(Comparator.comparingInt(RunEvent::seq)).toList()) {
            JsonNode envelope;
            try {
                envelope = mapper.readTree(event.eventData());
            } catch (Exception ignored) {
                continue;
            }
            if (envelope == null) continue;
            String toolUseId = text(envelope, "toolUseId");
            Invocation invocation = invocations.get(toolUseId);
            JsonNode data = envelope.path("data");
            if (invocation == null || !"Bash".equals(text(data, "toolName"))) continue;
            observed.add(invocation.command());
            if ("tool_started".equals(event.eventType())) {
                // 后一次工具内部重试必须以其自己的授权输入为准。
                starts.put(toolUseId, data);
                results.remove(invocation.command());
            } else if ("tool_rejected".equals(event.eventType())) {
                starts.remove(toolUseId);
                results.remove(invocation.command());
            } else if ("tool_finished".equals(event.eventType())) {
                JsonNode start = starts.remove(toolUseId);
                if (!invocation.background() && start != null && invocation.inputHash() != null
                        && invocation.inputHash().equals(text(start, "inputHash"))) {
                    results.put(invocation.command(), new CommandResult(start, data));
                }
            }
        }
        return new DevTaskTestTrace(1, attempt, cases.stream()
                .map(item -> evidence(item, results.get(item.command()), observed.contains(item.command())
                        || invocations.values().stream().anyMatch(call -> item.command().equals(call.command()))))
                .toList());
    }

    private static CaseEvidence evidence(PlannedCase item, CommandResult result, boolean invoked) {
        if (result == null) {
            return new CaseEvidence(item.id(), item.rule(), null, item.expectedExitCode(),
                    invoked ? "blocked" : "not_run", null,
                    invoked ? "未取得与方案命令匹配的有效进程结果" : "本次未执行方案中的 Bash 命令");
        }
        String preview = text(result.start(), "redactedSummary");
        String state = text(result.finish(), "executionStatus");
        String failureCode = text(result.finish(), "failureCode");
        JsonNode resultCode = result.finish().path("exitCode");
        Integer code = resultCode.isIntegralNumber() && resultCode.canConvertToInt() ? resultCode.intValue() : null;
        boolean exited = ("succeeded".equals(state) || "failed".equals(state)) && code != null
                && code >= 0 && code <= 255 && code != 126 && code != 127
                && !ENVIRONMENT_FAILURES.contains(failureCode);
        String status = !exited ? "blocked" : code == item.expectedExitCode() ? "passed" : "failed";
        String detail = switch (status) {
            case "passed" -> "实际退出码符合预期";
            case "failed" -> "实际退出码与预期不同";
            default -> "命令受阻，未获得可用于验收的进程结果";
        };
        return new CaseEvidence(item.id(), item.rule(), preview.isBlank() ? null : preview, item.expectedExitCode(),
                status, code, detail);
    }

    private static String text(JsonNode node, String property) {
        JsonNode value = node.path(property);
        return value.isTextual() ? value.textValue() : "";
    }

    private record CommandResult(JsonNode start, JsonNode finish) { }
}
