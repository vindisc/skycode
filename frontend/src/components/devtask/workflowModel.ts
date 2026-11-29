/**
 * 工作流图视图模型（纯函数）：固定拓扑 + 阶段状态映射。
 * <p>
 * - 拓扑与后端六阶段模板一致，判断菱形是阶段状态的展示投影（不新增决策实体）；
 * - 「否」分支只来自服务端确认的 skipped（附 skipReason）；「是」= 阶段已开始/推进；
 * - 「待判断」= 该阶段 pending 且是任务当前阶段；其余 pending = 「未到达」；
 * - 修复回路 = 测试执行阶段自身的重试轮次，不伪装为编码实现回退。
 */
import type { DevTaskStageView } from '../../types/devtask';

/** 判断节点固定 ID。 */
export type GateId = 'gate:design' | 'gate:test_plan';

export interface GateInfo {
  id: GateId;
  /** 判断问题（展示文案）。 */
  question: string;
  /** 关联阶段 key。 */
  stageKey: 'design' | 'test_plan';
  /** 绕行目标阶段 key（选否时直达）。 */
  bypassTo: 'implementation' | 'test_execution';
}

export const GATES: readonly GateInfo[] = [
  { id: 'gate:design', question: '需要技术方案？', stageKey: 'design', bypassTo: 'implementation' },
  { id: 'gate:test_plan', question: '需要测试方案？', stageKey: 'test_plan', bypassTo: 'test_execution' },
];

export type GateState = 'unreached' | 'pending-judgment' | 'yes' | 'no';

export interface GateView {
  info: GateInfo;
  state: GateState;
  /** 选否时的审计理由（来自阶段 skipReason）。 */
  noReason: string | null;
}

/** 判断状态映射：仅由服务端阶段状态与 currentStageKey 推导。 */
export function resolveGate(stage: DevTaskStageView | undefined, currentStageKey: string | null): GateView {
  const info = GATES.find(g => g.stageKey === stage?.stageKey)
    ?? { id: 'gate:design' as GateId, question: '需要技术方案？', stageKey: 'design' as const, bypassTo: 'implementation' as const };
  if (!stage) return { info, state: 'unreached', noReason: null };
  if (stage.status === 'skipped') return { info, state: 'no', noReason: stage.skipReason };
  if (stage.status === 'pending') {
    return { info, state: currentStageKey === stage.stageKey ? 'pending-judgment' : 'unreached', noReason: null };
  }
  // running / waiting_approval / blocked / failed / passed → 已选择「是」进入该阶段
  return { info, state: 'yes', noReason: null };
}

/** 边的视觉状态：仅服务端确认的路径高亮。 */
export type EdgeState = 'idle' | 'done' | 'active';

export function trunkEdgeState(from: DevTaskStageView, to: DevTaskStageView): EdgeState {
  const fromSettled = ['passed', 'skipped', 'failed', 'blocked'].includes(from.status)
    || from.status === 'running' || from.status === 'waiting_approval';
  // 真实 running 优先呈现活动态（呼吸/流光），历史完成路径静态 done
  if (from.status === 'running' || to.status === 'running') return 'active';
  if (fromSettled && to.status !== 'pending') return 'done';
  if (fromSettled) return 'active';
  return 'idle';
}

/** 测试修复回路：failed（轮次未耗尽）或 running 时为活动回路。 */
export function repairLoopState(testExecution: DevTaskStageView | undefined): {
  visible: boolean; state: EdgeState; label: string;
} {
  if (!testExecution) return { visible: false, state: 'idle', label: '' };
  const max = testExecution.maxAttempts > 1 ? testExecution.maxAttempts : 0;
  const inLoop = testExecution.status === 'failed' || testExecution.status === 'running'
    || testExecution.status === 'blocked';
  if (!inLoop || !max) return { visible: false, state: 'idle', label: '' };
  const remaining = Math.max(max - testExecution.repairRound, 0);
  const exhausted = testExecution.repairRound >= max;
  return {
    visible: true,
    state: testExecution.status === 'running' ? 'active' : exhausted ? 'idle' : 'done',
    label: `失败 · 修复并复测（第 ${testExecution.repairRound}/${max} 轮${exhausted ? '，已达上限' : `，剩 ${remaining}`}）`,
  };
}

/** 轮数耗尽转人工：测试执行 waiting/failed 且轮数打满时高亮人工确认分支。 */
export function humanBranchState(testExecution: DevTaskStageView | undefined): EdgeState {
  if (!testExecution || testExecution.maxAttempts <= 1) return 'idle';
  const exhausted = testExecution.repairRound >= testExecution.maxAttempts;
  const waiting = testExecution.status === 'waiting_approval';
  if (waiting && exhausted) return 'active';
  if (exhausted && ['failed', 'blocked'].includes(testExecution.status)) return 'done';
  return 'idle';
}

/** 「通过」出边：测试执行 passed 时高亮。 */
export function passEdgeState(testExecution: DevTaskStageView | undefined): EdgeState {
  if (!testExecution) return 'idle';
  if (testExecution.status === 'passed') return 'done';
  if (testExecution.status === 'running') return 'active';
  return 'idle';
}
