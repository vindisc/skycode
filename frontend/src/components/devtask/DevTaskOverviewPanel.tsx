/**
 * 左上任务概览：标题/类型/状态/工作区/权限/修复上限，需求折叠展开。
 * 不承担阶段导航（由工作流图统一负责）。
 */
import { useState } from 'react';
import { useDevTaskStore } from '../../store/devTaskStore';
import { DEV_TASK_STATUS_LABELS } from '../../types/devtask';

const STATUS_BADGE: Record<string, string> = {
  draft: 'bg-sunken2 text-t3',
  ready: 'bg-sunken2 text-t2',
  in_progress: 'bg-accent2soft text-accent2strong dark:text-accent2',
  waiting_approval: 'bg-warnsoft text-warnstrong dark:text-warn',
  blocked: 'bg-errsoft text-errstrong dark:text-err',
  completed: 'bg-oksoft text-ok',
  cancelled: 'bg-sunken2 text-t3',
};

export function DevTaskOverviewPanel() {
  const detail = useDevTaskStore(s => s.detail);
  const [expanded, setExpanded] = useState(false);
  if (!detail) return null;

  return (
    <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-3.5">
      <h2 className="text-15 font-semibold text-t1">{detail.title}</h2>
      <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
        <span className={`rounded-full px-2 py-0.5 ${STATUS_BADGE[detail.status] ?? 'bg-sunken2 text-t3'}`}>
          {DEV_TASK_STATUS_LABELS[detail.status]}
        </span>
        <span className="rounded-full bg-sunken2 px-2 py-0.5 text-t3">
          {detail.kind === 'defect' ? '缺陷' : '需求'}
        </span>
        <span className="rounded-full bg-sunken2 px-2 py-0.5 text-t3">{detail.permissionMode}</span>
      </div>
      {detail.requirement && (
        <div className="mt-2">
          <p className={`whitespace-pre-wrap text-xs text-t3 ${expanded ? '' : 'line-clamp-4'}`}>
            {detail.requirement}
          </p>
          {detail.requirement.length > 100 && (
            <button type="button" onClick={() => setExpanded(v => !v)}
                    className="mt-1 text-[11px] text-accent2 hover:underline">
              {expanded ? '收起需求' : '展开全文'}
            </button>
          )}
        </div>
      )}
      <dl className="mt-2.5 space-y-1 text-[11px] text-t3">
        <div className="flex gap-1">
          <dt className="shrink-0">工作区：</dt>
          <dd className="truncate font-mono" title={detail.workspaceRoot ?? ''}>
            {detail.workspaceRoot ?? '未关联'}
          </dd>
        </div>
        {detail.workspaceRoot && (
          <div>{detail.projectRegistered ? '项目已登记（写入自动放行）' : '未登记项目（写入逐次授权）'}</div>
        )}
        <div>测试修复上限 {detail.maxRepairRounds} 轮</div>
      </dl>
    </section>
  );
}
