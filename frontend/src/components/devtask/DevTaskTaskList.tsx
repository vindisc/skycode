/**
 * 任务中心：列表 + 新建（两种创建路径——从工作区目录创建 / 先建任务后关联）。
 */
import { useEffect, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { devTaskApi } from '../../api/devTaskApi';
import { useDevTaskStore } from '../../store/devTaskStore';
import {
  DEV_TASK_STATUS_LABELS,
  type DevTaskKind,
  type DevTaskStatus,
} from '../../types/devtask';

const STATUS_BADGE: Record<DevTaskStatus, string> = {
  draft: 'bg-sunken2 text-t3',
  ready: 'bg-sunken2 text-t2',
  in_progress: 'bg-accent2-soft text-accent2-strong dark:text-accent2',
  waiting_approval: 'bg-warnsoft text-warnstrong dark:text-warn',
  blocked: 'bg-errsoft text-errstrong dark:text-err',
  completed: 'bg-oksoft text-ok',
  cancelled: 'bg-sunken2 text-t3',
};

export function DevTaskTaskList() {
  const tasks = useDevTaskStore(s => s.tasks);
  const loading = useDevTaskStore(s => s.tasksLoading);
  const error = useDevTaskStore(s => s.tasksError);
  const listTasks = useDevTaskStore(s => s.listTasks);
  const openTask = useDevTaskStore(s => s.openTask);
  const [creating, setCreating] = useState(false);

  useEffect(() => { void listTasks(); }, [listTasks]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4 md:p-8">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold text-t1">任务中心</h2>
          <button
            type="button"
            onClick={() => void listTasks()}
            className="panel-control ml-auto flex min-h-9 items-center gap-1.5 rounded-sm px-2.5 text-13 text-t2"
            aria-label="刷新任务列表"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="panel-control flex min-h-9 items-center gap-1.5 rounded-sm bg-accent2 px-3 text-13 font-medium text-white"
          >
            <Plus size={14} aria-hidden />新建任务
          </button>
        </div>

        {error && (
          <p className="rounded-md border border-[var(--v2-border-hairline)] bg-errsoft px-4 py-3 text-13 text-errstrong dark:text-err">
            {error}
          </p>
        )}

        {!loading && tasks.length === 0 && (
          <div className="rounded-panel border border-[var(--v2-border-hairline)] bg-surface2 p-8 text-center">
            <p className="text-15 text-t2">还没有开发任务</p>
            <p className="mt-1 text-13 text-t3">点击「新建任务」，从一次需求或缺陷开始。</p>
          </div>
        )}

        <ul className="flex flex-col gap-2">
          {tasks.map(task => (
            <li key={task.id}>
              <button
                type="button"
                onClick={() => void openTask(task.id)}
                className="panel-control w-full rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-4 text-left transition-interactive"
              >
                <div className="flex items-center gap-2">
                  <span className="text-15 font-medium text-t1">{task.title}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_BADGE[task.status]}`}>
                    {DEV_TASK_STATUS_LABELS[task.status]}
                  </span>
                  <span className="ml-auto text-xs text-t3">{new Date(task.updatedAt).toLocaleString()}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 text-13 text-t3">
                  <span>{task.kind === 'defect' ? '缺陷' : '需求'}</span>
                  {task.workspaceRoot && <span className="truncate font-mono text-xs">{task.workspaceRoot}</span>}
                </div>
              </button>
            </li>
          ))}
        </ul>
        {tasks.length >= 50 && (
          <p className="text-[11px] text-t3">仅显示最近 50 个任务，更早的任务请用工作台从工作区目录进入。</p>
        )}
      </div>

      {creating && <NewTaskDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewTaskDialog({ onClose }: { onClose: () => void }) {
  const openTask = useDevTaskStore(s => s.openTask);
  const listTasks = useDevTaskStore(s => s.listTasks);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<DevTaskKind>('requirement');
  const [requirement, setRequirement] = useState('');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [permissionMode, setPermissionMode] = useState<'DEFAULT' | 'AUTO_APPROVE'>('DEFAULT');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!title.trim()) { setError('请填写任务标题'); return; }
    setSubmitting(true);
    setError(null);
    try {
      const created = await devTaskApi.create({
        title: title.trim(),
        kind,
        requirement: requirement.trim() || undefined,
        workspaceRoot: workspaceRoot.trim() || undefined,
        permissionMode,
      });
      await listTasks();
      onClose();
      await openTask(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败');
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay2 p-4"
         role="dialog" aria-modal="true" aria-label="新建开发任务">
      <div className="w-full max-w-lg rounded-panel border border-[var(--v2-border-hairline)] bg-surfacev2 p-6 shadow-e3">
        <h3 className="text-xl font-semibold text-t1">新建开发任务</h3>

        <label className="mt-4 block text-13 text-t2">
          标题
          <input
            value={title}
            onChange={e => setTitle(e.target.value)}
            className="mt-1 w-full rounded-sm border border-[var(--v2-border-outline)] bg-sunken2 px-3 py-2 text-15 text-t1 outline-none focus:border-accent2"
            placeholder="例：修复登录 60 秒超时问题"
            autoFocus
          />
        </label>

        <div className="mt-3 flex gap-4 text-13 text-t2">
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={kind === 'requirement'} onChange={() => setKind('requirement')} />
            需求
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={kind === 'defect'} onChange={() => setKind('defect')} />
            缺陷
          </label>
        </div>

        <label className="mt-3 block text-13 text-t2">
          需求 / 缺陷描述
          <textarea
            value={requirement}
            onChange={e => setRequirement(e.target.value)}
            rows={4}
            className="mt-1 w-full resize-y rounded-sm border border-[var(--v2-border-outline)] bg-sunken2 px-3 py-2 text-15 text-t1 outline-none focus:border-accent2"
            placeholder="现象、期望、背景；越具体越好"
          />
        </label>

        <label className="mt-3 block text-13 text-t2">
          工作区目录（可选，容器内路径；留空则稍后在任务里关联）
          <input
            value={workspaceRoot}
            onChange={e => setWorkspaceRoot(e.target.value)}
            className="mt-1 w-full rounded-sm border border-[var(--v2-border-outline)] bg-sunken2 px-3 py-2 font-mono text-13 text-t1 outline-none focus:border-accent2"
            placeholder="/app/workspace/your-project"
          />
        </label>

        <div className="mt-3 text-13 text-t2">
          阶段执行权限
          <div className="mt-1 flex gap-4">
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={permissionMode === 'DEFAULT'}
                     onChange={() => setPermissionMode('DEFAULT')} />
              DEFAULT（推荐，重要操作需人工确认）
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={permissionMode === 'AUTO_APPROVE'}
                     onChange={() => setPermissionMode('AUTO_APPROVE')} />
              AUTO_APPROVE（自动放行，风险自担）
            </label>
          </div>
          {permissionMode === 'AUTO_APPROVE' && (
            <p className="mt-1 text-xs text-warnstrong dark:text-warn">
              注意：AUTO_APPROVE 下文件写入与命令执行不再请求确认，请仅在信任的工作区使用。
            </p>
          )}
          {permissionMode === 'DEFAULT' && (
            <p className="mt-1 text-xs text-t3">
              DEFAULT 下阶段执行可能弹出工具授权，需在 5 分钟内响应；超时该阶段转为受阻（可重试，不丢数据）。
            </p>
          )}
        </div>

        {error && <p className="mt-3 text-13 text-errstrong dark:text-err">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="panel-control min-h-11 rounded-sm px-4 text-13 text-t2">
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={submitting}
            className="panel-control min-h-11 rounded-sm bg-accent2 px-4 text-13 font-medium text-white disabled:opacity-50"
          >
            {submitting ? '创建中…' : '创建任务'}
          </button>
        </div>
      </div>
    </div>
  );
}
