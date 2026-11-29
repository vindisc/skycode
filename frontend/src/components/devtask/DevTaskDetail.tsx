/**
 * 任务详情（单列纵向信息架构）：
 * 任务摘要 → 阶段进度 → 审批/授权 → 阶段工作区（状态/操作/产物卡）→ 次级时间线/资料，
 * 整页只有一个主纵向滚动容器；发言框固定底部、自动增高。
 * <p>
 * 产物可见性：阶段产物按选中阶段过滤并按类型/版本分组，最新版本默认展开；
 * 阶段已通过但无产物给明确空态与诊断提示；刷新失败保留旧数据并给重试入口。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ChevronDown, ChevronRight, FileText, Loader2, Play,
  RefreshCw, RotateCcw, Send, ShieldQuestion, SkipForward,
} from 'lucide-react';
import { devTaskApi } from '../../api/devTaskApi';
import { ackDevTaskInteraction } from '../../hooks/useDevTaskChannel';
import { useDevTaskStore } from '../../store/devTaskStore';
import {
  DEV_TASK_STAGE_LABELS,
  DEV_TASK_STAGE_STATUS_LABELS,
  DEV_TASK_STATUS_LABELS,
  type DevTaskArtifactView,
  type DevTaskEventView,
  type DevTaskStageView,
} from '../../types/devtask';

const STAGE_STATUS_BADGE: Record<string, string> = {
  pending: 'bg-sunken2 text-t3',
  running: 'bg-accent2soft text-accent2strong dark:text-accent2',
  waiting_approval: 'bg-warnsoft text-warnstrong dark:text-warn',
  blocked: 'bg-errsoft text-errstrong dark:text-err',
  passed: 'bg-oksoft text-ok',
  failed: 'bg-errsoft text-errstrong dark:text-err',
  skipped: 'bg-sunken2 text-t3',
};

const ARTIFACT_TYPE_LABELS: Record<string, string> = {
  workspace_map: '工作区地图',
  requirement_summary: '需求摘要',
  design: '技术方案',
  change_summary: '变更摘要',
  test_plan: '测试方案',
  test_evidence: '测试证据',
  acceptance_summary: '验收汇总',
  progress_summary: '进度摘要',
};

function artifactTypeLabel(type: string): string {
  if (ARTIFACT_TYPE_LABELS[type]) return ARTIFACT_TYPE_LABELS[type];
  const base = type.replace(/_structured$/, '');
  const baseLabel = ARTIFACT_TYPE_LABELS[base];
  return baseLabel ? `${baseLabel}·结构化` : type;
}

/** 方案 §4.2.3：默认关注阶段优先级 running → waiting_approval → blocked/failed → 最近完成 → 下一个待执行。 */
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

export function DevTaskDetail() {
  const detail = useDevTaskStore(s => s.detail);
  const loading = useDevTaskStore(s => s.detailLoading);
  const closeTask = useDevTaskStore(s => s.closeTask);
  const refreshDetail = useDevTaskStore(s => s.refreshDetail);
  const actionError = useDevTaskStore(s => s.actionError);
  const setActionError = useDevTaskStore(s => s.setActionError);
  const [busy, setBusy] = useState(false);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [requirementExpanded, setRequirementExpanded] = useState(false);

  const stages = detail?.stages ?? [];
  const focusStage = useMemo(() => pickFocusStage(stages), [stages]);
  const selectedStage = useMemo(
    () => stages.find(s => s.id === selectedStageId) ?? focusStage ?? null,
    [stages, selectedStageId, focusStage],
  );

  // 详情变化时校正手动选择（选中阶段消失则回落自动焦点）
  useEffect(() => {
    if (selectedStageId && !stages.some(s => s.id === selectedStageId)) setSelectedStageId(null);
  }, [stages, selectedStageId]);

  const run = async (label: string, op: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await op();
      await refreshDetail();
    } catch (e) {
      setActionError(`${label}失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !detail) {
    return <div className="flex h-full items-center justify-center text-13 text-t3">加载任务中…</div>;
  }
  if (!detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-15 text-t2">任务不存在或已删除</p>
        <button type="button" onClick={closeTask} className="panel-control min-h-9 rounded-sm px-4 text-13">
          返回任务中心
        </button>
      </div>
    );
  }

  const runningStage = stages.find(s => s.status === 'running');
  const taskTerminal = detail.status === 'completed' || detail.status === 'cancelled';
  const canStart = !!focusStage && !busy && !runningStage && !taskTerminal
    && focusStage.status !== 'passed' && focusStage.status !== 'skipped';

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ── 唯一主纵向滚动容器 ── */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4 md:p-6">
          <button
            type="button"
            onClick={closeTask}
            className="panel-control flex min-h-9 w-fit items-center gap-1.5 rounded-sm px-2 text-13 text-t2"
          >
            <ArrowLeft size={14} aria-hidden />任务中心
          </button>

          {/* 1. 任务摘要 */}
          <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-15 font-semibold text-t1">{detail.title}</h2>
              <span className={`rounded-full px-2 py-0.5 text-xs ${STAGE_STATUS_BADGE[detail.status] ?? 'bg-sunken2 text-t3'}`}>
                {DEV_TASK_STATUS_LABELS[detail.status]}
              </span>
              <span className="rounded-full bg-sunken2 px-2 py-0.5 text-xs text-t3">
                {detail.kind === 'defect' ? '缺陷' : '需求'}
              </span>
              <span className="rounded-full bg-sunken2 px-2 py-0.5 text-xs text-t3">{detail.permissionMode}</span>
            </div>
            {detail.requirement && (
              <div className="mt-2">
                <p className={`whitespace-pre-wrap text-13 text-t3 ${requirementExpanded ? '' : 'line-clamp-3'}`}>
                  {detail.requirement}
                </p>
                {detail.requirement.length > 120 && (
                  <button type="button" onClick={() => setRequirementExpanded(v => !v)}
                          className="mt-1 text-xs text-accent2 hover:underline">
                    {requirementExpanded ? '收起' : '展开全文'}
                  </button>
                )}
              </div>
            )}
            <dl className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-t3">
              <div className="flex min-w-0 gap-1">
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

          {/* 未关联工作区：开始前必须关联 */}
          {!detail.workspaceRoot && !taskTerminal && (
            <AssociateWorkspaceCard disabled={busy} onDone={() => void refreshDetail()} />
          )}

          {/* 2. 阶段进度（chip 流，窄屏自然换行） */}
          <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-4">
            <h3 className="text-13 font-semibold text-t2">阶段进度</h3>
            <ol className="mt-2 flex flex-wrap gap-1.5">
              {stages.map((stage, index) => (
                <li key={stage.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedStageId(stage.id)}
                    aria-pressed={selectedStage?.id === stage.id}
                    className={`flex min-h-9 items-center gap-1.5 rounded-sm border px-2.5 text-13 transition-interactive
                      ${selectedStage?.id === stage.id
                        ? 'border-accent2 bg-accent2soft font-medium text-accent2strong dark:text-accent2'
                        : 'border-[var(--v2-border-hairline)] text-t2 hover:bg-hover2'}`}
                  >
                    <span className="text-xs text-t3">{index + 1}</span>
                    {DEV_TASK_STAGE_LABELS[stage.stageKey]}
                    <span className={`rounded-full px-1.5 py-0.5 text-[11px] ${STAGE_STATUS_BADGE[stage.status]}`}>
                      {DEV_TASK_STAGE_STATUS_LABELS[stage.status]}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canStart}
                onClick={() => focusStage && run('开始阶段', () => devTaskApi.start(detail.id))}
                className="panel-control flex min-h-10 items-center gap-1.5 rounded-sm bg-accent2 px-4 text-13 font-medium text-white disabled:opacity-40"
              >
                <Play size={14} aria-hidden />
                {runningStage ? '阶段执行中…'
                  : canStart && focusStage ? `开始：${DEV_TASK_STAGE_LABELS[focusStage.stageKey]}`
                  : '没有可开始的阶段'}
              </button>
              {taskTerminal && (
                <button
                  type="button"
                  onClick={() => run('归档', () => devTaskApi.archive(detail.id))}
                  className="panel-control min-h-10 rounded-sm px-3 text-13 text-t3"
                >
                  归档任务
                </button>
              )}
            </div>
          </section>

          {/* 3. 审批 / 授权：最需要关注的内容紧随阶段进度 */}
          <ApprovalCard onActed={() => void refreshDetail()} />
          <PendingInteractionCard />

          {actionError && (
            <p className="rounded-md bg-errsoft px-3 py-2 text-13 text-errstrong dark:text-err">{actionError}</p>
          )}

          {/* 4. 阶段工作区：选中阶段的状态、操作与产物 */}
          {selectedStage && (
            <StageWorkspace
              key={selectedStage.id}
              stage={selectedStage}
              busy={busy || !!runningStage || taskTerminal}
              onSkip={stageId => run('跳过阶段', async () => {
                const reason = window.prompt('跳过理由（必填，用于审计）');
                if (!reason || !reason.trim()) throw new Error('必须填写跳过理由');
                await devTaskApi.skipStage(detail.id, stageId, reason.trim());
              })}
              onRetry={stageId => run('重试阶段', async () => {
                await devTaskApi.retryStage(detail.id, stageId);
                useDevTaskStore.getState().scheduleArtifactsRefresh(detail.id);
              })}
            />
          )}

          {/* 5. 次级区：时间线 / 全部资料历史 */}
          <SecondaryTabs />

          {detail.status === 'blocked' && (
            <p className="rounded-md bg-warnsoft px-4 py-3 text-13 text-warnstrong dark:text-warn">
              任务受阻：查看上方受阻阶段的原因与进度摘要，处理后可重新执行该阶段。
            </p>
          )}
        </div>
      </div>

      {/* ── 底部固定发言区 ── */}
      <MessageComposer disabled={!!runningStage || taskTerminal} />
    </div>
  );
}

/** 阶段工作区：状态行 + 操作 + 产物卡（按类型分组、版本区分、最新默认展开）。 */
function StageWorkspace({ stage, busy, onSkip, onRetry }: {
  stage: DevTaskStageView;
  busy: boolean;
  onSkip: (stageId: string) => void;
  onRetry: (stageId: string) => void;
}) {
  const artifacts = useDevTaskStore(s => s.artifacts);
  const artifactsRefreshing = useDevTaskStore(s => s.artifactsRefreshing);
  const artifactsError = useDevTaskStore(s => s.artifactsError);
  const loadArtifacts = useDevTaskStore(s => s.loadArtifacts);
  const currentTaskId = useDevTaskStore(s => s.currentTaskId);

  const stageArtifacts = useMemo(
    () => artifacts.filter(a => a.stageId === stage.id),
    [artifacts, stage.id],
  );
  const groups = useMemo(() => {
    const byType = new Map<string, DevTaskArtifactView[]>();
    for (const artifact of stageArtifacts) {
      const list = byType.get(artifact.artifactType) ?? [];
      list.push(artifact);
      byType.set(artifact.artifactType, list);
    }
    // 组内版本新的在前
    return [...byType.entries()]
      .map(([type, list]) => [type, list.sort((a, b) => b.version - a.version)] as const);
  }, [stageArtifacts]);

  const canSkip = !busy && (stage.status === 'pending' || stage.status === 'failed' || stage.status === 'blocked');
  const canRetry = !busy && (stage.status === 'blocked' || stage.status === 'failed');

  return (
    <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-15 font-semibold text-t1">{DEV_TASK_STAGE_LABELS[stage.stageKey]}</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs ${STAGE_STATUS_BADGE[stage.status]}`}>
          {DEV_TASK_STAGE_STATUS_LABELS[stage.status]}
        </span>
        {stage.attemptCount > 0 && <span className="text-xs text-t3">第 {stage.attemptCount} 次执行</span>}
        {stage.stageKey === 'test_execution' && stage.maxAttempts > 1 && (
          <span className="text-xs text-t3">修复轮 {stage.repairRound}/{stage.maxAttempts}</span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {artifactsRefreshing && <Loader2 size={13} className="animate-spin text-t3" aria-label="产物刷新中" />}
          {canRetry && (
            <button type="button" onClick={() => onRetry(stage.id)} title="重新执行本阶段"
                    className="panel-control flex min-h-9 items-center gap-1 rounded-sm px-2.5 text-13 text-t2">
              <RotateCcw size={13} aria-hidden />重试
            </button>
          )}
          {canSkip && (
            <button type="button" onClick={() => onSkip(stage.id)} title="跳过（需理由）"
                    className="panel-control flex min-h-9 items-center gap-1 rounded-sm px-2.5 text-13 text-t2">
              <SkipForward size={13} aria-hidden />跳过
            </button>
          )}
        </span>
      </div>

      {stage.resultSummary && (
        <p className="mt-2 whitespace-pre-wrap text-13 text-t2">{stage.resultSummary}</p>
      )}
      {stage.skipReason && (
        <p className="mt-2 text-13 text-t3">跳过理由：{stage.skipReason}</p>
      )}

      {artifactsError && (
        <div className="mt-3 flex items-center gap-2 rounded-sm bg-warnsoft px-3 py-2 text-xs text-warnstrong dark:text-warn">
          <span className="min-w-0 flex-1">产物刷新失败：{artifactsError}（以下为上次成功的数据）</span>
          {currentTaskId && (
            <button type="button" onClick={() => void loadArtifacts(currentTaskId)}
                    className="panel-control flex min-h-8 shrink-0 items-center gap-1 rounded-sm px-2 text-xs">
              <RefreshCw size={12} aria-hidden />重试
            </button>
          )}
        </div>
      )}

      {/* 产物卡 */}
      <div className="mt-3 flex flex-col gap-2">
        {groups.length === 0 && (
          <StageArtifactsEmpty stage={stage} hasAnyArtifacts={artifacts.length > 0} />
        )}
        {groups.map(([type, list]) => (
          <ArtifactGroup key={type} type={type} artifacts={list} />
        ))}
      </div>
    </section>
  );
}

/** 阶段已通过但无产物：明确空态 + 诊断线索（不得静默显示 0 条）。 */
function StageArtifactsEmpty({ stage, hasAnyArtifacts }: {
  stage: DevTaskStageView; hasAnyArtifacts: boolean;
}) {
  if (stage.status !== 'passed') {
    return <p className="text-xs text-t3">本阶段暂无产物{stage.status === 'pending' ? '（尚未执行）' : ''}</p>;
  }
  return (
    <div className="rounded-sm border border-dashed border-[var(--v2-border-outline)] bg-sunken2 px-3 py-3 text-13">
      <p className="text-t2">阶段已通过，但没有可读产物。</p>
      <ul className="mt-1 list-disc pl-4 text-xs text-t3">
        <li>本阶段共执行 {stage.attemptCount} 次，结果摘要：{stage.resultSummary || '（无）'}</li>
        {hasAnyArtifacts
          ? <li>其他阶段存在产物——可在下方「资料历史」标签按阶段核对，或重试本阶段重新生成。</li>
          : <li>任务尚无任何产物；可重试本阶段，仍为空则属执行异常（结果未落库），请反馈。</li>}
      </ul>
    </div>
  );
}

/** 同类型产物组：最新版本默认展开，历史版本折叠可展开。 */
function ArtifactGroup({ type, artifacts }: { type: string; artifacts: DevTaskArtifactView[] }) {
  // 注意 Set 构造器需要数组：new Set(string) 会把 id 拆成字符集
  const [expandedIds, setExpandedIds] = useState<Set<string>>(
    () => new Set(artifacts[0]?.id ? [artifacts[0].id] : []));

  const toggle = (id: string) => setExpandedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="rounded-sm border border-[var(--v2-border-hairline)] bg-sunken2">
      <div className="flex items-center gap-2 px-3 py-2 text-13">
        <FileText size={13} className="shrink-0 text-t3" aria-hidden />
        <span className="font-medium text-t1">{artifactTypeLabel(type)}</span>
        <span className="text-xs text-t3">{artifacts.length} 个版本</span>
      </div>
      <ul className="flex flex-col">
        {artifacts.map((artifact, index) => (
          <li key={artifact.id} className="border-t border-[var(--v2-border-hairline)]">
            <button type="button" onClick={() => toggle(artifact.id)}
                    className="panel-control flex w-full items-center gap-2 px-3 py-2 text-left text-13">
              {expandedIds.has(artifact.id)
                ? <ChevronDown size={13} className="shrink-0 text-t3" aria-hidden />
                : <ChevronRight size={13} className="shrink-0 text-t3" aria-hidden />}
              <span className="min-w-0 flex-1 truncate text-t2">{artifact.title}</span>
              {index === 0 && (
                <span className="shrink-0 rounded-full bg-oksoft px-1.5 py-0.5 text-[11px] text-ok">最新</span>
              )}
              <span className="shrink-0 text-xs text-t3">v{artifact.version}</span>
              <span className="shrink-0 text-xs text-t3">{new Date(artifact.createdAt).toLocaleString()}</span>
            </button>
            {expandedIds.has(artifact.id) && artifact.content && (
              <pre className="overflow-x-auto px-3 pb-3 text-xs leading-relaxed text-t2">
                <ArtifactContent value={artifact.content} type={artifact.contentType} />
              </pre>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AssociateWorkspaceCard({ disabled, onDone }: { disabled: boolean; onDone: () => void }) {
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const detail = useDevTaskStore(s => s.detail);
  if (!detail) return null;
  const associate = async () => {
    setBusy(true);
    setError(null);
    try {
      await devTaskApi.associateWorkspace(detail.id, { workspaceRoot: path.trim() });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : '关联失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-md border border-warn/40 bg-surface2 p-4">
      <h3 className="text-13 font-semibold text-t2">关联工作区</h3>
      <p className="mt-1 text-xs text-t3">未关联目录不能开始需求分析。目录可包含多个仓库。</p>
      <div className="mt-2 flex gap-2">
        <input
          value={path}
          onChange={e => setPath(e.target.value)}
          disabled={busy || disabled}
          className="min-w-0 flex-1 rounded-sm border border-[var(--v2-border-outline)] bg-sunken2 px-2.5 py-2 font-mono text-xs text-t1 outline-none focus:border-accent2"
          placeholder="/app/workspace/project"
        />
        <button
          type="button"
          onClick={() => void associate()}
          disabled={busy || disabled || !path.trim()}
          className="panel-control min-h-9 shrink-0 rounded-sm bg-accent2 px-3 text-13 text-white disabled:opacity-40"
        >
          关联
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-errstrong dark:text-err">{error}</p>}
    </div>
  );
}

function ApprovalCard({ onActed }: { onActed: () => void }) {
  const approvals = useDevTaskStore(s => s.approvals);
  const pending = approvals.filter(a => a.status === 'pending');
  const detail = useDevTaskStore(s => s.detail);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<Record<string, string>>({});
  if (!detail) return null;

  const decide = async (approvalId: string, decision: 'approve' | 'reject') => {
    setBusy(true);
    try {
      await devTaskApi.decideApproval(detail.id, approvalId, decision, reason[approvalId]?.trim() || undefined);
      onActed();
    } catch (e) {
      useDevTaskStore.getState().setActionError(`审批失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setBusy(false);
    }
  };

  if (pending.length === 0) return null;
  return (
    <section className="rounded-md border border-warn/50 bg-surface2 p-4">
      <h3 className="flex items-center gap-1.5 text-13 font-semibold text-warnstrong dark:text-warn">
        <ShieldQuestion size={15} aria-hidden />待审批（{pending.length}）
      </h3>
      <ul className="mt-2 flex flex-col gap-3">
        {pending.map(approval => (
          <li key={approval.id} className="rounded-sm border border-[var(--v2-border-hairline)] bg-sunken2 p-3">
            <p className="text-13 text-t1">
              {approval.approvalType === 'completion' ? '任务完成确认'
                : approval.approvalType === 'repair_limit' ? '测试修复轮数超限'
                : approval.approvalType === 'test_exception' ? '测试例外处置'
                : '阶段产物确认'}
            </p>
            {typeof approval.payload.hint === 'string' && (
              <p className="mt-1 text-xs text-t3">{approval.payload.hint}</p>
            )}
            {typeof approval.payload.resultSummary === 'string' && (
              <p className="mt-1 line-clamp-3 text-xs text-t3">{approval.payload.resultSummary}</p>
            )}
            <input
              value={reason[approval.id] ?? ''}
              onChange={e => setReason(r => ({ ...r, [approval.id]: e.target.value }))}
              placeholder="意见 / 驳回理由（可选）"
              className="mt-2 w-full rounded-sm border border-[var(--v2-border-outline)] bg-surface2 px-2.5 py-1.5 text-xs text-t1 outline-none focus:border-accent2"
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide(approval.id, 'approve')}
                className="panel-control min-h-9 flex-1 rounded-sm bg-ok px-3 text-13 font-medium text-white disabled:opacity-40"
              >
                同意
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide(approval.id, 'reject')}
                className="panel-control min-h-9 flex-1 rounded-sm bg-err px-3 text-13 font-medium text-white disabled:opacity-40"
              >
                驳回
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PendingInteractionCard() {
  const pending = useDevTaskStore(s => s.pendingInteractions);
  const detail = useDevTaskStore(s => s.detail);
  const removeInteraction = useDevTaskStore(s => s.removeInteraction);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // 弹出即 ACK（进入 5 分钟决定窗口）
    if (detail && pending.length > 0) {
      for (const interaction of pending) {
        ackDevTaskInteraction(detail.id, interaction.interactionId, interaction.deliveryGeneration);
      }
    }
  }, [detail, pending]);

  if (!detail || pending.length === 0) return null;

  const decide = async (interactionId: string, optionId: string, allow: boolean) => {
    const interaction = pending.find(i => i.interactionId === interactionId);
    if (!interaction) return;
    setBusy(true);
    try {
      await devTaskApi.decideInteraction(detail.id, interactionId, {
        expectedVersion: 0,
        decision: allow ? 'allow' : 'deny',
        optionId,
        operationHash: interaction.operationHash,
        deliveryGeneration: interaction.deliveryGeneration,
      });
      removeInteraction(interactionId);
    } catch (e) {
      useDevTaskStore.getState().setActionError(`授权失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-md border border-err/50 bg-surface2 p-4">
      <h3 className="flex items-center gap-1.5 text-13 font-semibold text-errstrong dark:text-err">
        <ShieldQuestion size={15} aria-hidden />等待授权（{pending.length}）
      </h3>
      <p className="mt-1 text-xs text-t3">
        阶段执行请求的工具授权；超时未决将终止本轮执行（阶段转受阻，可重试）。
      </p>
      <ul className="mt-2 flex flex-col gap-2">
        {pending.map(interaction => (
          <li key={interaction.interactionId}
              className="rounded-sm border border-[var(--v2-border-hairline)] bg-sunken2 p-3">
            <p className="text-13 font-medium text-t1">
              {interaction.prompt.toolName ?? '工具'} · {interaction.prompt.riskLevel ?? ''}
            </p>
            {interaction.prompt.inputSummary && (
              <pre className="mt-1 max-h-24 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-t3">
                {String(interaction.prompt.inputSummary)}
              </pre>
            )}
            <div className="mt-2 flex gap-2">
              {interaction.options.filter(o => o.decision === 'allow').map(option => (
                <button key={option.optionId} type="button" disabled={busy}
                        onClick={() => void decide(interaction.interactionId, option.optionId, true)}
                        className="panel-control min-h-9 flex-1 rounded-sm bg-ok px-3 text-13 font-medium text-white disabled:opacity-40">
                  允许{option.scope && option.scope !== 'once' ? `（${option.scope}）` : ''}
                </button>
              ))}
              <button type="button" disabled={busy}
                      onClick={() => void decide(interaction.interactionId, interaction.options[0]?.optionId ?? '', false)}
                      className="panel-control min-h-9 flex-1 rounded-sm bg-err px-3 text-13 font-medium text-white disabled:opacity-40">
                拒绝
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const EVENT_LABELS: Record<string, string> = {
  task_created: '任务创建',
  task_updated: '任务更新',
  workspace_associated: '工作区已关联',
  stage_started: '阶段开始',
  stage_retry_started: '阶段重试',
  stage_run_finished: '阶段执行结束',
  stage_passed: '阶段通过',
  stage_blocked: '阶段受阻',
  stage_skipped: '阶段跳过',
  stage_reconciled: '阶段对账（中断恢复）',
  test_round_failed: '测试轮未通过',
  approval_requested: '审批请求',
  approval_decided: '审批决定',
  test_exception_recorded: '测试例外记录',
  user_message: '用户发言',
  task_completed: '任务完成',
  task_cancelled: '任务取消',
  task_archived: '任务归档',
};

/** 次级区：时间线与全部资料（主滚动流内的标签页，不产生独立滚动容器）。 */
function SecondaryTabs() {
  const events = useDevTaskStore(s => s.events);
  const artifacts = useDevTaskStore(s => s.artifacts);
  const [tab, setTab] = useState<'timeline' | 'artifacts'>('timeline');
  const [openArtifact, setOpenArtifact] = useState<string | null>(null);

  return (
    <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2">
      <div className="flex items-center gap-1 border-b border-[var(--v2-border-hairline)] px-3 pt-2">
        {(['timeline', 'artifacts'] as const).map(key => (
          <button key={key} type="button"
                  onClick={() => setTab(key)}
                  className={`panel-control min-h-10 rounded-t-sm px-3 text-13 ${tab === key ? 'font-medium text-t1' : 'text-t3'}`}>
            {key === 'timeline' ? '时间线' : `资料历史（${artifacts.length}）`}
          </button>
        ))}
      </div>
      {tab === 'timeline' ? (
        <ol className="p-3">
          {events.length === 0 && <li className="text-13 text-t3">暂无事件</li>}
          {events.map(event => <TimelineRow key={event.id} event={event} />)}
        </ol>
      ) : (
        <div className="p-3">
          {artifacts.length === 0 && <p className="text-13 text-t3">暂无资料</p>}
          <ul className="flex flex-col gap-1">
            {artifacts.map(artifact => (
              <li key={artifact.id}>
                <button type="button"
                        onClick={() => setOpenArtifact(openArtifact === artifact.id ? null : artifact.id)}
                        className="panel-control flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-13">
                  <FileText size={13} className="shrink-0 text-t3" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-t2">{artifact.title}</span>
                  <span className="shrink-0 text-xs text-t3">v{artifact.version}</span>
                  <ChevronRight size={13} className={`shrink-0 text-t3 transition-transform ${openArtifact === artifact.id ? 'rotate-90' : ''}`} aria-hidden />
                </button>
                {openArtifact === artifact.id && artifact.content && (
                  <pre className="overflow-x-auto px-3 pb-3 text-xs leading-relaxed text-t2">
                    <ArtifactContent value={artifact.content} type={artifact.contentType} />
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ArtifactContent({ value, type }: { value: string; type: string }) {
  if (type === 'json') {
    try { return JSON.stringify(JSON.parse(value), null, 2); } catch { /* 展示原文 */ }
  }
  return value;
}

function TimelineRow({ event }: { event: DevTaskEventView }) {
  const icon = event.type === 'user_message' ? '💬'
    : event.type.startsWith('stage') || event.type.startsWith('test') ? '⚙'
    : event.type.startsWith('approval') ? '✅'
    : event.type.startsWith('task') ? '📦' : '•';
  return (
    <li className="flex gap-2.5 py-1.5">
      <span className="mt-0.5 shrink-0 text-xs" aria-hidden>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-13 text-t1">{EVENT_LABELS[event.type] ?? event.type}</span>
          <span className="text-xs text-t3">{new Date(event.createdAt).toLocaleTimeString()}</span>
        </div>
        {event.type === 'user_message' && typeof event.payload.content === 'string' && (
          <p className="mt-0.5 whitespace-pre-wrap text-13 text-t2">{event.payload.content}</p>
        )}
        {typeof event.payload.reason === 'string' && event.payload.reason && (
          <p className="mt-0.5 text-xs text-t3">理由：{event.payload.reason}</p>
        )}
        {typeof event.payload.note === 'string' && event.payload.note && (
          <p className="mt-0.5 text-xs text-t3">{event.payload.note}</p>
        )}
        {event.type === 'stage_blocked' && typeof event.payload.reason === 'string' && (
          <p className="mt-0.5 text-xs text-errstrong dark:text-err">{event.payload.reason}</p>
        )}
      </div>
    </li>
  );
}

/** 底部发言框：自动增高（1~5 行），无 resize 手柄与内嵌滚动条。 */
function MessageComposer({ disabled }: { disabled: boolean }) {
  const detail = useDevTaskStore(s => s.detail);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // 1 行 ~ 5 行（约 120px 上限），超出不再增高
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [text]);

  if (!detail) return null;

  const send = async () => {
    const content = text.trim();
    if (!content) return;
    setBusy(true);
    try {
      await devTaskApi.sendMessage(detail.id, content);
      setText('');
      await useDevTaskStore.getState().loadEventsAfter(detail.id, useDevTaskStore.getState().latestSeq);
    } catch (e) {
      useDevTaskStore.getState().setActionError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shrink-0 border-t border-[var(--v2-border-hairline)] p-3">
      <div className="mx-auto flex max-w-3xl items-end gap-2">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          disabled={disabled}
          placeholder={disabled
            ? '阶段执行期间不支持插话；结束后可补充输入'
            : '补充需求 / 修正方向（进入时间线，作为后续阶段输入）'}
          className="min-h-11 w-full flex-1 resize-none overflow-hidden rounded-sm border border-[var(--v2-border-outline)] bg-sunken2 px-3 py-2.5 text-15 text-t1 outline-none focus:border-accent2 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={disabled || busy || !text.trim()}
          className="panel-control flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-sm bg-accent2 text-white disabled:opacity-40"
          aria-label="发送补充输入"
        >
          <Send size={15} aria-hidden />
        </button>
      </div>
    </div>
  );
}
