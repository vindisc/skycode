/**
 * 左下产物导航：按阶段分组列出产物（类型/版本/最新标记），点击定位中央对应产物。
 * <p>
 * 只做导航与摘要——完整正文仅在中央呈现，不双份渲染；
 * 加载中/空/失败三态分别呈现，失败保留已知数据并提供重试（数据来自 store）。
 */
import { ChevronDown, ChevronRight, FileText, Loader2, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useDevTaskStore } from '../../store/devTaskStore';
import { DEV_TASK_STAGE_LABELS, type DevTaskArtifactView, type DevTaskStageView } from '../../types/devtask';
import { isUserDeliverableArtifact } from './artifactMeta';

const ARTIFACT_TYPE_SHORT: Record<string, string> = {
  workspace_map: '地图',
  requirement_summary: '需求',
  design: '方案',
  change_summary: '变更',
  test_plan: '测试方案',
  test_evidence: '测试证据',
  acceptance_summary: '验收',
  progress_summary: '进度',
};

export function DevTaskArtifactNavigator({ stages, onFocusArtifact, onShowAll }: {
  stages: DevTaskStageView[];
  onFocusArtifact: (artifact: DevTaskArtifactView) => void;
  /** 「查看全部产物」：在中央打开完整资料清单。 */
  onShowAll?: () => void;
}) {
  const artifacts = useDevTaskStore(s => s.artifacts);
  const refreshing = useDevTaskStore(s => s.artifactsRefreshing);
  const error = useDevTaskStore(s => s.artifactsError);
  const loadArtifacts = useDevTaskStore(s => s.loadArtifacts);
  const currentTaskId = useDevTaskStore(s => s.currentTaskId);
  const [collapsedStages, setCollapsedStages] = useState<Set<string>>(new Set());
  const deliverables = useMemo(() => artifacts.filter(isUserDeliverableArtifact), [artifacts]);

  const grouped = useMemo(() => {
    const byStage = new Map<string, DevTaskArtifactView[]>();
    for (const artifact of deliverables) {
      const key = artifact.stageId ?? '';
      const list = byStage.get(key) ?? [];
      list.push(artifact);
      byStage.set(key, list);
    }
    // 按模板阶段顺序排列组；组内最新在前
    type Group = { stage: DevTaskStageView | null; items: DevTaskArtifactView[] };
    const groups: Group[] = stages
      .filter(s => byStage.has(s.id))
      .map(s => ({
        stage: s,
        items: (byStage.get(s.id) ?? []).sort((a, b) => b.version - a.version),
      }));
    if (byStage.has('')) {
      groups.push({ stage: null, items: (byStage.get('') ?? []).sort((a, b) => b.version - a.version) });
    }
    return groups;
  }, [deliverables, stages]);

  const toggleStage = (stageId: string) => setCollapsedStages(prev => {
    const next = new Set(prev);
    if (next.has(stageId)) next.delete(stageId); else next.add(stageId);
    return next;
  });

  return (
    <section className="flex min-h-0 flex-col rounded-md border border-[var(--v2-border-hairline)] bg-surface2">
      <header className="flex items-center gap-1.5 px-3 py-2 text-13">
        <span className="font-semibold text-t2">交付物</span>
        <span className="text-xs text-t3">（{deliverables.length}）</span>
        {refreshing && <Loader2 size={12} className="animate-spin text-t3" aria-label="刷新中" />}
        {currentTaskId && !refreshing && (
          <button type="button" onClick={() => void loadArtifacts(currentTaskId)}
                  className="panel-control ml-auto flex min-h-7 min-w-7 items-center justify-center rounded-sm text-t3"
                  aria-label="刷新产物列表" title="刷新产物列表">
            <RefreshCw size={12} aria-hidden />
          </button>
        )}
      </header>
      {error && (
        <p className="mx-2 mb-1 rounded-sm bg-warnsoft px-2 py-1 text-[11px] text-warnstrong dark:text-warn">
          刷新失败：{error}（以下为上次数据）
        </p>
      )}
      <div className="flex flex-col pb-2">
        {deliverables.length === 0 && !refreshing && !error && (
          <p className="px-3 py-2 text-xs text-t3">阶段完成后，交付物会显示在这里</p>
        )}
        {onShowAll && deliverables.length > 0 && (
          <button type="button" onClick={onShowAll}
                  className="panel-control mx-2 mt-1 flex min-h-9 items-center justify-center gap-1 rounded-sm border border-[var(--v2-border-hairline)] text-xs text-t2">
            查看全部交付物（{deliverables.length}）→
          </button>
        )}
        {grouped.map(({ stage, items }) => {
          const key = stage?.id ?? 'none';
          const collapsed = collapsedStages.has(key);
          return (
            <div key={key} className="border-t border-[var(--v2-border-hairline)] first:border-t-0">
              <button type="button" onClick={() => toggleStage(key)}
                      aria-expanded={!collapsed}
                      className="panel-control flex min-h-9 w-full items-center gap-1 px-3 py-1.5 text-left text-xs text-t3">
                {collapsed
                  ? <ChevronRight size={11} aria-hidden />
                  : <ChevronDown size={11} aria-hidden />}
                <span className="font-medium">{stage ? DEV_TASK_STAGE_LABELS[stage.stageKey] : '未关联阶段'}</span>
                <span className="ml-auto">{items.length}</span>
              </button>
              <ul>
                {(!collapsed ? items : []).map((artifact, index) => (
                    <li key={artifact.id}>
                      <button type="button"
                              onClick={() => onFocusArtifact(artifact)}
                              className="panel-control flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs text-t2 hover:bg-hover2">
                        <FileText size={11} className="shrink-0 text-t3" aria-hidden />
                        <span className="min-w-0 flex-1 truncate" title={artifact.title}>
                          {ARTIFACT_TYPE_SHORT[artifact.artifactType.replace(/_structured$/, '')] ?? '产物'}
                          {' '}v{artifact.version}
                          {artifact.artifactType.endsWith('_structured') ? '·结构化' : ''}
                        </span>
                        {index === 0 && (
                          <span className="shrink-0 rounded-full bg-oksoft px-1 py-px text-[10px] text-ok">新</span>
                        )}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
