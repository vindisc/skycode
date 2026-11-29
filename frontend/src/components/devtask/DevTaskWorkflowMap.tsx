/**
 * 只读工作流图：六阶段固定顺序、状态映射、节点选中联动。
 * <p>
 * - 状态严格来自 detail.stages（服务端权威），不本地推断推进；
 * - 节点是 button：点击/Enter/Space 只切换查看阶段，不触发业务状态变更；
 * - running 节点受控呼吸、当前流转边低强度流光，均尊重 prefers-reduced-motion
 *   （motion-safe: 前缀）；无真实 running 时不播放任何流动效果；
 * - 状态表达带文字标签与图标，不只靠颜色。
 * - orientation：vertical（宽屏右栏）/ horizontal（中小屏顶部步骤条）。
 */
import { AlertCircle, CheckCircle2, Circle, Clock, Loader2, Minus } from 'lucide-react';
import { DEV_TASK_STAGE_LABELS, type DevTaskStageView } from '../../types/devtask';
import { pickFocusStage } from './stageSelection';

const STATUS_META: Record<DevTaskStageView['status'], {
  label: string; icon: React.ReactNode; nodeClass: string; edgeClass: string;
}> = {
  pending: {
    label: '待执行',
    icon: <Circle size={15} className="shrink-0 text-t3" aria-hidden />,
    nodeClass: 'border-[var(--v2-border-hairline)] bg-surface2 text-t2',
    edgeClass: 'bg-[var(--v2-border-hairline)]',
  },
  running: {
    label: '执行中',
    icon: <Loader2 size={15} className="shrink-0 animate-spin text-accent2" aria-hidden />,
    nodeClass: 'border-accent2 bg-accent2soft text-accent2strong dark:text-accent2 shadow-e1',
    edgeClass: 'bg-accent2 motion-safe:animate-pulse',
  },
  waiting_approval: {
    label: '待审批',
    icon: <Clock size={15} className="shrink-0 text-warnstrong dark:text-warn" aria-hidden />,
    nodeClass: 'border-warn/60 bg-warnsoft text-warnstrong dark:text-warn',
    edgeClass: 'bg-warn/50',
  },
  blocked: {
    label: '受阻',
    icon: <AlertCircle size={15} className="shrink-0 text-errstrong dark:text-err" aria-hidden />,
    nodeClass: 'border-err/60 bg-errsoft text-errstrong dark:text-err',
    edgeClass: 'bg-err/40',
  },
  failed: {
    label: '未通过',
    icon: <AlertCircle size={15} className="shrink-0 text-errstrong dark:text-err" aria-hidden />,
    nodeClass: 'border-err/60 bg-errsoft text-errstrong dark:text-err',
    edgeClass: 'bg-err/40',
  },
  passed: {
    label: '已通过',
    icon: <CheckCircle2 size={15} className="shrink-0 text-ok" aria-hidden />,
    nodeClass: 'border-ok/50 bg-oksoft text-ok',
    edgeClass: 'bg-ok/50',
  },
  skipped: {
    label: '已跳过',
    icon: <Minus size={15} className="shrink-0 text-t3" aria-hidden />,
    nodeClass: 'border-[var(--v2-border-hairline)] bg-sunken2 text-t3 border-dashed',
    edgeClass: 'bg-[var(--v2-border-hairline)]',
  },
};

/** 边亮色语义：仅「已通过路径」与「真实运行中的出边」点亮。 */
function isEdgeLit(from: DevTaskStageView): boolean {
  if (from.status === 'passed' || from.status === 'skipped') return true;
  // 运行中节点的下一条出边（真实流转方向）
  if (from.status === 'running') return true;
  return false;
}

export function DevTaskWorkflowMap({ stages, selectedStageId, onSelect, orientation }: {
  stages: DevTaskStageView[];
  selectedStageId: string | null;
  onSelect: (stageId: string) => void;
  orientation: 'vertical' | 'horizontal';
}) {
  const focus = pickFocusStage(stages);
  const hasRunning = stages.some(s => s.status === 'running');

  if (orientation === 'horizontal') {
    return (
      <ol className="flex flex-wrap items-stretch gap-1" aria-label="流程步骤">
        {stages.map((stage, index) => {
          const meta = STATUS_META[stage.status];
          const selected = stage.id === selectedStageId;
          return (
            <li key={stage.id} className="flex items-center gap-1">
              {index > 0 && (
                <span aria-hidden className={`h-0.5 w-3 shrink-0 rounded
                  ${isEdgeLit(stages[index - 1]) ? STATUS_META[stages[index - 1].status].edgeClass : 'bg-[var(--v2-border-hairline)]'}`} />
              )}
              <button
                type="button"
                onClick={() => onSelect(stage.id)}
                aria-pressed={selected}
                aria-current={selected ? 'step' : undefined}
                className={`flex min-h-9 items-center gap-1.5 rounded-sm border px-2 text-13 transition-interactive
                  ${selected ? 'ring-2 ring-accent2-ring font-medium' : ''}
                  ${meta.nodeClass}`}
              >
                {meta.icon}
                <span className="whitespace-nowrap">{DEV_TASK_STAGE_LABELS[stage.stageKey]}</span>
                <span className="text-[11px] opacity-80">{meta.label}</span>
              </button>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <nav aria-label="任务流程">
      <ol className="flex flex-col">
        {stages.map((stage, index) => {
          const meta = STATUS_META[stage.status];
          const selected = stage.id === selectedStageId;
          const isFocus = focus?.id === stage.id;
          return (
            <li key={stage.id} className="flex flex-col">
              <button
                type="button"
                onClick={() => onSelect(stage.id)}
                aria-pressed={selected}
                aria-current={selected ? 'step' : undefined}
                className={`flex min-h-11 w-full items-center gap-2 rounded-sm border px-2.5 text-left text-13 transition-interactive
                  ${selected ? 'ring-2 ring-accent2-ring' : ''}
                  ${meta.nodeClass}
                  ${stage.status === 'running' ? 'motion-safe:animate-pulse' : ''}`}
              >
                {meta.icon}
                <span className="min-w-0 flex-1">
                  <span className={`block truncate ${selected ? 'font-medium' : ''}`}>
                    {DEV_TASK_STAGE_LABELS[stage.stageKey]}
                  </span>
                  <span className="block text-[11px] opacity-80">
                    {meta.label}{stage.attemptCount > 0 ? ` · 第 ${stage.attemptCount} 次` : ''}
                    {stage.stageKey === 'test_execution' && stage.repairRound > 0
                      ? ` · 修复 ${stage.repairRound}/${stage.maxAttempts}` : ''}
                  </span>
                </span>
                {isFocus && stage.status === 'pending' && (
                  <span className="shrink-0 rounded-full bg-accent2soft px-1.5 py-0.5 text-[10px] text-accent2strong dark:text-accent2">
                    下一步
                  </span>
                )}
              </button>
              {index < stages.length - 1 && (
                <span aria-hidden className={`mx-auto w-0.5 flex-1 rounded
                  ${isEdgeLit(stage) ? meta.edgeClass : 'bg-[var(--v2-border-hairline)]'}
                  ${stage.status === 'running' && hasRunning ? 'motion-safe:animate-pulse' : ''}
                  min-h-3`} style={{ height: 12 }} />
              )}
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-[11px] leading-relaxed text-t3">
        点击阶段查看其上下文；开始 / 重试 / 跳过 / 审批等操作在中央工作区执行。
      </p>
    </nav>
  );
}
