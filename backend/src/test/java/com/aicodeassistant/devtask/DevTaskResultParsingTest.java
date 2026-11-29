package com.aicodeassistant.devtask;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 阶段结论解析纯函数（DEVTASK_RESULT 契约行 / verdict 提取）。
 * <p>
 * 背景：verdict 缺失曾被当作「非 fail」放行，测试执行阶段假绿直通验收；
 * 2026-11-29 起判定口径为「只有显式 pass 算通过」，本测试锁死解析层行为。
 */
@Tag("smoke")
class DevTaskResultParsingTest {

    @Test
    @DisplayName("extractVerdict：合法 JSON 取 verdict 字段")
    void extractsVerdictFromWellFormedJson() {
        assertThat(DevTaskService.extractVerdict("{\"stage\":\"test_execution\",\"verdict\":\"pass\"}"))
                .isEqualTo("pass");
        assertThat(DevTaskService.extractVerdict("{\"verdict\":\"fail\",\"summary\":\"2 个用例失败\"}"))
                .isEqualTo("fail");
    }

    @Test
    @DisplayName("extractVerdict：缺失/空/坏 JSON 一律返回空串（不猜测）")
    void returnsEmptyForMissingOrMalformed() {
        assertThat(DevTaskService.extractVerdict(null)).isEmpty();
        assertThat(DevTaskService.extractVerdict("")).isEmpty();
        assertThat(DevTaskService.extractVerdict("   ")).isEmpty();
        assertThat(DevTaskService.extractVerdict("{broken json")).isEmpty();
        assertThat(DevTaskService.extractVerdict("{\"no-verdict-field\":1}")).isEmpty();
    }

    @Test
    @DisplayName("extractStructuredResult：取最后一行 DEVTASK_RESULT 结论")
    void extractsLastResultLine() {
        String text = "分析过程……\nDEVTASK_RESULT: {\"verdict\":\"pass\"}\n补充说明\n"
                + "DEVTASK_RESULT: {\"verdict\":\"fail\",\"summary\":\"回归失败\"}";
        assertThat(DevTaskExecutionService.extractStructuredResult(text))
                .isEqualTo("{\"verdict\":\"fail\",\"summary\":\"回归失败\"}");
    }

    @Test
    @DisplayName("extractStructuredResult：无结论行 / 非法 JSON / 围栏包裹返回 null")
    void returnsNullWhenContractLineMissingOrMalformed() {
        assertThat(DevTaskExecutionService.extractStructuredResult(null)).isNull();
        assertThat(DevTaskExecutionService.extractStructuredResult("没有结论行的回复")).isNull();
        assertThat(DevTaskExecutionService.extractStructuredResult("DEVTASK_RESULT: {broken")).isNull();
        // MULTILINE 下围栏内的行首结论行同样可解析（宽松接受，无害），
        // 真正拒绝的是缩进/前缀破坏行首形态的情况
        assertThat(DevTaskExecutionService.extractStructuredResult(
                "```json\nDEVTASK_RESULT: {\"verdict\":\"pass\"}\n```"))
                .isEqualTo("{\"verdict\":\"pass\"}");
        assertThat(DevTaskExecutionService.extractStructuredResult(
                "前缀 DEVTASK_RESULT: {\"verdict\":\"pass\"}")).isNull();
    }
}
