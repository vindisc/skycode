/**
 * 左上任务概览：任务状态、当前阶段与用户待办，需求折叠展开。
 * 不承担阶段导航（由工作流图统一负责）。
 */
import { useEffect, useRef, useState } from 'react';
import { useDevTaskStore } from '../../store/devTaskStore';
import { DEV_TASK_STAGE_LABELS, DEV_TASK_STATUS_LABELS } from '../../types/devtask';
import { pickFocusStage } from './stageSelection';

const STATUS_BADGE: Record<string, string> = {
  draft: 'bg-sunken2 text-t3',
  ready: 'bg-sunken2 text-t2',
  in_progress: 'bg-accent2-soft text-accent2-strong dark:text-accent2',
  waiting_approval: 'bg-warnsoft text-warnstrong dark:text-warn',
  blocked: 'bg-errsoft text-errstrong dark:text-err',
  completed: 'bg-oksoft text-ok',
  cancelled: 'bg-sunken2 text-t3',
};

export function DevTaskOverviewPanel({ onOpenApproval, onOpenInteraction }: { onOpenApproval: () => void; onOpenInteraction: () => void }) {
  const detail = useDevTaskStore(s => s.detail);
  const approvals = useDevTaskStore(s => s.approvals);
  const interactions = useDevTaskStore(s => s.pendingInteractions);
  const [expanded, setExpanded] = useState(false);
  // 以「实际被裁剪」为准渲染展开入口（line-clamp-4 在中文短文 60-90 字时同样裁剪，字数阈值不可靠）
  const requirementRef = useRef<HTMLParagraphElement>(null);
  const [clamped, setClamped] = useState(false);
  useEffect(() => {
    const el = requirementRef.current;
    if (!el) { setClamped(false); return; }
    setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [detail?.requirement, expanded]);
  if (!detail) return null;
  const terminal = detail.status === 'completed' || detail.status === 'cancelled';
  const focusStage = terminal ? null : pickFocusStage(detail.stages);
  const pendingApproval = approvals.find(a => a.status === 'pending');
  const attentionLabel = pendingApproval
    ? pendingApproval.approvalType === 'completion' ? '确认任务完成'
      : pendingApproval.approvalType === 'repair_limit' ? '确认测试修复方案'
      : pendingApproval.approvalType === 'test_exception' ? '确认测试例外' : '审批阶段产物'
    : detail.status === 'waiting_approval' || focusStage?.status === 'waiting_approval' ? '审批阶段产物'
    : interactions.some(interaction => interaction.interactionType === 'elicitation') ? '回答 Agent 提问'
    : interactions.length > 0 ? '处理工具授权'
    : focusStage?.status === 'blocked' || focusStage?.status === 'failed' ? '阶段受阻，可重试'
    : null;

  return (
    <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-3.5">
      <h2 className="text-15 font-semibold text-t1">{detail.title}</h2>
      <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
        {detail.testOnly && <span className="rounded-full bg-sunken2 px-2 py-0.5 text-t2">测试任务</span>}
        <span className={`rounded-full px-2 py-0.5 ${STATUS_BADGE[detail.status] ?? 'bg-sunken2 text-t3'}`}>
          {DEV_TASK_STATUS_LABELS[detail.status]}
        </span>
      </div>
      <div className="mt-2.5 space-y-1.5 rounded-sm bg-sunken2 px-2.5 py-2 text-xs">
        <p className="text-t2"><span className="text-t3">当前阶段</span><span className="mx-1.5 text-t3">·</span>{focusStage ? DEV_TASK_STAGE_LABELS[focusStage.stageKey] : terminal ? '流程已结束' : '待关联工作区'}</p>
        {attentionLabel && !terminal && (pendingApproval || detail.status === 'waiting_approval' || focusStage?.status === 'waiting_approval' || interactions.length > 0 ? (
          <button type="button" onClick={interactions.length > 0 && !pendingApproval && detail.status !== 'waiting_approval' && focusStage?.status !== 'waiting_approval' ? onOpenInteraction : onOpenApproval}
                  className="panel-control flex min-h-9 w-full items-center justify-between rounded-sm px-1 text-left font-medium text-warnstrong dark:text-warn">
            <span><span className="text-t3">需要你处理</span><span className="mx-1.5 text-t3">·</span>{attentionLabel}</span>
            <span aria-hidden>›</span>
          </button>
        ) : (
          <p className="px-1 py-1 text-t2"><span className="text-t3">需要你处理</span><span className="mx-1.5 text-t3">·</span>{attentionLabel}</p>
        ))}
      </div>
      {detail.requirement && (
        <div className="mt-2">
          <p ref={requirementRef}
             className={`whitespace-pre-wrap text-xs text-t3 ${expanded ? '' : 'line-clamp-4'}`}>
            {detail.requirement}
          </p>
          {(clamped || expanded) && (
            <button type="button" onClick={() => setExpanded(v => !v)}
                    className="mt-1 text-[11px] text-accent2 hover:underline">
              {expanded ? '收起需求' : '展开全文'}
            </button>
          )}
        </div>
      )}
      {detail.workspaceRoot && (
        <p className="mt-2 truncate text-[11px] text-t3" title={detail.workspaceRoot}>
          工作区 · <span className="font-mono">{detail.workspaceRoot}</span>
        </p>
      )}
    </section>
  );
}
