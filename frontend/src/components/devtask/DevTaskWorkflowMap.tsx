/**
 * 只读分支流程图（核心视觉）：
 * 开始 → 需求分析 → ◇需要技术方案？ --是→ 技术方案 --否(确认跳过)→绕行→ 编码实现
 * → ◇需要测试方案？ --是→ 测试方案 --否→绕行→ 测试执行
 * --通过→ 人工验收；--失败·修复并复测→ 自环；--轮数上限→ 人工确认 → 人工验收。
 * <p>
 * - 状态严格映射服务端 stages / currentStageKey（workflowModel 纯函数），不本地推断；
 * - 阶段节点与判断节点均为可聚焦 button：点击只切换查看焦点（判断节点选中其关联阶段）；
 * - 「否」分支只来自服务端 skipped（附理由）；无真实 running 不播流动效果；
 *   动效全部 motion-safe（尊重 prefers-reduced-motion）；
 * - 布局：固定 viewBox 纵向主干 + 右侧旁路通道；SVG 画边/菱形，HTML 节点保证键盘与 aria；
 * - orientation=horizontal：窄屏退化步骤条（保留判断/跳过语义）。
 */
import { AlertCircle, CheckCircle2, Circle, Clock, Loader2, Minus } from 'lucide-react';
import {
  DEV_TASK_STAGE_LABELS,
  type DevTaskStageStatus,
  type DevTaskStageView,
} from '../../types/devtask';
import {
  humanBranchState,
  passEdgeState,
  repairLoopState,
  resolveGate,
  trunkEdgeState,
  type EdgeState,
  type GateView,
} from './workflowModel';

const STATUS_META: Record<DevTaskStageStatus, {
  label: string; icon: React.ReactNode; nodeClass: string;
}> = {
  pending: {
    label: '待执行',
    icon: <Circle size={13} className="shrink-0 text-t3" aria-hidden />,
    nodeClass: 'border-[var(--v2-border-hairline)] bg-surface2 text-t2',
  },
  running: {
    label: '执行中',
    icon: <Loader2 size={13} className="shrink-0 animate-spin text-accent2" aria-hidden />,
    nodeClass: 'border-accent2 bg-accent2soft text-accent2strong dark:text-accent2 shadow-e1 motion-safe:animate-pulse',
  },
  waiting_approval: {
    label: '待审批',
    icon: <Clock size={13} className="shrink-0 text-warnstrong dark:text-warn" aria-hidden />,
    nodeClass: 'border-warn/60 bg-warnsoft text-warnstrong dark:text-warn',
  },
  blocked: {
    label: '受阻',
    icon: <AlertCircle size={13} className="shrink-0 text-errstrong dark:text-err" aria-hidden />,
    nodeClass: 'border-err/60 bg-errsoft text-errstrong dark:text-err',
  },
  failed: {
    label: '未通过',
    icon: <AlertCircle size={13} className="shrink-0 text-errstrong dark:text-err" aria-hidden />,
    nodeClass: 'border-err/60 bg-errsoft text-errstrong dark:text-err',
  },
  passed: {
    label: '已通过',
    icon: <CheckCircle2 size={13} className="shrink-0 text-ok" aria-hidden />,
    nodeClass: 'border-ok/50 bg-oksoft text-ok',
  },
  skipped: {
    label: '已跳过',
    icon: <Minus size={13} className="shrink-0 text-t3" aria-hidden />,
    nodeClass: 'border-[var(--v2-border-hairline)] bg-sunken2 text-t3 border-dashed',
  },
};

const GATE_STATE_META: Record<GateView['state'], { label: string; className: string; diamond: string }> = {
  unreached: { label: '未到达', className: 'text-t3', diamond: 'stroke-[var(--v2-border-hairline)] fill-surface2' },
  'pending-judgment': { label: '待判断', className: 'text-warnstrong dark:text-warn font-medium', diamond: 'stroke-warn fill-warnsoft' },
  yes: { label: '是', className: 'text-ok', diamond: 'stroke-ok/70 fill-oksoft' },
  no: { label: '否', className: 'text-t3', diamond: 'stroke-[var(--v2-border-outline)] fill-sunken2 stroke-dashed' },
};

const EDGE_COLOR: Record<EdgeState, string> = {
  idle: 'var(--v2-border-hairline)',
  done: 'var(--v2-status-ok, #3fb27f)',
  active: 'var(--v2-accent, #2f7bff)',
};

// ── 固定布局坐标（viewBox 340 × 880）──
const VB_W = 340;
const VB_H = 880;
const MAIN_X = 148;          // 主干中心
const BYPASS_X = 272;        // 否旁路通道
const HUMAN_X = 272;         // 人工确认节点中心
const Y = {
  start: 16, requirement: 66, gate1: 136, design: 206, implementation: 276,
  gate2: 346, test_plan: 416, testExecution: 496, acceptance: 620,
};
const HUMAN_Y = 560;
const STAGE_W = 128;
const STAGE_H = 44;

/** 百分比定位（HTML 节点覆盖在按 viewBox 等比缩放的 SVG 上）。 */
const pct = (x: number, y: number) => ({
  left: `${(x / VB_W) * 100}%`,
  top: `${(y / VB_H) * 100}%`,
});

export function DevTaskWorkflowMap({ stages, selectedStageId, currentStageKey, onSelect, orientation }: {
  stages: DevTaskStageView[];
  selectedStageId: string | null;
  currentStageKey: string | null;
  onSelect: (stageId: string) => void;
  orientation: 'vertical' | 'horizontal';
}) {
  const byKey = (key: DevTaskStageView['stageKey']) => stages.find(s => s.stageKey === key);
  const gateDesign = resolveGate(byKey('design'), currentStageKey);
  const gateTestPlan = resolveGate(byKey('test_plan'), currentStageKey);
  const te = byKey('test_execution');
  const repair = repairLoopState(te);
  const humanEdge = humanBranchState(te);
  const passEdge = passEdgeState(te);

  if (orientation === 'horizontal') {
    return (
      <ol className="flex flex-wrap items-stretch gap-1" aria-label="流程步骤">
        {stages.map((stage, index) => {
          const meta = STATUS_META[stage.status];
          const selected = stage.id === selectedStageId;
          const gate = stage.stageKey === 'design' ? gateDesign
            : stage.stageKey === 'test_plan' ? gateTestPlan : null;
          const gateMeta = gate ? GATE_STATE_META[gate.state] : null;
          return (
            <li key={stage.id} className="flex items-center gap-1">
              {index > 0 && <span aria-hidden className="h-0.5 w-3 shrink-0 rounded bg-[var(--v2-border-hairline)]" />}
              {gate && (
                <span className={`flex items-center gap-0.5 rounded-sm border px-1 py-0.5 text-[10px] ${gateMeta?.className}`}
                      title={`${gate.info.question}${gate.state === 'no' && gate.noReason ? `（${gate.noReason}）` : ''}`}>
                  <span aria-hidden>◇</span>{gate.info.question.replace('需要', '').replace('？', '')}·{gateMeta?.label}
                </span>
              )}
              <button
                type="button"
                onClick={() => onSelect(stage.id)}
                aria-pressed={selected}
                aria-current={selected ? 'step' : undefined}
                className={`flex min-h-9 items-center gap-1.5 rounded-sm border px-2 text-13 transition-interactive
                  ${selected ? 'ring-2 ring-accent2-ring font-medium' : ''}
                  ${meta.nodeClass}`}
              >
                {meta.icon}
                <span className="whitespace-nowrap">{DEV_TASK_STAGE_LABELS[stage.stageKey]}</span>
                <span className="text-[11px] opacity-80">{meta.label}</span>
              </button>
            </li>
          );
        })}
        {repair.visible && (
          <li className="flex items-center gap-1 text-[10px] text-t3">
            <span aria-hidden>↻</span>{repair.label}
          </li>
        )}
      </ol>
    );
  }

  const edge = (d: string, state: EdgeState) => (
    <path d={d} fill="none" stroke={EDGE_COLOR[state]} strokeWidth={state === 'idle' ? 1.2 : 2}
          className={state === 'active' ? 'motion-safe:animate-pulse' : undefined} />
  );

  const stageButton = (stage: DevTaskStageView, x: number, y: number, extra?: string) => {
    const meta = STATUS_META[stage.status];
    const selected = stage.id === selectedStageId;
    return (
      <button
        type="button"
        onClick={() => onSelect(stage.id)}
        aria-pressed={selected}
        aria-label={`${DEV_TASK_STAGE_LABELS[stage.stageKey]}，${meta.label}${extra ? `，${extra}` : ''}`}
        style={{ ...pct(x, y), width: STAGE_W, transform: 'translate(-50%, -50%)' }}
        className={`absolute flex flex-col justify-center gap-px rounded-sm border px-2 py-1 text-left transition-interactive
          ${selected ? 'ring-2 ring-accent2-ring' : ''}
          ${meta.nodeClass}`}
      >
        <span className="flex items-center gap-1 text-13 leading-tight">
          {meta.icon}
          <span className={`truncate ${selected ? 'font-medium' : ''}`}>{DEV_TASK_STAGE_LABELS[stage.stageKey]}</span>
        </span>
        <span className="truncate text-[10px] leading-tight opacity-80">
          {meta.label}{extra ? ` · ${extra}` : ''}
        </span>
      </button>
    );
  };

  const gateButton = (gate: GateView, y: number) => {
    const meta = GATE_STATE_META[gate.state];
    const associated = byKey(gate.info.stageKey);
    const selected = !!associated && associated.id === selectedStageId;
    return (
      <button
        type="button"
        onClick={() => associated && onSelect(associated.id)}
        aria-pressed={selected}
        aria-label={`判断：${gate.info.question}，${meta.label}${gate.state === 'no' && gate.noReason ? `，理由：${gate.noReason}` : ''}`}
        title={gate.state === 'no' && gate.noReason ? `跳过理由：${gate.noReason}` : undefined}
        style={{ ...pct(MAIN_X, y), width: 92, transform: 'translate(-50%, -50%)' }}
        className={`absolute z-10 flex flex-col items-center justify-center bg-transparent text-center text-[11px] leading-tight ${meta.className}`}
      >
        <span aria-hidden className="opacity-70">◇</span>
        <span>{gate.info.question}</span>
        <span>{meta.label}</span>
      </button>
    );
  };

  const edgeTag = (text: string, x: number, y: number, tone: 'yes' | 'no' | 'loop' | 'human') => {
    const cls = tone === 'yes' ? 'text-ok' : tone === 'no' ? 'text-t3' : tone === 'loop'
      ? 'text-errstrong dark:text-err' : 'text-warnstrong dark:text-warn';
    return (
      <span style={{ ...pct(x, y), transform: 'translate(-50%, -50%)' }}
            className={`absolute whitespace-nowrap rounded-sm bg-surfacev2/90 px-1 text-[10px] ${cls}`}>
        {text}
      </span>
    );
  };

  return (
    <div role="img" aria-label="开发任务流程图：六阶段与判断分支、测试修复回路">
      <div className="relative w-full" style={{ aspectRatio: `${VB_W} / ${VB_H}` }}>
        <svg viewBox={`0 0 ${VB_W} ${VB_H}`} className="absolute inset-0 h-full w-full" aria-hidden>
          {/* 主干 */}
          {edge(`M ${MAIN_X} ${Y.start + 12} L ${MAIN_X} ${Y.requirement - STAGE_H / 2}`, 'done')}
          {edge(`M ${MAIN_X} ${Y.requirement + STAGE_H / 2} L ${MAIN_X} ${Y.gate1 - 24}`, 'done')}
          {/* gate1 → design（是） */}
          {edge(`M ${MAIN_X} ${Y.gate1 + 24} L ${MAIN_X} ${Y.design - STAGE_H / 2}`, gateDesign.state === 'yes' ? 'done' : 'idle')}
          {/* gate1 否旁路 → implementation */}
          <path d={`M ${MAIN_X + 48} ${Y.gate1} L ${BYPASS_X} ${Y.gate1} L ${BYPASS_X} ${Y.implementation} L ${MAIN_X + STAGE_W / 2} ${Y.implementation}`}
                fill="none" stroke={gateDesign.state === 'no' ? 'var(--v2-border-outline)' : 'var(--v2-border-hairline)'}
                strokeWidth={gateDesign.state === 'no' ? 2 : 1.2} strokeDasharray="4 3" />
          {/* design → implementation */}
          {edge(`M ${MAIN_X} ${Y.design + STAGE_H / 2} L ${MAIN_X} ${Y.implementation - STAGE_H / 2}`,
            byKey('design') && byKey('implementation')
              ? trunkEdgeState(byKey('design')!, byKey('implementation')!) : 'idle')}
          {/* implementation → gate2 */}
          {edge(`M ${MAIN_X} ${Y.implementation + STAGE_H / 2} L ${MAIN_X} ${Y.gate2 - 24}`,
            byKey('implementation') && byKey('test_plan')
              ? trunkEdgeState(byKey('implementation')!, byKey('test_plan')!) : 'idle')}
          {/* gate2 → test_plan（是） */}
          {edge(`M ${MAIN_X} ${Y.gate2 + 24} L ${MAIN_X} ${Y.test_plan - STAGE_H / 2}`, gateTestPlan.state === 'yes' ? 'done' : 'idle')}
          {/* gate2 否旁路 → test_execution */}
          <path d={`M ${MAIN_X + 48} ${Y.gate2} L ${BYPASS_X} ${Y.gate2} L ${BYPASS_X} ${Y.testExecution} L ${MAIN_X + STAGE_W / 2} ${Y.testExecution}`}
                fill="none" stroke={gateTestPlan.state === 'no' ? 'var(--v2-border-outline)' : 'var(--v2-border-hairline)'}
                strokeWidth={gateTestPlan.state === 'no' ? 2 : 1.2} strokeDasharray="4 3" />
          {/* test_plan → test_execution */}
          {edge(`M ${MAIN_X} ${Y.test_plan + STAGE_H / 2} L ${MAIN_X} ${Y.testExecution - STAGE_H / 2}`,
            byKey('test_plan') && te ? trunkEdgeState(byKey('test_plan')!, te!) : 'idle')}
          {/* test_execution → acceptance（通过） */}
          {edge(`M ${MAIN_X} ${Y.testExecution + STAGE_H / 2} L ${MAIN_X} ${Y.acceptance - STAGE_H / 2}`, passEdge)}
          {/* 修复自环（右侧弧） */}
          {repair.visible && (
            <path d={`M ${MAIN_X + STAGE_W / 2} ${Y.testExecution - 10} L 320 ${Y.testExecution - 14} L 320 ${Y.testExecution - 32} L ${MAIN_X + STAGE_W / 2} ${Y.testExecution - 28}`}
                  fill="none" stroke="var(--v2-status-err, #e5484d)" strokeWidth={repair.state === 'active' ? 2 : 1.4}
                  strokeDasharray="3 3" className={repair.state === 'active' ? 'motion-safe:animate-pulse' : undefined} />
          )}
          {/* 轮数上限 → 人工确认 */}
          <path d={`M ${MAIN_X + STAGE_W / 2} ${Y.testExecution + 14} L ${HUMAN_X - 54} ${HUMAN_Y - 14} L ${HUMAN_X - 54} ${HUMAN_Y}`}
                fill="none" stroke={EDGE_COLOR[humanEdge]} strokeWidth={humanEdge === 'idle' ? 1.2 : 2}
                strokeDasharray={humanEdge === 'idle' ? '4 3' : undefined} />
          {/* 人工确认 → acceptance */}
          <path d={`M ${HUMAN_X} ${HUMAN_Y + 20} L ${HUMAN_X} ${Y.acceptance - 10} L ${MAIN_X + STAGE_W / 2} ${Y.acceptance}`}
                fill="none" stroke={EDGE_COLOR[humanEdge]} strokeWidth={humanEdge === 'idle' ? 1.2 : 2}
                strokeDasharray={humanEdge === 'idle' ? '4 3' : undefined} />
          {/* 判断菱形框 */}
          <polygon points={`${MAIN_X},${Y.gate1 - 24} ${MAIN_X + 48},${Y.gate1} ${MAIN_X},${Y.gate1 + 24} ${MAIN_X - 48},${Y.gate1}`}
                   className={GATE_STATE_META[gateDesign.state].diamond} strokeWidth={1.4} />
          <polygon points={`${MAIN_X},${Y.gate2 - 24} ${MAIN_X + 48},${Y.gate2} ${MAIN_X},${Y.gate2 + 24} ${MAIN_X - 48},${Y.gate2}`}
                   className={GATE_STATE_META[gateTestPlan.state].diamond} strokeWidth={1.4} />
        </svg>

        {/* 开始 */}
        <span style={{ ...pct(MAIN_X, Y.start), transform: 'translate(-50%, -50%)' }}
              className="absolute rounded-full border border-[var(--v2-border-hairline)] bg-sunken2 px-3 py-0.5 text-[11px] text-t3">
          开始任务
        </span>

        {/* 阶段节点 */}
        {byKey('requirement') && stageButton(byKey('requirement')!, MAIN_X, Y.requirement)}
        {byKey('design') && stageButton(byKey('design')!, MAIN_X, Y.design,
          gateDesign.state === 'no' && gateDesign.noReason ? `理由：${truncate(gateDesign.noReason, 10)}` : undefined)}
        {byKey('implementation') && stageButton(byKey('implementation')!, MAIN_X, Y.implementation)}
        {byKey('test_plan') && stageButton(byKey('test_plan')!, MAIN_X, Y.test_plan,
          gateTestPlan.state === 'no' && gateTestPlan.noReason ? `理由：${truncate(gateTestPlan.noReason, 10)}` : undefined)}
        {te && stageButton(te, MAIN_X, Y.testExecution,
          te.maxAttempts > 1 && te.repairRound > 0 ? `修复 ${te.repairRound}/${te.maxAttempts}` : undefined)}
        {byKey('acceptance') && stageButton(byKey('acceptance')!, MAIN_X, Y.acceptance)}

        {/* 判断节点 */}
        {gateButton(gateDesign, Y.gate1)}
        {gateButton(gateTestPlan, Y.gate2)}

        {/* 人工确认 */}
        <button
          type="button"
          onClick={() => byKey('acceptance') && onSelect(byKey('acceptance')!.id)}
          aria-label={`人工确认（测试例外/轮数上限裁决）${humanEdge !== 'idle' ? '，待处理' : ''}`}
          style={{ ...pct(HUMAN_X, HUMAN_Y), width: 104, transform: 'translate(-50%, -50%)' }}
          className={`absolute flex flex-col items-center justify-center rounded-sm border px-1.5 py-1 text-center text-[11px] leading-tight
            ${humanEdge !== 'idle'
              ? 'border-warn/60 bg-warnsoft text-warnstrong dark:text-warn'
              : 'border-[var(--v2-border-hairline)] bg-sunken2 text-t3'}`}
        >
          <Clock size={12} className="mb-px shrink-0" aria-hidden />
          人工确认
          <span className="text-[10px] opacity-80">例外/轮数上限</span>
        </button>

        {/* 边标签 */}
        {edgeTag('是', MAIN_X + 12, (Y.gate1 + Y.design) / 2 - 4, 'yes')}
        {edgeTag('是', MAIN_X + 12, (Y.gate2 + Y.test_plan) / 2 - 4, 'yes')}
        {edgeTag(gateDesign.state === 'no' ? '否 · 确认跳过' : '否', BYPASS_X - 2, (Y.gate1 + Y.implementation) / 2, 'no')}
        {edgeTag(gateTestPlan.state === 'no' ? '否 · 确认跳过' : '否', BYPASS_X - 2, (Y.gate2 + Y.testExecution) / 2, 'no')}
        {edgeTag('通过', MAIN_X + 14, (Y.testExecution + Y.acceptance) / 2 - 12, 'yes')}
        {repair.visible && edgeTag(repair.label, 248, Y.testExecution - 44, 'loop')}
        {edgeTag('轮数上限 · 转人工', HUMAN_X - 48, Y.testExecution + 36, 'human')}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-t3">
        点击阶段或判断节点查看上下文；「否」分支仅在服务端确认跳过后高亮；开始 / 跳过 / 审批等操作在中央工作区执行。
      </p>
    </div>
  );
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
