/**
 * 开发任务工作台（新面板）外壳。
 * <p>
 * - 自带顶栏（标题 + 返回聊天 + 紧凑工具菜单），DevTask 模式下 AppLayout 不再渲染全局 Header；
 * - 与旧聊天工作台完全隔离：激活时替换主区渲染，退出回到原状；
 * - 阶段/产物查看选择在此提升持有：工作流图、产物导航与中央工作区共享同一选择，
 *   用户手动选择不被焦点优先级抢回，任务切换时统一重置。
 */
import { useEffect, useState } from 'react';
import { ListChecks, X } from 'lucide-react';
import { useDevTaskStore } from '../../store/devTaskStore';
import { useDevTaskChannel } from '../../hooks/useDevTaskChannel';
import { DevTaskTaskList } from './DevTaskTaskList';
import { DevTaskDetail } from './DevTaskDetail';
import { DevTaskToolbarMenu } from './DevTaskToolbarMenu';
import type { DevTaskArtifactView } from '../../types/devtask';

/** 产物定位请求：选中阶段并展开对应产物。 */
export interface ArtifactFocus {
  stageId: string;
  artifactId: string;
  /** 自增序号：重复点击同一产物也能重新定位。 */
  nonce: number;
}

/** 图查看焦点：阶段节点与判断菱形是两个独立焦点（方案 §4.1）。 */
export type SelectedNode =
  | { kind: 'stage'; stageId: string }
  | { kind: 'gate'; gateId: 'gate:design' | 'gate:test_plan'; }

export function DevTaskWorkbench() {
  const currentTaskId = useDevTaskStore(s => s.currentTaskId);
  const detail = useDevTaskStore(s => s.detail);
  const closePanel = useDevTaskStore(s => s.closePanel);
  const [selectedNode, setSelectedNode] = useState<SelectedNode | null>(null);
  const [artifactFocus, setArtifactFocus] = useState<ArtifactFocus | null>(null);
  // 同一 STOMP 连接上的任务订阅（含重连恢复与滞留交互补投）
  useDevTaskChannel(currentTaskId);

  // 任务切换：重置查看选择（阶段/判断焦点与产物焦点）
  const detailTaskId = detail?.id;
  useEffect(() => {
    setSelectedNode(null);
    setArtifactFocus(null);
  }, [detailTaskId]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-app2">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--v2-border-hairline)] px-3 md:px-4">
        <ListChecks size={17} className="shrink-0 text-accent2" aria-hidden />
        <h1 className="text-14 font-semibold text-t1">开发任务</h1>
        <button
          type="button"
          onClick={closePanel}
          className="panel-control ml-auto flex min-h-9 items-center gap-1.5 rounded-sm px-2.5 text-13 text-t2"
          aria-label="返回聊天工作台"
          title="返回聊天工作台（聊天数据不受影响）"
        >
          <X size={14} aria-hidden />
          <span className="hidden md:inline">返回聊天</span>
        </button>
        <DevTaskToolbarMenu />
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">
        {currentTaskId
          ? <DevTaskDetail
              selectedNode={selectedNode}
              onSelectNode={setSelectedNode}
              artifactFocus={artifactFocus}
              onFocusArtifact={(artifact: DevTaskArtifactView) => setArtifactFocus(prev => ({
                stageId: artifact.stageId ?? '',
                artifactId: artifact.id,
                nonce: (prev?.nonce ?? 0) + 1,
              }))}
            />
          : <DevTaskTaskList />}
      </div>
    </div>
  );
}
