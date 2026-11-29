/**
 * 工作流视图模型纯函数测试（方案 §5.2 / §9.2 判断映射与回路语义）：
 * 判断状态映射（未到达/待判断/是/否+理由）、修复回路轮数、人工分支与通过边。
 */
import { describe, expect, it } from 'vitest';
import {
  humanBranchState,
  passEdgeState,
  repairLoopState,
  resolveGate,
  trunkEdgeState,
} from '../workflowModel';
import type { DevTaskStageView } from '../../../types/devtask';

const stage = (status: DevTaskStageView['status'], extra?: Partial<DevTaskStageView>): DevTaskStageView => ({
  id: 's', stageKey: 'design', status, required: true, approvalPolicy: 'manual',
  attemptCount: 0, maxAttempts: 1, repairRound: 0, skipReason: null, resultSummary: null,
  ...extra,
});

describe('resolveGate 判断映射（仅由服务端状态推导）', () => {
  it('pending 且非当前阶段 = 未到达；当前阶段 = 待判断', () => {
    expect(resolveGate(stage('pending'), 'requirement').state).toBe('unreached');
    expect(resolveGate(stage('pending'), 'design').state).toBe('pending-judgment');
    expect(resolveGate(stage('pending'), null).state).toBe('unreached');
  });

  it('skipped = 否分支已确认，附审计理由', () => {
    const gate = resolveGate(stage('skipped', { skipReason: '小改动不需要方案' }), 'implementation');
    expect(gate.state).toBe('no');
    expect(gate.noReason).toBe('小改动不需要方案');
    // 刷新后不丢：理由来自持久阶段行，重渲染同输入同输出
    expect(resolveGate(stage('skipped', { skipReason: '小改动不需要方案' }), 'acceptance').noReason)
      .toBe('小改动不需要方案');
  });

  it('已开始/推进（running/waiting/passed/failed/blocked）= 已选择是', () => {
    for (const status of ['running', 'waiting_approval', 'passed', 'failed', 'blocked'] as const) {
      expect(resolveGate(stage(status), 'design').state).toBe('yes');
    }
  });

  it('阶段缺失按未到达兜底', () => {
    expect(resolveGate(undefined, 'design').state).toBe('unreached');
  });
});

describe('测试执行回路与出口', () => {
  const te = (status: DevTaskStageView['status'], repairRound: number, maxAttempts = 3) =>
    stage(status, { stageKey: 'test_execution', repairRound, maxAttempts });

  it('修复回路：failed/running 可见并显示轮数与剩余；未进入循环或单轮上限不可见', () => {
    expect(repairLoopState(te('failed', 1))).toMatchObject({ visible: true });
    expect(repairLoopState(te('running', 2))).toMatchObject({ visible: true });
    expect(repairLoopState(te('failed', 1)).label).toContain('1/3');
    expect(repairLoopState(te('failed', 1)).label).toContain('剩 2');
    expect(repairLoopState(te('failed', 3)).label).toContain('已达上限');
    expect(repairLoopState(te('passed', 2)).visible).toBe(false);
    expect(repairLoopState(te('pending', 0, 1)).visible).toBe(false);
  });

  it('轮数耗尽转人工：waiting_approval 且打满 = 活动人工分支', () => {
    expect(humanBranchState(te('waiting_approval', 3))).toBe('active');
    expect(humanBranchState(te('failed', 3))).toBe('done');
    expect(humanBranchState(te('failed', 1))).toBe('idle');
    expect(humanBranchState(te('running', 3))).toBe('idle');
  });

  it('通过边：passed=done，running=active，其余 idle', () => {
    expect(passEdgeState(te('passed', 0))).toBe('done');
    expect(passEdgeState(te('running', 1))).toBe('active');
    expect(passEdgeState(te('failed', 1))).toBe('idle');
  });

  it('主干边：源已终态且目标已开始 = done；涉及 running = active', () => {
    expect(trunkEdgeState(stage('passed'), stage('running'))).toBe('active');
    expect(trunkEdgeState(stage('passed'), stage('passed'))).toBe('done');
    expect(trunkEdgeState(stage('pending'), stage('pending'))).toBe('idle');
  });
});
