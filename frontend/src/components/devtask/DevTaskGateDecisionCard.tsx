/**
 * 统一分支决策卡（配置驱动）：判断菱形选中时中央的主视图。
 * <p>
 * - 展示问题、当前判断状态（未到达/待判断/已选是/已选否+理由）与关联阶段；
 * - 未决（关联阶段 pending）时给出两个明确操作：「是，开始{阶段}」走阶段级
 *   start API（精确启动关联阶段），「否，本次不需要」必填理由后走 skip API；
 * - 已决后显示结果与「查看关联阶段」入口；节点点击只是查看，决策只在此卡提交；
 * - 提交期间禁用防重复；失败/冲突保留原状态并提示。
 */
import { useState } from 'react';
import { CheckCircle2, Minus, Play, SkipForward } from 'lucide-react';
import { devTaskApi } from '../../api/devTaskApi';
import { useDevTaskStore } from '../../store/devTaskStore';
import { DEV_TASK_STAGE_LABELS, type DevTaskStageView } from '../../types/devtask';
import { resolveGate } from './workflowModel';

export function DevTaskGateDecisionCard({ stage, onVisitStage }: {
  stage: DevTaskStageView | undefined;
  onVisitStage: (stageId: string) => void;
}) {
  const detail = useDevTaskStore(s => s.detail);
  const refreshDetail = useDevTaskStore(s => s.refreshDetail);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [skipReasonOpen, setSkipReasonOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const gate = resolveGate(stage, detail?.currentStageKey ?? null);
  const stageLabel = DEV_TASK_STAGE_LABELS[gate.info.stageKey];
  const undecided = !stage || stage.status === 'pending';
  const canDecide = undecided && !!detail && !busy
    && gate.state !== 'unreached'; // 未到达时不提供提前决策，只说明

  const decideYes = async () => {
    if (!detail || !stage) return;
    setBusy(true);
    setError(null);
    try {
      await devTaskApi.startStage(detail.id, stage.id);
      await refreshDetail();
    } catch (e) {
      setError(e instanceof Error ? e.message : '启动失败');
    } finally {
      setBusy(false);
    }
  };

  const decideNo = async () => {
    if (!detail || !stage) return;
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await devTaskApi.skipStage(detail.id, stage.id, reason.trim());
      setReason('');
      setSkipReasonOpen(false);
      await refreshDetail();
    } catch (e) {
      setError(e instanceof Error ? e.message : '跳过失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-4" aria-label="分支决策">
      <header className="flex items-center gap-2">
        <span aria-hidden className="text-base text-t2">◇</span>
        <h3 className="text-15 font-semibold text-t1">{gate.info.question}</h3>
      </header>
      <p className="mt-1.5 text-xs text-t3">{stageLabel}{gate.state === 'unreached' ? ' · 未到达' : ''}</p>

      {gate.state === 'yes' && (
        <p className="mt-3 flex items-center gap-1.5 text-13 text-ok">
          <CheckCircle2 size={14} aria-hidden />已选择「是」：进入{stageLabel}
        </p>
      )}
      {gate.state === 'no' && (
        <div className="mt-3 rounded-sm bg-sunken2 px-3 py-2 text-13 text-t2">
          <p className="flex items-center gap-1.5"><Minus size={14} aria-hidden />已选择「否」：本任务跳过{stageLabel}</p>
          {gate.noReason && <p className="mt-1 text-xs text-t3">理由：{gate.noReason}</p>}
        </div>
      )}

      {canDecide && (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => { setSkipReasonOpen(false); setReason(''); setError(null); void decideYes(); }}
              disabled={busy}
              className="panel-control flex min-h-11 items-center gap-1.5 rounded-sm bg-accent2 px-4 text-13 font-medium text-white disabled:opacity-40"
            >
              <Play size={14} aria-hidden />是
            </button>
            <button
              type="button"
              onClick={() => { setSkipReasonOpen(true); setError(null); }}
              disabled={busy}
              className="panel-control flex min-h-11 items-center gap-1.5 rounded-sm bg-sunken2 px-4 text-13 font-medium text-t2 hover:bg-hover2 disabled:opacity-40"
            >
              <SkipForward size={14} aria-hidden />否
            </button>
          </div>
          {skipReasonOpen && (
            <div className="mt-3 flex flex-col gap-2">
              <label className="text-xs text-t2">
                <span className="sr-only">跳过理由</span>
                <input
                  autoFocus
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  disabled={busy}
                  placeholder="填写跳过理由"
                  className="w-full rounded-sm border border-[var(--v2-border-outline)] bg-sunken2 px-2.5 py-2 text-13 text-t1 outline-none focus:border-accent2"
                />
              </label>
              <div className="flex gap-2">
                <button type="button" onClick={() => void decideNo()} disabled={busy || !reason.trim()}
                        className="panel-control min-h-9 rounded-sm bg-accent2 px-3 text-13 font-medium text-white disabled:opacity-40">确认跳过</button>
                <button type="button" onClick={() => { setSkipReasonOpen(false); setReason(''); setError(null); }} disabled={busy}
                        className="panel-control min-h-9 rounded-sm px-3 text-13 text-t2">取消</button>
              </div>
            </div>
          )}
        </>
      )}

      {error && (
        <p className="mt-3 rounded-sm bg-errsoft px-3 py-2 text-xs text-errstrong dark:text-err">{error}</p>
      )}

      {stage && (
        <button type="button" onClick={() => onVisitStage(stage.id)}
                className="panel-control mt-4 min-h-9 rounded-sm px-3 text-13 text-accent2 hover:underline">
          查看{stageLabel} →
        </button>
      )}
    </section>
  );
}
