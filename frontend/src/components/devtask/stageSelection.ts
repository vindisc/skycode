/** 阶段查看焦点选择（纯函数，供 Detail 与 WorkflowMap 共享）。 */
import type { DevTaskStageView } from '../../types/devtask';

/** 焦点优先级：running → waiting_approval → blocked/failed → 下一个待执行 → 最近完成。
 *  nextPending 必须先于 lastPassed：否则已通过阶段会遮蔽待执行阶段，
 *  让「开始」按钮错误显示为没有可开始阶段（用户实测反馈的根因）。 */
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
  let nextPending: DevTaskStageView | null = null;
  let lastPassed: DevTaskStageView | null = null;
  for (const stage of stages) {
    if (stage.status === 'pending' && !nextPending) nextPending = stage;
    if (stage.status === 'passed') lastPassed = stage;
  }
  return nextPending ?? lastPassed ?? stages[stages.length - 1];
}
