/**
 * 开发任务工作台（新面板）。
 * <p>
 * 与旧聊天工作台完全隔离：激活时替换主区渲染，退出回到原状；
 * 不读取/不迁移聊天会话状态。数据源：/api/dev-tasks + 任务用户队列。
 */
import { ListChecks, X } from 'lucide-react';
import { useDevTaskStore } from '../../store/devTaskStore';
import { useDevTaskChannel } from '../../hooks/useDevTaskChannel';
import { DevTaskTaskList } from './DevTaskTaskList';
import { DevTaskDetail } from './DevTaskDetail';

export function DevTaskWorkbench() {
  const currentTaskId = useDevTaskStore(s => s.currentTaskId);
  const closePanel = useDevTaskStore(s => s.closePanel);
  // 同一 STOMP 连接上的任务订阅（含重连恢复与滞留交互补投）
  useDevTaskChannel(currentTaskId);

  return (
    <div className="flex h-full min-h-0 flex-col bg-app2">
      <header className="flex items-center gap-3 border-b border-[var(--v2-border-hairline)] px-4 py-2.5 md:px-6">
        <ListChecks size={18} className="shrink-0 text-accent2" aria-hidden />
        <h1 className="text-15 font-semibold text-t1">开发任务</h1>
        <span className="hidden text-13 text-t3 md:inline">需求 → 方案 → 实现 → 测试 → 验收</span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={closePanel}
            className="panel-control flex min-h-9 items-center gap-1.5 rounded-sm px-3 text-13 text-t2"
            aria-label="返回聊天工作台"
            title="返回聊天工作台（聊天数据不受影响）"
          >
            <X size={15} aria-hidden />
            <span className="hidden md:inline">返回聊天</span>
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">
        {currentTaskId ? <DevTaskDetail /> : <DevTaskTaskList />}
      </div>
    </div>
  );
}
