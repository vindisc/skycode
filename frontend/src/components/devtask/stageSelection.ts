/** 阶段查看焦点选择（纯函数，供 Detail 与 WorkflowMap 共享）。 */
import type { DevTaskStageView } from '../../types/devtask';

/** 焦点优先级：running → waiting_approval → blocked/failed → 最近完成 → 下一个待执行。 */
export function pickFocusStage(stages: DevTaskStageView[]): DevTaskStageView | null {
  if (stages.length === 0) return null;
  const byPriority: Array<(s: DevTaskStageView) => boolean> = [
    s => s.status === 'running',
    s => s.status === 'waiting_approval',
    s => s.status === 'blocked' || s.status === 'failed',
  ];
  for (const match of byPriority) {
    const hit = stages.find(match);
    if (hit) return hit;
  }
  let lastPassed: DevTaskStageView | null = null;
  let nextPending: DevTaskStageView | null = null;
  for (const stage of stages) {
    if (stage.status === 'passed') lastPassed = stage;
    if (stage.status === 'pending' && !nextPending) nextPending = stage;
  }
  return lastPassed ?? nextPending ?? stages[stages.length - 1];
}
