package com.aicodeassistant.devtask;

import com.aicodeassistant.devtask.DevTaskStage.StageKey;

import java.util.StringJoiner;

/**
 * 首期阶段指令模板（单次 Run 输入的用户消息部分）。
 * 上下文分层：任务持久上下文（需求/地图/上游产物/用户补充）+ 本阶段指令 + 重试摘要，
 * 不做跨 Run 对话累积。
 */
public final class DevTaskStagePrompts {

    private DevTaskStagePrompts() {
    }

    public static String stageTitle(StageKey key) {
        return switch (key) {
            case REQUIREMENT -> "需求分析";
            case DESIGN -> "技术方案";
            case IMPLEMENTATION -> "编码实现";
            case TEST_PLAN -> "测试方案";
            case TEST_EXECUTION -> "测试执行";
            case ACCEPTANCE -> "人工验收汇总";
        };
    }

    public static String stageInstruction(StageKey key) {
        return stageInstruction(key, false);
    }

    private static String stageInstruction(StageKey key, boolean testOnly) {
        return switch (key) {
            case REQUIREMENT -> """
                    请理解以上需求/缺陷描述，阅读工作区代码，产出：
                    1) 需求摘要（一句话目标 + 验收条件清单）；
                    2) 影响范围（可能涉及的模块/文件，给出路径证据）；
                    3) 疑问与风险清单；
                    4) 工作区地图确认：核对上方地图与实际文件，指出过时或缺失项。
                    不要修改任何文件。""";
            case DESIGN -> """
                    请基于已确认的需求摘要，产出实现方案：
                    1) 方案概述与关键决策（含理由与备选）；
                    2) 文件/模块级变更清单（新增/修改/删除，给出路径）；
                    3) 风险与回退思路；
                    4) 验证策略（哪些测试/命令能证明改动生效）。
                    本阶段不要修改文件。""";
            case IMPLEMENTATION -> """
                    请按已确认的需求与方案实施代码变更：
                    1) 只做与任务相关的最小改动；
                    2) 遵循工作区既有代码风格与构建体系；
                    3) 结束时给出变更摘要（改了什么、为什么、涉及文件）。
                    不要运行完整测试套件（测试执行由后续阶段负责）；可以做语法级自查。""";
            case TEST_PLAN -> """
                    %s：
                    1) 测试点清单（覆盖正常路径、边界、回归风险）；
                    2) 每个测试点对应的验证方式（现有测试/新增测试/手动命令）；
                    3) 执行环境与命令（工作目录、命令、预期输出）；
                    4) 明确无法覆盖的部分。本阶段不要执行测试。
                    5) 对能用 Bash 退出码断言业务预期的用例，在结构化 testCases 中填写唯一用例 ID（例如 TC-1）、业务规则、
                       完整命令及期望退出码，并在方案正文中列出相同 ID。命令应能真正断言行为，不要用 echo 模拟结果、
                       隐藏命令退出码或在命令中包含凭据。若同一命令覆盖多条规则，合并成一个用例。"""
                    .formatted(testOnly ? "根据测试目标和现有工作区产出测试方案，必要时向用户确认可验收的预期"
                            : "请根据需求与变更摘要产出测试方案");
            case TEST_EXECUTION -> """
                    请按测试方案执行可用的测试/验证命令：
                    1) 逐项执行并记录：命令、工作目录、退出码、关键输出；
                    2) 汇总通过项/失败项/未执行项；
                    3) 失败项给出归因建议（本次改动引入 / 既有问题 / 环境问题），附证据；
                    4) %s。
                    如果提供了【已确认的可执行用例】，请从任务工作区用一个独立的前台 Bash 调用逐字执行每条命令。
                    不要拼接 echo、包装或替换命令；重试仍按相同的用例 ID 和命令验证，在输出中逐条引用 ID。
                    系统会把实际记录的退出码与预期比较。归因建议不能作为豁免依据，最终由人工判断。"""
                    .formatted(testOnly ? "失败项给出可复现的缺陷线索，包含用例 ID、复现步骤、预期、实际和证据，不修改被测实现或原有断言"
                            : "如存在失败且可修复，给出修复计划（仅计划，除非判定修复属于本次改动范围内的明确缺陷，可直接修复后复测）");
            case ACCEPTANCE -> """
                    请汇总整个任务的完成情况，产出验收材料：
                    1) 通过项（引用测试证据）；
                    2) 失败项与例外处置建议（归因、影响、处置选项：接受/另建缺陷/延期）；
                    3) 未覆盖项与遗留问题；
                    4) 若同一用例 ID 有多次执行证据，说明失败到复测的变化，并以最后一次结果作为当前依据；
                    5) 明确的完成建议。这是人工验收的依据，请如实呈现，不夸大覆盖。""";
        };
    }

    /** 输出契约：最终回复需以 DEVTASK_RESULT 行收尾，供任务域结构化解析。 */
    public static String outputContract(StageKey key) {
        String base = """
                输出要求：回复用中文 Markdown。最后一行必须是如下格式（JSON 单行）：
                DEVTASK_RESULT: {"stage":"%s","verdict":"done","summary":"一句话结论"}
                """.formatted(key.dbValue());
        if (key == StageKey.TEST_EXECUTION) {
            base = """
                    输出要求：回复用中文 Markdown。最后一行必须是如下格式（JSON 单行）：
                    DEVTASK_RESULT: {"stage":"test_execution","verdict":"pass或fail","summary":"一句话结论","failures":[{"name":"失败项","attribution":"本次改动|既有问题|环境问题","evidence":"关键证据"}],"repairPlan":"可省略"}
                    verdict 取值：全部通过=pass；存在任何未通过项（含未执行导致无法证明）=fail。""";
        } else if (key == StageKey.TEST_PLAN) {
            base = """
                    输出要求：回复用中文 Markdown。最后一行提供以下格式的单行 JSON：
                    DEVTASK_RESULT: {"stage":"test_plan","verdict":"done","summary":"一句话结论","testCases":[{"id":"TC-1","rule":"要证明的业务规则","command":"完整的 Bash 命令","expectedExitCode":0}]}
                    没有能用退出码核验的用例时，testCases 填空数组。""";
        }
        return base;
    }

    /** 组装单次 Run 的用户消息。 */
    public static String buildRunInput(DevTask task, StageKey stageKey, int attempt, int repairRound,
                                       String workspaceMapJson, String upstreamArtifacts,
                                       String userMessages, String previousProgressSummary) {
        StringJoiner joiner = new StringJoiner("\n\n");
        joiner.add("【任务】" + task.title());
        joiner.add("【类型】" + (task.testOnly() ? "独立测试任务" : task.kind() == DevTask.Kind.DEFECT ? "缺陷" : "需求"));
        if (task.testOnly()) {
            joiner.add("【测试范围】基于当前工作区生成方案、执行验证并记录证据。"
                    + "受测实现及现有测试断言由外部人员维护；不要通过命令修改它们，也不要降低断言要求。"
                    + "修复后可按相同用例和命令复测。");
        }
        if (task.requirement() != null && !task.requirement().isBlank()) {
            joiner.add("【需求原文】\n" + task.requirement());
        }
        joiner.add("【工作区根目录】" + task.workspaceRoot() + "（这是你的工作目录，不要越界到外部路径）");
        if (workspaceMapJson != null && !workspaceMapJson.isBlank()) {
            joiner.add("【工作区地图】（自动生成，内容为线索与建议，使用前用实际文件核实）\n```json\n"
                    + workspaceMapJson + "\n```");
        }
        if (upstreamArtifacts != null && !upstreamArtifacts.isBlank()) {
            joiner.add("【上游阶段已确认产物】\n" + upstreamArtifacts);
        }
        if (userMessages != null && !userMessages.isBlank()) {
            joiner.add("【用户补充】\n" + userMessages);
        }
        joiner.add("【本轮任务：" + stageTitle(stageKey) + "（第 " + attempt + " 次执行）】\n"
                + stageInstruction(stageKey, task.testOnly()));
        if (stageKey == StageKey.TEST_EXECUTION && repairRound > 0) {
            joiner.add("【" + (task.testOnly() ? "复测" : "修复") + "轮次】这是第 " + repairRound + " 轮验证（上限 "
                    + task.maxRepairRounds() + "）。优先重新执行上一轮失败的用例。");
        }
        if (previousProgressSummary != null && !previousProgressSummary.isBlank()) {
            joiner.add("""
                    【上次尝试进度摘要】（自动生成，可能不完整；以当前文件与命令输出实际状态为准，不要盲目信任）
                    """ + previousProgressSummary.trim());
        }
        joiner.add(outputContract(stageKey));
        return joiner.toString();
    }
}
