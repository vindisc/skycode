/**
 * 任务详情（空间型工作台）：
 * 左栏（任务概览 + 产物导航）｜中央（阶段工作区/审批/授权/时间线）｜右栏（完整工作流图），
 * 由 DevTaskWorkspaceLayout 按 ≥1440 三栏 / 中小屏单列流承载；整页唯一主纵向滚动容器；
 * 发言框固定底部、自动增高。查看选择（阶段/产物焦点）由 DevTaskWorkbench 提升持有。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ChevronDown, ChevronRight, FileText, Loader2, Play,
  RefreshCw, RotateCcw, Send, ShieldQuestion, SkipForward,
} from 'lucide-react';
import { devTaskApi } from '../../api/devTaskApi';
import { ackDevTaskInteraction } from '../../hooks/useDevTaskChannel';
import { useDevTaskStore } from '../../store/devTaskStore';
import {
  DEV_TASK_STAGE_LABELS,
  DEV_TASK_STAGE_STATUS_LABELS,
  type DevTaskApprovalView,
  type DevTaskArtifactView,
  type DevTaskEventView,
  type DevTaskPendingInteraction,
  type DevTaskStageView,
} from '../../types/devtask';
import { pickFocusStage } from './stageSelection';
import { resolveGate } from './workflowModel';
import { artifactTypeLabel, isUserDeliverableArtifact } from './artifactMeta';
import { DevTaskWorkspaceLayout } from './DevTaskWorkspaceLayout';
import { DevTaskOverviewPanel } from './DevTaskOverviewPanel';
import { DevTaskArtifactNavigator } from './DevTaskArtifactNavigator';
import { DevTaskWorkflowMap } from './DevTaskWorkflowMap';
import { DevTaskGateDecisionCard } from './DevTaskGateDecisionCard';
import { DevTaskTestCaseTrace } from './DevTaskTestCaseTrace';
import { GATES } from './workflowModel';
import type { ArtifactFocus, SelectedNode } from './DevTaskWorkbench';
import { ElicitationDialog } from '../dialog/ElicitationDialog';

export { pickFocusStage } from './stageSelection';

const STAGE_STATUS_BADGE: Record<string, string> = {
  pending: 'bg-sunken2 text-t3',
  running: 'bg-accent2-soft text-accent2-strong dark:text-accent2',
  waiting_approval: 'bg-warnsoft text-warnstrong dark:text-warn',
  blocked: 'bg-errsoft text-errstrong dark:text-err',
  passed: 'bg-oksoft text-ok',
  failed: 'bg-errsoft text-errstrong dark:text-err',
  skipped: 'bg-sunken2 text-t3',
};

function readableStageReason(reason: string) {
  return reason === 'decision_deadline_exceeded' ? '等待工具授权超时' : reason;
}

export function DevTaskDetail({ selectedNode, onSelectNode, artifactFocus, onFocusArtifact }: {
  selectedNode: SelectedNode | null;
  onSelectNode: (node: SelectedNode) => void;
  artifactFocus: ArtifactFocus | null;
  onFocusArtifact: (artifact: DevTaskArtifactView) => void;
}) {
  const detail = useDevTaskStore(s => s.detail);
  const loading = useDevTaskStore(s => s.detailLoading);
  const openError = useDevTaskStore(s => s.openError);
  const openErrorStatus = useDevTaskStore(s => s.openErrorStatus);
  const openTask = useDevTaskStore(s => s.openTask);
  const currentTaskId = useDevTaskStore(s => s.currentTaskId);
  const closeTask = useDevTaskStore(s => s.closeTask);
  const refreshDetail = useDevTaskStore(s => s.refreshDetail);
  const actionError = useDevTaskStore(s => s.actionError);
  const setActionError = useDevTaskStore(s => s.setActionError);
  const [busy, setBusy] = useState(false);
  const [secondaryTab, setSecondaryTab] = useState<'timeline' | 'artifacts'>('timeline');
  const approvals = useDevTaskStore(s => s.approvals);
  const centerScrollRef = useRef<HTMLDivElement>(null);
  const approvalSectionRef = useRef<HTMLElement>(null);
  const interactionSectionRef = useRef<HTMLElement>(null);
  const pendingInteractions = useDevTaskStore(s => s.pendingInteractions);
  const hasQuestion = pendingInteractions.some(interaction => interaction.interactionType === 'elicitation');
  // 无归属阶段的产物（阶段行被删后 stageId 为空）无法在工作区定位 → 打开「资料历史」
  const focusWithoutStage = artifactFocus !== null && artifactFocus.stageId === '';
  useEffect(() => {
    if (focusWithoutStage) setSecondaryTab('artifacts');
  }, [focusWithoutStage]);

  const stages = detail?.stages ?? [];
  const focusStage = useMemo(() => pickFocusStage(stages), [stages]);
  // 阶段焦点：显式选中的 stage 节点，否则回落到焦点阶段（首次进入按优先级选中）
  const selectedStage = useMemo(
    () => (selectedNode?.kind === 'stage'
      ? stages.find(s => s.id === selectedNode.stageId)
      : undefined) ?? focusStage ?? null,
    [stages, selectedNode, focusStage],
  );
  // 判断焦点：仅当显式选中 gate 节点时中央显示决策卡（不被兜底抢占）
  const selectedGate = selectedNode?.kind === 'gate' ? selectedNode.gateId : null;
  const selectStage = (stageId: string) => onSelectNode({ kind: 'stage', stageId });
  const scrollCenterTo = (target: HTMLElement | null) => {
    const container = centerScrollRef.current;
    if (!container || !target) return;
    if (container.scrollHeight <= container.clientHeight + 1) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    container.scrollTo({ top: Math.max(0, top - container.clientHeight / 3), behavior: 'smooth' });
  };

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
        {openError && openErrorStatus !== 404
          ? <p className="text-15 text-errstrong dark:text-err">任务加载失败：{openError}</p>
          : <p className="text-15 text-t2">任务不存在或已删除</p>}
        <div className="flex gap-2">
          {openError && openErrorStatus !== 404 && currentTaskId && (
            <button type="button" onClick={() => void openTask(currentTaskId)}
                    className="panel-control min-h-9 rounded-sm px-4 text-13">
              重试
            </button>
          )}
          <button type="button" onClick={closeTask} className="panel-control min-h-9 rounded-sm px-4 text-13">
            返回任务中心
          </button>
        </div>
      </div>
    );
  }

  const runningStage = stages.find(s => s.status === 'running');
  const taskTerminal = detail.status === 'completed' || detail.status === 'cancelled';
  const pendingApprovals = approvals.filter(a => a.status === 'pending');
  const hasPendingApproval = !taskTerminal && (pendingApprovals.length > 0 || detail.status === 'waiting_approval'
    || stages.some(stage => stage.status === 'waiting_approval'));
  const canStart = !!focusStage && !runningStage && !hasPendingApproval && !taskTerminal
    && focusStage.status === 'pending';
  const pendingApprovalStage = pendingApprovals.find(a => a.stageId)?.stageId;
  const approvalStage = stages.find(stage => stage.id === pendingApprovalStage)
    ?? stages.find(stage => stage.status === 'waiting_approval') ?? focusStage;
  const approvalLabel = pendingApprovals.some(a => a.approvalType === 'completion') ? '任务完成确认'
    : approvalStage ? DEV_TASK_STAGE_LABELS[approvalStage.stageKey] : '任务';
  const openApproval = () => {
    if (approvalStage) selectStage(approvalStage.id);
    requestAnimationFrame(() => scrollCenterTo(approvalSectionRef.current));
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DevTaskWorkspaceLayout
        /* ── 左栏 ── */
        overview={<DevTaskOverviewPanel onOpenApproval={openApproval} onOpenInteraction={() => scrollCenterTo(interactionSectionRef.current)} />}
        navigator={(
            <DevTaskArtifactNavigator key={detail.id} stages={stages} focusStageId={selectedStage?.id ?? focusStage?.id ?? null}
                                      onFocusArtifact={onFocusArtifact} />
          )}
        /* ── 右栏 ── */
        workflow={(
          <DevTaskWorkflowMap stages={stages} selectedNode={selectedNode}
                              currentStageKey={detail.currentStageKey} testOnly={detail.testOnly}
                              onSelectNode={onSelectNode} orientation="vertical" />
        )}
        workflowBar={(
          <DevTaskWorkflowMap stages={stages} selectedNode={selectedNode}
                              currentStageKey={detail.currentStageKey} testOnly={detail.testOnly}
                              onSelectNode={onSelectNode} orientation="horizontal" />
        )}
        /* ── 中央 ── */
        centerRef={centerScrollRef}
        center={(
          <>
            {!detail.workspaceRoot && !taskTerminal && (
              <AssociateWorkspaceCard disabled={busy} onDone={() => void refreshDetail()} />
            )}

            {/* 主操作随任务状态变化；审批优先于阶段启动 */}
            <section className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-3" aria-live="polite">
              {hasPendingApproval ? (
                <>
                  <span className="flex min-h-10 items-center gap-2 rounded-sm bg-warnsoft px-3 text-13 font-medium text-warnstrong dark:text-warn">
                    {approvalLabel} · 待你审批
                  </span>
                  <button type="button" onClick={openApproval}
                          className="panel-control min-h-10 rounded-sm bg-accent2 px-4 text-13 font-medium text-white">
                    查看审批
                  </button>
                </>
              ) : pendingInteractions.length > 0 && !taskTerminal ? (
                <>
                  <span className="px-2 text-13 font-medium text-warnstrong dark:text-warn">{hasQuestion ? '等待回答' : '等待工具授权'}</span>
                  <button type="button" onClick={() => {
                    scrollCenterTo(interactionSectionRef.current);
                  }} className="panel-control min-h-10 rounded-sm bg-accent2 px-4 text-13 font-medium text-white">{hasQuestion ? '查看提问' : '查看授权'}</button>
                </>
              ) : runningStage ? (
                <span className="flex min-h-10 items-center gap-2 px-2 text-13 font-medium text-accent2-strong dark:text-accent2">
                  <Loader2 size={15} className="animate-spin" aria-hidden />正在进行：{DEV_TASK_STAGE_LABELS[runningStage.stageKey]}
                </span>
              ) : canStart && focusStage ? (
                  <button type="button" disabled={busy || !detail.workspaceRoot} onClick={() => void run('开始阶段', () => devTaskApi.start(detail.id))}
                        className="panel-control flex min-h-10 items-center gap-1.5 rounded-sm bg-accent2 px-4 text-13 font-medium text-white disabled:opacity-40">
                  {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Play size={14} aria-hidden />}开始：{DEV_TASK_STAGE_LABELS[focusStage.stageKey]}
                </button>
              ) : focusStage && (focusStage.status === 'blocked' || focusStage.status === 'failed') && !taskTerminal ? (
                <>
                  <span className="px-2 text-13 text-errstrong dark:text-err">{DEV_TASK_STAGE_LABELS[focusStage.stageKey]} · 受阻</span>
                  <button type="button" onClick={() => selectStage(focusStage.id)} className="panel-control min-h-10 rounded-sm px-3 text-13 text-t2">查看受阻阶段</button>
                </>
              ) : taskTerminal ? (
                <span className="flex min-h-10 items-center px-2 text-13 font-medium text-t2">{detail.status === 'completed' ? '任务已完成' : '任务已取消'}</span>
              ) : (
                <span className="flex min-h-10 items-center px-2 text-13 text-t3">当前没有可执行阶段</span>
              )}
              {taskTerminal && (
                <button type="button"
                        onClick={() => run('归档', async () => {
                          await devTaskApi.archive(detail.id);
                          closeTask(); // 归档成功回任务中心（列表不含已归档任务，不再二次点击报冲突）
                        })}
                        className="panel-control min-h-9 rounded-sm px-3 text-13 text-t3">
                  归档任务
                </button>
              )}
            </section>

            {/* 审批 / 授权：最需要关注的内容 */}
            <ApprovalCard sectionRef={approvalSectionRef} waiting={hasPendingApproval} onTestStarted={selectStage} />
            <PendingInteractionCard sectionRef={interactionSectionRef} />

            {actionError && (
              <p className="rounded-md bg-errsoft px-3 py-2 text-13 text-errstrong dark:text-err">{actionError}</p>
            )}

            {/* 判断焦点：中央统一分支决策卡（是=阶段级 start / 否=理由 skip） */}
            {!detail.testOnly && selectedGate && (() => {
              const info = GATES.find(g => g.id === selectedGate);
              if (!info) return null;
              return (
                <DevTaskGateDecisionCard
                  stage={stages.find(st => st.stageKey === info.stageKey)}
                  onVisitStage={selectStage}
                />
              );
            })()}

            {/* 判断详情：选中可跳过阶段（技术方案/测试方案）时展示其判断状态 */}
            {!detail.testOnly && selectedStage && (selectedStage.stageKey === 'design' || selectedStage.stageKey === 'test_plan') && (
              <GateNotice stage={selectedStage} currentStageKey={detail.currentStageKey} />
            )}

            {/* 选中阶段工作区（含产物卡与焦点定位） */}
            {selectedStage && (
              <StageWorkspace
                key={selectedStage.id}
                stage={selectedStage}
                busy={busy || !!runningStage || hasPendingApproval || taskTerminal}
                focusArtifactId={artifactFocus?.stageId === selectedStage.id ? artifactFocus.artifactId : null}
                focusNonce={artifactFocus?.stageId === selectedStage.id ? artifactFocus.nonce : 0}
                testOnly={!!detail.testOnly}
                onSkip={stageId => {
                  const reason = window.prompt('跳过理由（必填，用于审计）');
                  if (!reason || !reason.trim()) return; // 取消/未填理由：静默返回，不算失败
                  void run('跳过阶段', () => devTaskApi.skipStage(detail.id, stageId, reason.trim()));
                }}
                onRetry={stageId => run('重试阶段', async () => {
                  await devTaskApi.retryStage(detail.id, stageId);
                  useDevTaskStore.getState().scheduleArtifactsRefresh(detail.id);
                })}
              />
            )}

            <SecondaryTabs activeTab={secondaryTab} onTabChange={setSecondaryTab} />

            {detail.status === 'blocked' && (
              <p className="rounded-md bg-warnsoft px-4 py-3 text-13 text-warnstrong dark:text-warn">
                任务受阻：查看受阻阶段的原因与进度摘要，处理后可重新执行该阶段。
              </p>
            )}
          </>
        )}
      />

      {/* ── 底部固定发言区 ── */}
      <MessageComposer disabled={!!runningStage || taskTerminal} />
    </div>
  );
}

/** 判断详情条：菱形判断的问题、分支状态与理由（只读投影，操作在阶段工作区）。 */
function GateNotice({ stage, currentStageKey }: {
  stage: DevTaskStageView;
  currentStageKey: string | null;
}) {
  const gate = resolveGate(stage, currentStageKey);
  const stateText = gate.state === 'unreached' ? '未到达（前置阶段完成后再判断）'
    : gate.state === 'pending-judgment' ? '待判断：可在下方阶段操作中选择开始（=是）或跳过并填写理由（=否）'
    : gate.state === 'yes' ? '已选择「是」：进入该阶段'
    : `已选择「否」：本任务跳过该阶段${gate.noReason ? `（理由：${gate.noReason}）` : '（未记录理由）'}`;
  return (
    <section className="flex items-start gap-2 rounded-md border border-[var(--v2-border-hairline)] bg-sunken2 px-3 py-2 text-xs">
      <span aria-hidden className="mt-px shrink-0 text-t3">◇</span>
      <p className="min-w-0 flex-1 text-t2">
        <span className="font-medium text-t1">{gate.info.question}</span>
        <span className="mx-1.5 text-t3">·</span>
        {stateText}
      </p>
    </section>
  );
}

/** 阶段工作区：状态行 + 操作 + 产物卡（类型分组、版本区分、支持外部焦点定位展开）。 */
function StageWorkspace({ stage, busy, focusArtifactId, focusNonce, onSkip, onRetry, testOnly }: {
  stage: DevTaskStageView;
  busy: boolean;
  focusArtifactId: string | null;
  focusNonce: number;
  onSkip: (stageId: string) => void;
  onRetry: (stageId: string) => void;
  testOnly: boolean;
}) {
  const artifacts = useDevTaskStore(s => s.artifacts);
  const artifactsRefreshing = useDevTaskStore(s => s.artifactsRefreshing);
  const artifactsError = useDevTaskStore(s => s.artifactsError);
  const loadArtifacts = useDevTaskStore(s => s.loadArtifacts);
  const currentTaskId = useDevTaskStore(s => s.currentTaskId);

  const stageArtifacts = useMemo(
    () => artifacts.filter(a => a.stageId === stage.id && isUserDeliverableArtifact(a)),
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

  const canSkip = !testOnly && !busy && (stage.status === 'pending' || stage.status === 'failed' || stage.status === 'blocked');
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
        <p className="mt-2 whitespace-pre-wrap text-13 text-t2">
          {stage.status === 'running' && <span className="text-t3">上次执行 · </span>}
          {readableStageReason(stage.resultSummary)}
        </p>
      )}
      {stage.skipReason && (
        <p className="mt-2 text-13 text-t3">跳过理由：{stage.skipReason}</p>
      )}
      {testOnly && stage.stageKey === 'test_execution' && stage.status === 'failed' && (
        <p className="mt-2 text-13 text-t2">核对失败证据，修复后点击「重试」复测。</p>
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
          artifactsRefreshing ? <p role="status" className="text-xs text-t3">正在加载本阶段产物…</p>
            : !artifactsError && <StageArtifactsEmpty stage={stage} hasAnyArtifacts={artifacts.length > 0} />
        )}
        {groups.map(([type, list]) => (
          <ArtifactGroup key={type} type={type} artifacts={list}
                         focusArtifactId={focusArtifactId} focusNonce={focusNonce} />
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
          ? <li>其他阶段存在产物——可在左侧产物导航或下方「资料历史」核对，或重试本阶段重新生成。</li>
          : <li>任务尚无任何产物；可重试本阶段，仍为空则属执行异常（结果未落库），请反馈。</li>}
      </ul>
    </div>
  );
}

/** 同类型产物组：最新版本默认展开；外部焦点（产物导航点击）定位并展开。 */
function ArtifactGroup({ type, artifacts, focusArtifactId, focusNonce }: {
  type: string;
  artifacts: DevTaskArtifactView[];
  focusArtifactId: string | null;
  focusNonce: number;
}) {
  // 注意 Set 构造器需要数组：new Set(string) 会把 id 拆成字符集
  const [expandedIds, setExpandedIds] = useState<Set<string>>(
    () => new Set(artifacts[0]?.id ? [artifacts[0].id] : []));
  const artifactIds = artifacts.map(a => a.id).join('|');
  useEffect(() => {
    setExpandedIds(prev => {
      const existing = new Set(artifacts.map(a => a.id));
      const retained = [...prev].filter(id => existing.has(id));
      if (artifacts[0]?.id && !retained.includes(artifacts[0].id)) retained.unshift(artifacts[0].id);
      return new Set(retained);
    });
  }, [artifactIds]);
  const groupRef = useRef<HTMLDivElement>(null);

  // 焦点定位：导航点击的产物属于本组时展开并滚动到可见；
  // 以 (artifactId, nonce) 记账——重复点击可重新定位，产物刷新不再把用户拽回去
  const lastFocusRef = useRef('');
  useEffect(() => {
    if (!focusArtifactId) return;
    const focusKey = `${focusArtifactId}#${focusNonce}`;
    if (lastFocusRef.current === focusKey) return;
    if (!artifacts.some(a => a.id === focusArtifactId)) return;
    lastFocusRef.current = focusKey;
    setExpandedIds(prev => new Set([...prev, focusArtifactId]));
    requestAnimationFrame(() => {
      groupRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [focusArtifactId, focusNonce, artifacts]);

  const toggle = (id: string) => setExpandedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div ref={groupRef} className="rounded-sm border border-[var(--v2-border-hairline)] bg-sunken2">
      <div className="flex items-center gap-2 px-3 py-2 text-13">
        <FileText size={13} className="shrink-0 text-t3" aria-hidden />
        <span className="font-medium text-t1">{artifactTypeLabel(type)}</span>
        <span className="text-xs text-t3">{artifacts.length}{type === 'test_case_trace' ? ' 次记录' : ' 个版本'}</span>
      </div>
      <ul className="flex flex-col">
        {artifacts.map((artifact, index) => (
          <li key={artifact.id} id={`devtask-artifact-${artifact.id}`}
              className="border-t border-[var(--v2-border-hairline)]">
            <button type="button" onClick={() => toggle(artifact.id)} aria-expanded={expandedIds.has(artifact.id)}
                    className="panel-control flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left text-13">
              {expandedIds.has(artifact.id)
                ? <ChevronDown size={13} className="shrink-0 text-t3" aria-hidden />
                : <ChevronRight size={13} className="shrink-0 text-t3" aria-hidden />}
              <span className="min-w-0 flex-1 truncate text-t2">{artifact.title}</span>
              {index === 0 && (
                <span className="shrink-0 rounded-full bg-oksoft px-1.5 py-0.5 text-[11px] text-ok">最新</span>
              )}
              {type !== 'test_case_trace' && <span className="shrink-0 text-xs text-t3">v{artifact.version}</span>}
              <span className="shrink-0 text-xs text-t3">{new Date(artifact.createdAt).toLocaleString()}</span>
            </button>
            {expandedIds.has(artifact.id) && artifact.content && (
              <div className="min-w-0 overflow-hidden px-3 pb-3 text-xs leading-relaxed text-t2">
                <ArtifactContent artifact={artifact} />
              </div>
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
      <p className="mt-1 text-xs text-t3">先关联目录再开始任务。目录可包含多个仓库。</p>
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

function ApprovalCard({ sectionRef, waiting, onTestStarted }: {
  sectionRef: RefObject<HTMLElement>; waiting: boolean; onTestStarted: (stageId: string) => void;
}) {
  const approvals = useDevTaskStore(s => s.approvals);
  const pending = approvals.filter(a => a.status === 'pending');
  const detail = useDevTaskStore(s => s.detail);
  const artifacts = useDevTaskStore(s => s.artifacts);
  const artifactsRefreshing = useDevTaskStore(s => s.artifactsRefreshing);
  const artifactsError = useDevTaskStore(s => s.artifactsError);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [reason, setReason] = useState<Record<string, string>>({});
  if (!detail) return null;

  const refresh = async () => {
    const store = useDevTaskStore.getState();
    if (store.currentTaskId !== detail.id) return;
    await Promise.all([store.refreshDetail(), store.loadApprovals(detail.id)]);
  };

  const decide = async (approval: DevTaskApprovalView, decision: 'approve' | 'reject', nextStage?: DevTaskStageView) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    const { setActionError } = useDevTaskStore.getState();
    setActionError(null);
    let approved = false;
    try {
      const decided = await devTaskApi.decideApproval(detail.id, approval.id, decision,
        reason[approval.id]?.trim() || undefined, approval.version);
      approved = decided.status === 'approved';
      if (approved && nextStage) {
        await devTaskApi.startStage(detail.id, nextStage.id);
        if (useDevTaskStore.getState().currentTaskId === detail.id) onTestStarted(nextStage.id);
      }
    } catch (e) {
      if (useDevTaskStore.getState().currentTaskId === detail.id) {
        const message = e instanceof Error ? e.message : '未知错误';
        setActionError(approved
          ? `测试方案已确认，未能确认测试是否启动。请查看测试执行状态。${message}`
          : `审批失败：${message}`);
      }
    } finally {
      await refresh();
      submitting.current = false;
      setBusy(false);
    }
  };

  if (pending.length === 0 && !waiting) return null;
  return (
    <section ref={sectionRef} id="devtask-approvals" className="scroll-mt-6 rounded-md border border-warn/50 bg-surface2 p-4">
      <h3 className="flex items-center gap-1.5 text-13 font-semibold text-warnstrong dark:text-warn">
        <ShieldQuestion size={15} aria-hidden />待审批（{pending.length}）
      </h3>
      {pending.length === 0 && (
        <div className="mt-2 flex items-center gap-3 text-13 text-t2">
          <span>审批信息同步中</span>
          <button type="button" onClick={() => void refresh()} className="panel-control min-h-9 rounded-sm px-3 text-accent2">刷新审批</button>
        </div>
      )}
      <ul className="mt-2 flex flex-col gap-3">
        {pending.map(approval => {
          const stage = detail.stages.find(candidate => candidate.id === approval.stageId);
          const reviewId = approval.payload.reviewArtifactId;
          const attempt = approval.payload.attempt;
          const artifactType = stage?.stageKey === 'design' ? 'design'
            : stage?.stageKey === 'test_plan' ? 'test_plan'
            : approval.approvalType === 'repair_limit' ? 'test_evidence' : 'acceptance_summary';
          // 迁移前的审批可用既有产物命名匹配轮次，避免误把上一次方案当作当前方案。
          const requiresArtifact = typeof reviewId === 'string' || approval.approvalType === 'stage_result'
            || approval.approvalType === 'repair_limit'
            || (approval.approvalType === 'completion' && typeof attempt === 'number' && !!stage);
          const reviewArtifact = artifacts.find(artifact => artifact.stageId === approval.stageId
            && (typeof reviewId === 'string' ? artifact.id === reviewId
              : artifact.artifactType === artifactType
                && (typeof attempt !== 'number' || artifact.title.endsWith(`（第 ${attempt} 次）`))));
          const canDecide = !requiresArtifact || !!reviewArtifact?.content?.trim();
          const nextStage = approval.approvalType === 'stage_result' && stage?.stageKey === 'test_plan' && detail.workspaceRoot
            ? detail.stages.find(candidate => candidate.stageKey === 'test_execution' && candidate.status === 'pending') : undefined;
          const latestTestEvidence = approval.approvalType === 'completion'
            ? artifacts.find(artifact => artifact.artifactType === 'test_case_trace')
              ?? artifacts.find(artifact => artifact.artifactType === 'test_evidence') : undefined;
          return (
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
              {!reviewArtifact && typeof approval.payload.resultSummary === 'string' && (
                <p className="mt-1 line-clamp-3 text-xs text-t3">{approval.payload.resultSummary}</p>
              )}
              {reviewArtifact?.content && (
                <details open className="mt-2 rounded-sm border border-[var(--v2-border-hairline)] bg-surface2">
                  <summary className="panel-control min-h-10 cursor-pointer px-3 py-2 text-13 font-medium">{artifactTypeLabel(reviewArtifact.artifactType)}</summary>
                  <div className="min-w-0 px-3 pb-3 text-xs text-t2"><ArtifactContent artifact={reviewArtifact} /></div>
                </details>
              )}
              {latestTestEvidence?.content && (
                <details className="mt-2 rounded-sm border border-[var(--v2-border-hairline)] bg-surface2">
                  <summary className="panel-control min-h-10 cursor-pointer px-3 py-2 text-13">最近一次测试执行证据</summary>
                  <div className="min-w-0 px-3 pb-3 text-xs text-t2"><ArtifactContent artifact={latestTestEvidence} /></div>
                </details>
              )}
              {!canDecide && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-t3">
                  <span role="status">{artifactsRefreshing ? '正在同步审批材料…'
                    : artifactsError ? `审批材料加载失败：${artifactsError}`
                    : '尚未取得本次审批材料，请刷新后查看。'}</span>
                  {!artifactsRefreshing && (
                    <button type="button" onClick={() => void useDevTaskStore.getState().loadArtifacts(detail.id)}
                            className="panel-control min-h-9 rounded-sm px-2 text-accent2">刷新审批材料</button>
                  )}
                </div>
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
                  disabled={busy || !canDecide}
                  onClick={() => void decide(approval, 'approve', nextStage)}
                  className="panel-control min-h-9 flex-1 rounded-sm bg-ok px-3 text-13 font-medium text-white disabled:opacity-40"
                >
                  {nextStage ? '确认方案并开始测试' : approval.approvalType === 'completion' ? '确认完成' : '同意'}
                </button>
                <button
                  type="button"
                  disabled={busy || !canDecide}
                  onClick={() => void decide(approval, 'reject')}
                  className="panel-control min-h-9 flex-1 rounded-sm bg-err px-3 text-13 font-medium text-white disabled:opacity-40"
                >
                  驳回
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const AUTHORIZATION_SCOPES: Record<string, { label: string; description: string }> = {
  once: { label: '允许一次', description: '仅批准眼前这一条工具请求。' },
  run: { label: '本次执行内允许', description: '当前运行中，Agent 自己发出的匹配操作可直接执行。' },
  session: { label: '本阶段会话内允许', description: '当前阶段内，Agent 和子任务发出的匹配操作可直接执行。重试时重新授权。' },
  workspace: { label: '在此工作区内记住', description: '授权有效期内，后续任务也可直接执行此工作区中匹配的操作。' },
};

function PendingInteractionCard({ sectionRef }: { sectionRef: RefObject<HTMLElement> }) {
  const pending = useDevTaskStore(s => s.pendingInteractions);
  const taskId = useDevTaskStore(s => s.detail?.id);
  const removeInteraction = useDevTaskStore(s => s.removeInteraction);
  const loadPendingInteractions = useDevTaskStore(s => s.loadPendingInteractions);
  const [busy, setBusy] = useState(false);
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const acked = useRef(new Set<string>());
  const submitting = useRef(false);
  const closeQuestion = useCallback(() => setActiveQuestionId(null), []);

  useEffect(() => {
    if (!taskId) return;
    const liveKeys = new Set<string>();
    for (const interaction of pending) {
      if (interaction.deliveryGeneration < 1 || interaction.decisionDeadlineAt > 0) continue;
      const key = `${taskId}:${interaction.interactionId}:${interaction.deliveryGeneration}`;
      liveKeys.add(key);
      if (!acked.current.has(key) && ackDevTaskInteraction(taskId, interaction.interactionId, interaction.deliveryGeneration)) {
        acked.current.add(key);
      }
    }
    for (const key of acked.current) if (!liveKeys.has(key)) acked.current.delete(key);
  }, [taskId, pending]);

  if (!taskId || pending.length === 0) return null;

  const decide = async (interaction: DevTaskPendingInteraction, decision: Parameters<typeof devTaskApi.decideInteraction>[2]) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await devTaskApi.decideInteraction(taskId, interaction.interactionId, decision);
      if (useDevTaskStore.getState().currentTaskId === taskId) {
        removeInteraction(interaction.interactionId);
        void loadPendingInteractions(taskId);
      }
    } catch (error) {
      void loadPendingInteractions(taskId);
      throw error;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const decidePermission = (interaction: DevTaskPendingInteraction, option: DevTaskPendingInteraction['options'][number]) => {
    void decide(interaction, {
      expectedVersion: interaction.version,
      decision: option.decision === 'allow' ? 'allow' : 'deny',
      optionId: option.optionId,
      operationHash: interaction.operationHash,
      deliveryGeneration: interaction.deliveryGeneration,
    }).catch((error: unknown) => {
      useDevTaskStore.getState().setActionError(`授权失败：${error instanceof Error ? error.message : '未知错误'}`);
    });
  };

  const question = pending.find(interaction => interaction.interactionId === activeQuestionId);
  const questionOptions = question?.prompt.options;
  return (
    <section ref={sectionRef} className="rounded-md border border-err/50 bg-surface2 p-4">
      <h3 className="flex items-center gap-1.5 text-13 font-semibold text-errstrong dark:text-err">
        <ShieldQuestion size={15} aria-hidden />等待处理（{pending.length}）
      </h3>
      <p className="mt-1 text-xs text-t3">处理后 Agent 会继续执行。超时后可重试当前阶段。</p>
      <ul className="mt-2 flex flex-col gap-2">
        {pending.map(interaction => {
          const ready = interaction.deliveryGeneration > 0 && interaction.decisionDeadlineAt > 0;
          return (
            <li key={interaction.interactionId} className="min-w-0 rounded-sm border border-[var(--v2-border-hairline)] bg-sunken2 p-3">
              {interaction.interactionType === 'elicitation' ? (
                <>
                  <p className="text-13 font-medium text-t1">Agent 提问</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-13 text-t2">{interaction.prompt.question}</p>
                  <button type="button" disabled={!ready || busy} onClick={() => setActiveQuestionId(interaction.interactionId)}
                          className="panel-control mt-2 min-h-10 rounded-sm bg-accent2 px-3 text-13 font-medium text-white disabled:opacity-40">
                    回答提问
                  </button>
                </>
              ) : (
                <>
                  <p className="text-13 font-medium text-t1">
                    {interaction.prompt.toolName ?? '工具'} · {interaction.prompt.riskLevel ?? ''}
                  </p>
                  {interaction.prompt.reviewCommand != null ? (
                    <details open className="mt-1">
                      <summary className="min-h-10 cursor-pointer py-2 text-xs text-t2">完整命令（已隐藏识别到的敏感值）</summary>
                      <pre tabIndex={0} aria-label="待授权的完整命令"
                           className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-t2">
                        {interaction.prompt.reviewCommand}
                      </pre>
                    </details>
                  ) : interaction.prompt.inputSummary && (
                    <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-xs text-t3">
                      {interaction.prompt.inputSummary}
                    </pre>
                  )}
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {interaction.options.map(option => {
                      const allowed = option.decision === 'allow';
                      const scope = allowed ? AUTHORIZATION_SCOPES[option.scope] : undefined;
                      const descriptionId = `devtask-permission-${interaction.interactionId}-${option.optionId}`;
                      return (
                        <div key={option.optionId} className="min-w-0">
                          <button type="button" disabled={!ready || busy} aria-describedby={scope ? descriptionId : undefined}
                                  onClick={() => decidePermission(interaction, option)}
                                  className={`panel-control min-h-10 w-full rounded-sm px-3 py-2 text-13 font-medium disabled:opacity-40 ${allowed && option.scope === 'once'
                                    ? 'bg-ok text-white' : allowed ? 'bg-surface2 text-t1' : 'bg-err text-white'}`}>
                            {allowed ? scope?.label ?? '允许' : '拒绝'}
                          </button>
                          {scope && <p id={descriptionId} className="mt-1 px-1 text-xs text-t3">{scope.description}</p>}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {!ready && <p className="mt-1 text-xs text-t3" role="status">正在确认请求送达…</p>}
            </li>
          );
        })}
      </ul>
      {question && (
        <ElicitationDialog
          key={question.interactionId}
          requestId={question.interactionId}
          interactionId={question.interactionId}
          question={question.prompt.question ?? ''}
          options={questionOptions}
          inputType={questionOptions?.length ? question.prompt.multiSelect ? 'multiselect' : 'select' : 'text'}
          allowFreeText={!questionOptions?.length}
          decisionDeadlineAt={question.decisionDeadlineAt || undefined}
          onCancel={closeQuestion}
          onSubmit={async (_requestId, response) => {
            await decide(question, {
              expectedVersion: question.version,
              decision: 'answer',
              response,
              deliveryGeneration: question.deliveryGeneration,
            });
            closeQuestion();
          }}
        />
      )}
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
function SecondaryTabs({ activeTab, onTabChange }: {
  activeTab: 'timeline' | 'artifacts';
  onTabChange: (tab: 'timeline' | 'artifacts') => void;
}) {
  const events = useDevTaskStore(s => s.events);
  const artifacts = useDevTaskStore(s => s.artifacts);
  const tab = activeTab;
  const setTab = onTabChange;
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
                <button type="button" aria-expanded={openArtifact === artifact.id}
                        onClick={() => setOpenArtifact(openArtifact === artifact.id ? null : artifact.id)}
                        className="panel-control flex min-h-10 w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-13">
                  <FileText size={13} className="shrink-0 text-t3" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-t2">{artifact.title}</span>
                  {artifact.artifactType !== 'test_case_trace' && <span className="shrink-0 text-xs text-t3">v{artifact.version}</span>}
                  <ChevronRight size={13} className={`shrink-0 text-t3 transition-transform ${openArtifact === artifact.id ? 'rotate-90' : ''}`} aria-hidden />
                </button>
                {openArtifact === artifact.id && artifact.content && (
                  <div className="min-w-0 overflow-hidden px-3 pb-3 text-xs leading-relaxed text-t2">
                    <ArtifactContent artifact={artifact} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ArtifactContent({ artifact }: { artifact: DevTaskArtifactView }) {
  const { contentType: type, artifactType } = artifact;
  let value = artifact.content ?? '';
  if (artifactType === 'test_case_trace') return <DevTaskTestCaseTrace artifact={artifact} />;
  if (type === 'markdown' || type === 'text/markdown') {
    return (
      <article className="prose prose-sm dark:prose-invert min-w-0 max-w-none [overflow-wrap:anywhere] [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_img]:max-w-full">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
          a: props => <a {...props} target="_blank" rel="noopener noreferrer" />,
        }}>{value}</ReactMarkdown>
      </article>
    );
  }
  if (type === 'json' || type === 'application/json') {
    try { value = JSON.stringify(JSON.parse(value), null, 2); } catch { /* 展示原文 */ }
  }
  return <pre className="max-w-full whitespace-pre-wrap break-words">{value}</pre>;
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
          event.type === 'stage_blocked'
            ? <p className="mt-0.5 text-xs text-errstrong dark:text-err">{readableStageReason(event.payload.reason)}</p>
            : <p className="mt-0.5 text-xs text-t3">理由：{event.payload.reason}</p>
        )}
        {typeof event.payload.note === 'string' && event.payload.note && (
          <p className="mt-0.5 text-xs text-t3">{event.payload.note}</p>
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
    if (busy || disabled) return;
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
            ? '执行中，结束后可补充'
            : '补充需求或调整方向…'}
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
