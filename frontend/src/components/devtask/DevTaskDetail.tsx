/**
 * 任务详情：头部状态与操作、阶段导航、统一时间线、审批区、
 * 运行时授权（脱敏视图 + 任务维度 ACK/决定）、产物查看。
 */
import { useEffect, useState } from 'react';
import {
  ArrowLeft, ChevronRight, FileText, Play, RotateCcw,
  ShieldQuestion, Send, SkipForward,
} from 'lucide-react';
import { devTaskApi } from '../../api/devTaskApi';
import { ackDevTaskInteraction } from '../../hooks/useDevTaskChannel';
import { useDevTaskStore } from '../../store/devTaskStore';
import {
  DEV_TASK_STAGE_LABELS,
  DEV_TASK_STAGE_STATUS_LABELS,
  DEV_TASK_STATUS_LABELS,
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

export function DevTaskDetail() {
  const detail = useDevTaskStore(s => s.detail);
  const loading = useDevTaskStore(s => s.detailLoading);
  const closeTask = useDevTaskStore(s => s.closeTask);
  const refreshDetail = useDevTaskStore(s => s.refreshDetail);
  const actionError = useDevTaskStore(s => s.actionError);
  const setActionError = useDevTaskStore(s => s.setActionError);
  const [busy, setBusy] = useState(false);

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

  const runningStage = detail.stages.find(s => s.status === 'running');
  const currentStage = detail.stages.find(s => s.id && s.stageKey === detail.currentStageKey)
    ?? detail.stages.find(s => s.status === 'pending' || s.status === 'failed' || s.status === 'blocked');
  const taskTerminal = detail.status === 'completed' || detail.status === 'cancelled';

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      {/* 左列：阶段 + 审批 + 待授权 */}
      <aside className="flex min-h-0 w-full shrink-0 flex-col gap-3 overflow-y-auto border-b border-[var(--v2-border-hairline)] p-4 md:w-[380px] md:border-b-0 md:border-r md:p-5">
        <button
          type="button"
          onClick={closeTask}
          className="panel-control flex min-h-9 w-fit items-center gap-1.5 rounded-sm px-2 text-13 text-t2"
        >
          <ArrowLeft size={14} aria-hidden />任务中心
        </button>

        <div className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-4">
          <div className="flex items-start gap-2">
            <h2 className="text-15 font-semibold text-t1">{detail.title}</h2>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
            <span className={`rounded-full px-2 py-0.5 ${STAGE_STATUS_BADGE[detail.status] ?? 'bg-sunken2 text-t3'}`}>
              {DEV_TASK_STATUS_LABELS[detail.status]}
            </span>
            <span className="rounded-full bg-sunken2 px-2 py-0.5 text-t3">
              {detail.kind === 'defect' ? '缺陷' : '需求'}
            </span>
            <span className="rounded-full bg-sunken2 px-2 py-0.5 text-t3">{detail.permissionMode}</span>
          </div>
          {detail.requirement && (
            <p className="mt-2 line-clamp-4 whitespace-pre-wrap text-13 text-t3">{detail.requirement}</p>
          )}
          <dl className="mt-3 space-y-1 text-xs text-t3">
            <div className="flex gap-1"><dt className="shrink-0">工作区：</dt>
              <dd className="truncate font-mono" title={detail.workspaceRoot ?? ''}>
                {detail.workspaceRoot ?? '未关联（开始前需关联目录）'}
              </dd>
            </div>
            {detail.workspaceRoot && (
              <div>项目登记：{detail.projectRegistered ? '已登记（项目内写入自动放行）' : '未登记（每次写入需授权）'}</div>
            )}
            <div>测试修复上限：{detail.maxRepairRounds} 轮</div>
          </dl>
        </div>

        {!detail.workspaceRoot && (
          <AssociateWorkspaceCard disabled={busy || taskTerminal} onDone={() => void refreshDetail()} />
        )}

        <div className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-4">
          <h3 className="text-13 font-semibold text-t2">阶段</h3>
          <ol className="mt-2 flex flex-col">
            {detail.stages.map(stage => (
              <StageRow
                key={stage.id}
                stage={stage}
                isCurrent={currentStage?.id === stage.id}
                busy={busy || !!runningStage || taskTerminal}
                onSkip={stageId => run('跳过阶段', async () => {
                  const reason = window.prompt('跳过理由（必填，用于审计）');
                  if (!reason || !reason.trim()) throw new Error('必须填写跳过理由');
                  await devTaskApi.skipStage(detail.id, stageId, reason.trim());
                })}
                onRetry={stageId => run('重试阶段', () => devTaskApi.retryStage(detail.id, stageId))}
              />
            ))}
          </ol>
          <button
            type="button"
            disabled={busy || !!runningStage || taskTerminal || !currentStage}
            onClick={() => currentStage && run('开始阶段', () => devTaskApi.start(detail.id))}
            className="panel-control mt-3 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-sm bg-accent2 text-13 font-medium text-white disabled:opacity-40"
          >
            <Play size={14} aria-hidden />
            {runningStage ? '阶段执行中…' : currentStage
              ? `开始：${DEV_TASK_STAGE_LABELS[currentStage.stageKey]}`
              : '没有可执行的阶段'}
          </button>
        </div>

        <ApprovalCard onActed={() => void refreshDetail()} />
        <PendingInteractionCard />
        {actionError && (
          <p className="rounded-md bg-errsoft px-3 py-2 text-13 text-errstrong dark:text-err">{actionError}</p>
        )}
        {taskTerminal && (
          <button
            type="button"
            onClick={() => run('归档', () => devTaskApi.archive(detail.id))}
            className="panel-control min-h-9 rounded-sm px-3 text-13 text-t3"
          >
            归档任务
          </button>
        )}
      </aside>

      {/* 右列：时间线 + 产物 + 发言 */}
      <section className="flex min-h-0 flex-1 flex-col">
        <Timeline />
        <MessageComposer disabled={!!runningStage || taskTerminal} />
      </section>
    </div>
  );
}

function StageRow({ stage, isCurrent, busy, onSkip, onRetry }: {
  stage: DevTaskStageView;
  isCurrent: boolean;
  busy: boolean;
  onSkip: (stageId: string) => void;
  onRetry: (stageId: string) => void;
}) {
  const canSkip = !busy && (stage.status === 'pending' || stage.status === 'failed' || stage.status === 'blocked');
  const canRetry = !busy && (stage.status === 'blocked' || stage.status === 'failed');
  return (
    <li className={`flex items-center gap-2 rounded-sm px-2 py-2 ${isCurrent ? 'bg-sunken2' : ''}`}>
      <span className={`rounded-full px-2 py-0.5 text-xs ${STAGE_STATUS_BADGE[stage.status]}`}>
        {DEV_TASK_STAGE_STATUS_LABELS[stage.status]}
      </span>
      <span className={`text-13 ${isCurrent ? 'font-medium text-t1' : 'text-t2'}`}>
        {DEV_TASK_STAGE_LABELS[stage.stageKey]}
      </span>
      {stage.attemptCount > 0 && (
        <span className="text-xs text-t3">第 {stage.attemptCount} 次</span>
      )}
      {stage.stageKey === 'test_execution' && stage.repairRound > 0 && (
        <span className="text-xs text-t3">修复 {stage.repairRound}/{stage.maxAttempts}</span>
      )}
      <span className="ml-auto flex items-center gap-1">
        {canRetry && (
          <button type="button" onClick={() => onRetry(stage.id)} title="重新执行本阶段"
                  className="panel-control flex min-h-8 min-w-8 items-center justify-center rounded-sm text-t3"
                  aria-label={`重试${DEV_TASK_STAGE_LABELS[stage.stageKey]}`}>
            <RotateCcw size={13} aria-hidden />
          </button>
        )}
        {canSkip && (
          <button type="button" onClick={() => onSkip(stage.id)} title="跳过（需理由）"
                  className="panel-control flex min-h-8 min-w-8 items-center justify-center rounded-sm text-t3"
                  aria-label={`跳过${DEV_TASK_STAGE_LABELS[stage.stageKey]}`}>
            <SkipForward size={13} aria-hidden />
          </button>
        )}
      </span>
      {stage.skipReason && <p className="w-full text-xs text-t3">跳过理由：{stage.skipReason}</p>}
    </li>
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
    <div className="rounded-md border border-warn/50 bg-surface2 p-4">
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
    </div>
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
    <div className="rounded-md border border-err/50 bg-surface2 p-4">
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
              <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-t3">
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
    </div>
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

function Timeline() {
  const events = useDevTaskStore(s => s.events);
  const artifacts = useDevTaskStore(s => s.artifacts);
  const detail = useDevTaskStore(s => s.detail);
  const [tab, setTab] = useState<'timeline' | 'artifacts'>('timeline');
  const [openArtifact, setOpenArtifact] = useState<string | null>(null);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-[var(--v2-border-hairline)] px-4 pt-3">
        {(['timeline', 'artifacts'] as const).map(key => (
          <button key={key} type="button"
                  onClick={() => setTab(key)}
                  className={`panel-control min-h-10 rounded-t-sm px-3 text-13 ${tab === key ? 'font-medium text-t1' : 'text-t3'}`}>
            {key === 'timeline' ? '时间线' : `资料（${artifacts.length}）`}
          </button>
        ))}
      </div>
      {tab === 'timeline' ? (
        <ol className="min-h-0 flex-1 overflow-y-auto p-4">
          {events.length === 0 && <li className="text-13 text-t3">暂无事件</li>}
          {events.map(event => <TimelineRow key={event.id} event={event} />)}
        </ol>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {artifacts.length === 0 && <p className="text-13 text-t3">暂无资料</p>}
          <ul className="flex flex-col gap-2">
            {artifacts.map(artifact => (
              <li key={artifact.id} className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2">
                <button type="button"
                        onClick={() => setOpenArtifact(openArtifact === artifact.id ? null : artifact.id)}
                        className="panel-control flex w-full items-center gap-2 p-3 text-left">
                  <FileText size={14} className="shrink-0 text-t3" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-13 text-t1">{artifact.title}</span>
                  <span className="text-xs text-t3">v{artifact.version}</span>
                  <ChevronRight size={14} className={`shrink-0 text-t3 transition-transform ${openArtifact === artifact.id ? 'rotate-90' : ''}`} aria-hidden />
                </button>
                {openArtifact === artifact.id && artifact.content && (
                  <pre className="max-h-[50vh] overflow-auto border-t border-[var(--v2-border-hairline)] p-3 text-xs leading-relaxed text-t2">
                    <ArtifactContent value={artifact.content} type={artifact.contentType} />
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {detail?.status === 'blocked' && (
        <p className="border-t border-[var(--v2-border-hairline)] bg-warnsoft px-4 py-2 text-xs text-warnstrong dark:text-warn">
          任务受阻：可在左侧查看受阻原因与进度摘要，处理后「重新执行本阶段」。
        </p>
      )}
    </div>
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

function MessageComposer({ disabled }: { disabled: boolean }) {
  const detail = useDevTaskStore(s => s.detail);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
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
    <div className="border-t border-[var(--v2-border-hairline)] p-3">
      <div className="flex items-end gap-2">
        <textarea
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
          className="max-h-32 min-h-11 flex-1 resize-y rounded-sm border border-[var(--v2-border-outline)] bg-sunken2 px-3 py-2.5 text-15 text-t1 outline-none focus:border-accent2 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={disabled || busy || !text.trim()}
          className="panel-control flex min-h-11 min-w-11 items-center justify-center rounded-sm bg-accent2 text-white disabled:opacity-40"
          aria-label="发送补充输入"
        >
          <Send size={15} aria-hidden />
        </button>
      </div>
    </div>
  );
}
