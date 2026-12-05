/**
 * 只读分支流程图（核心视觉）：
 * 开始 → 需求分析 → ◇需要技术方案？ --是→ 技术方案 --否(确认跳过)→绕行→ 编码实现
 * → ◇需要测试方案？ --是→ 测试方案 --否→绕行→ 测试执行
 * --通过→ 人工验收；--失败·修复并复测→ 自环；--轮数上限→ 人工确认 → 人工验收。
 * <p>
 * - 状态严格映射服务端 stages / currentStageKey（workflowModel 纯函数）；
 * - 阶段节点与判断菱形是两个独立焦点（SelectedNode 联合类型）：点击只切换查看，
 *   业务决策在中央统一分支决策卡提交；
 * - 纵向图全部 SVG 渲染（preserveAspectRatio meet）随右栏高度等比完整可见，
 *   节点为可聚焦 <g role=button>（Enter/Space）；「否」旁路只在高亮服务端确认
 *   skip 后加粗；动效全部 motion-safe；
 * - 横向步骤条（窄屏）：保留判断 ◇ 语义与回路标签，gate 标签可点选。
 */
import type { KeyboardEvent } from 'react';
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
import type { SelectedNode } from './DevTaskWorkbench';

const STATUS_LABEL: Record<DevTaskStageStatus, string> = {
  pending: '待执行', running: '执行中', waiting_approval: '待审批',
  blocked: '受阻', failed: '未通过', passed: '已通过', skipped: '已跳过',
};

const NODE_FILL: Record<DevTaskStageStatus, { fill: string; stroke: string; text: string }> = {
  pending: { fill: 'var(--v2-bg-surface)', stroke: 'var(--v2-border-hairline)', text: 'var(--v2-text-2)' },
  running: { fill: 'var(--v2-accent-soft)', stroke: 'var(--v2-accent)', text: 'var(--v2-accent)' },
  waiting_approval: { fill: 'var(--v2-warn-soft)', stroke: 'var(--v2-warn)', text: 'var(--v2-warn)' },
  blocked: { fill: 'var(--v2-err-soft)', stroke: 'var(--v2-err)', text: 'var(--v2-err)' },
  failed: { fill: 'var(--v2-err-soft)', stroke: 'var(--v2-err)', text: 'var(--v2-err)' },
  passed: { fill: 'var(--v2-ok-soft)', stroke: 'var(--v2-ok)', text: 'var(--v2-ok)' },
  skipped: { fill: 'var(--v2-bg-sunken)', stroke: 'var(--v2-border-hairline)', text: 'var(--v2-text-3)' },
};

const GATE_META: Record<GateView['state'], { label: string; stroke: string; fill: string; text: string }> = {
  unreached: { label: '未到达', stroke: 'var(--v2-border-hairline)', fill: 'var(--v2-bg-surface)', text: 'var(--v2-text-3)' },
  'pending-judgment': { label: '待判断', stroke: 'var(--v2-warn)', fill: 'var(--v2-warn-soft)', text: 'var(--v2-warn)' },
  yes: { label: '是', stroke: 'var(--v2-ok)', fill: 'var(--v2-ok-soft)', text: 'var(--v2-ok)' },
  no: { label: '否', stroke: 'var(--v2-border-outline)', fill: 'var(--v2-bg-sunken)', text: 'var(--v2-text-3)' },
};

const EDGE_COLOR: Record<EdgeState, string> = {
  idle: 'var(--v2-border-hairline)',
  done: 'var(--v2-ok)',
  active: 'var(--v2-accent)',
};

// ── 固定布局坐标（纵向主干 + 右侧旁路通道，按侧栏可视高度铺开）──
const VB_W = 340;
const VB_H = 866;
const MX = 148;
const BX = 272;
const HX = 274;
const Y = {
  start: 22, requirement: 92, gate1: 186, design: 278, implementation: 370,
  gate2: 464, test_plan: 556, testExecution: 652, acceptance: 824,
};
const HY = 728;
const NW = 128;
const NH = 44;

export function DevTaskWorkflowMap({ stages, selectedNode, currentStageKey, onSelectNode, orientation, testOnly = false }: {
  stages: DevTaskStageView[];
  selectedNode: SelectedNode | null;
  currentStageKey: string | null;
  onSelectNode: (node: SelectedNode) => void;
  orientation: 'vertical' | 'horizontal';
  testOnly?: boolean;
}) {
  const byKey = (key: DevTaskStageView['stageKey']) => stages.find(s => s.stageKey === key);
  const gateDesign = resolveGate(byKey('design'), currentStageKey);
  const gateTestPlan = resolveGate(byKey('test_plan'), currentStageKey);
  const te = byKey('test_execution');
  const repair = repairLoopState(te);
  const humanEdge = humanBranchState(te);
  const passEdge = passEdgeState(te);
  const isStageSelected = (stage: DevTaskStageView) =>
    selectedNode?.kind === 'stage' && selectedNode.stageId === stage.id;
  const isGateSelected = (gateId: string) =>
    selectedNode?.kind === 'gate' && selectedNode.gateId === gateId;

  if (orientation === 'horizontal' || testOnly) {
    const vertical = orientation === 'vertical';
    const repairText = testOnly
      ? te && te.repairRound > 0 && (te.status === 'running' ? '正在复测' : '修复后可复测')
      : repair.label;
    return (
      <ol className={vertical ? 'flex flex-col gap-3' : 'flex flex-wrap items-stretch gap-1'} aria-label="流程步骤">
        {stages.map((stage, index) => {
          const selected = isStageSelected(stage);
          const gate = testOnly ? null : stage.stageKey === 'design' ? gateDesign
            : stage.stageKey === 'test_plan' ? gateTestPlan : null;
          const gateSelected = gate && isGateSelected(gate.info.id);
          return (
            <li key={stage.id} className="flex items-center gap-1">
              {index > 0 && !vertical && <span aria-hidden className="h-0.5 w-3 shrink-0 rounded bg-[var(--v2-border-hairline)]" />}
              {gate && (
                <button
                  type="button"
                  aria-pressed={!!gateSelected}
                  onClick={() => onSelectNode({ kind: 'gate', gateId: gate.info.id })}
                  title={`${gate.info.question}（${GATE_META[gate.state].label}）${gate.state === 'no' && gate.noReason ? `；理由：${gate.noReason}` : ''}`}
                  className={`flex items-center gap-0.5 rounded-sm border px-1 py-0.5 text-[10px]
                    ${GATE_META[gate.state].text}
                    ${gateSelected ? 'border-accent2 ring-2 ring-accent2-ring font-medium' : 'border-[var(--v2-border-hairline)]'}`}
                >
                  <span aria-hidden>◇</span>{gate.info.question.replace('需要', '').replace('？', '')}·{GATE_META[gate.state].label}
                </button>
              )}
              <button
                type="button"
                onClick={() => onSelectNode({ kind: 'stage', stageId: stage.id })}
                aria-pressed={selected}
                aria-current={selected ? 'step' : undefined}
                className={`flex min-h-9 items-center gap-1.5 rounded-sm border px-2 text-13 transition-interactive
                  ${vertical ? 'w-full justify-between px-3' : ''}
                  ${selected ? 'ring-2 ring-accent2-ring font-medium' : ''}
                  ${stage.status === 'running' ? 'motion-safe:animate-pulse' : ''}
                  ${nodeTextClass(stage.status)}`}
              >
                <span className="whitespace-nowrap">{DEV_TASK_STAGE_LABELS[stage.stageKey]}</span>
                <span className="text-[11px] opacity-80">{STATUS_LABEL[stage.status]}</span>
              </button>
            </li>
          );
        })}
        {repair.visible && repairText && (
          <li className="flex items-center gap-1 text-[10px] text-errstrong dark:text-err">
            <span aria-hidden>↻</span>{repairText}
          </li>
        )}
      </ol>
    );
  }

  // ── 纵向：纯 SVG（等比完整显示，节点可聚焦）──
  const onActivate = (handler: () => void) => (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handler();
    }
  };

  const edgePath = (d: string, state: EdgeState) => (
    <path d={d} fill="none" style={{ stroke: EDGE_COLOR[state] }} strokeWidth={state === 'idle' ? 1.8 : 2.8}
          className={state === 'active' ? 'motion-safe:animate-pulse' : undefined} />
  );

  const stageNode = (stage: DevTaskStageView, y: number, extra?: string) => {
    const meta = NODE_FILL[stage.status];
    const selected = isStageSelected(stage);
    const x = MX - NW / 2;
    return (
      <g key={stage.id} role="button" tabIndex={0}
         aria-pressed={selected}
         aria-label={`${DEV_TASK_STAGE_LABELS[stage.stageKey]}，${STATUS_LABEL[stage.status]}${extra ? `，${extra}` : ''}`}
         onClick={() => onSelectNode({ kind: 'stage', stageId: stage.id })}
         onKeyDown={onActivate(() => onSelectNode({ kind: 'stage', stageId: stage.id }))}
         className="cursor-pointer outline-none focus-visible:opacity-100">
        {selected && (
          <rect x={x - 3} y={y - NH / 2 - 3} width={NW + 6} height={NH + 6} rx={6}
                fill="none" style={{ stroke: "var(--v2-accent)" }} strokeWidth={2.4} />
        )}
        <rect x={x} y={y - NH / 2} width={NW} height={NH} rx={4}
              style={{ fill: meta.fill, stroke: meta.stroke }}
              strokeWidth={stage.status === 'running' ? 2 : 1.2}
              strokeDasharray={stage.status === 'skipped' ? '4 3' : undefined}
              className={stage.status === 'running' ? 'motion-safe:animate-pulse' : undefined} />
        <text x={MX} y={y - 4} textAnchor="middle" fontSize={12} style={{ fill: meta.text }} fontWeight={selected ? 600 : 400}>
          {DEV_TASK_STAGE_LABELS[stage.stageKey]}
        </text>
        <text x={MX} y={y + 11} textAnchor="middle" fontSize={9} style={{ fill: meta.text, opacity: 0.95 }}>
          {STATUS_LABEL[stage.status]}{extra ? ` · ${extra}` : ''}
        </text>
      </g>
    );
  };

  const gateNode = (gate: GateView, y: number) => {
    const meta = GATE_META[gate.state];
    const selected = isGateSelected(gate.info.id);
    return (
      <g key={gate.info.id} role="button" tabIndex={0}
         aria-pressed={selected}
         aria-label={`判断：${gate.info.question}，${meta.label}${gate.state === 'no' && gate.noReason ? `，理由：${gate.noReason}` : ''}。点击查看决策卡`}
         onClick={() => onSelectNode({ kind: 'gate', gateId: gate.info.id })}
         onKeyDown={onActivate(() => onSelectNode({ kind: 'gate', gateId: gate.info.id }))}
         className="cursor-pointer outline-none">
        {selected && (
          <polygon points={`${MX},${y - 30} ${MX + 54},${y} ${MX},${y + 30} ${MX - 54},${y}`}
                   fill="none" style={{ stroke: "var(--v2-accent)" }} strokeWidth={2.4} />
        )}
        <polygon points={`${MX},${y - 24} ${MX + 48},${y} ${MX},${y + 24} ${MX - 48},${y}`}
                 style={{ fill: meta.fill, stroke: meta.stroke }} strokeWidth={selected ? 2 : 1.4}
                 strokeDasharray={gate.state === 'no' ? '4 3' : undefined} />
        <text x={MX} y={y - 2} textAnchor="middle" fontSize={9} style={{ fill: meta.text }}>{gate.info.question}</text>
        <text x={MX} y={y + 10} textAnchor="middle" fontSize={9} style={{ fill: meta.text }}
              fontWeight={gate.state === 'pending-judgment' ? 700 : 400}>
          {meta.label}
        </text>
      </g>
    );
  };

  const edgeText = (text: string, x: number, y: number, fill: string, anchor: 'start' | 'middle' = 'middle') => (
    <text x={x} y={y} textAnchor={anchor} fontSize={9} fill={fill}>{text}</text>
  );

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col" aria-label="开发任务流程图">
      <svg viewBox={`0 0 ${VB_W} ${VB_H}`} preserveAspectRatio="xMidYMin meet"
           className="min-h-0 w-full flex-1" role="presentation">
        {/* 主干与分支 */}
        {edgePath(`M ${MX} ${Y.start + 10} L ${MX} ${Y.requirement - NH / 2}`, 'done')}
        {edgePath(`M ${MX} ${Y.requirement + NH / 2} L ${MX} ${Y.gate1 - 24}`, 'done')}
        {edgePath(`M ${MX} ${Y.gate1 + 24} L ${MX} ${Y.design - NH / 2}`, gateDesign.state === 'yes' ? 'done' : 'idle')}
        <path d={`M ${MX + 48} ${Y.gate1} L ${BX} ${Y.gate1} L ${BX} ${Y.implementation} L ${MX + NW / 2} ${Y.implementation}`}
              fill="none" style={{ stroke: gateDesign.state === 'no' ? 'var(--v2-border-outline)' : 'var(--v2-text-3)' }}
              strokeWidth={gateDesign.state === 'no' ? 2.4 : 1.8} strokeDasharray="4 3" />
        {byKey('design') && byKey('implementation')
          && edgePath(`M ${MX} ${Y.design + NH / 2} L ${MX} ${Y.implementation - NH / 2}`,
            trunkEdgeState(byKey('design')!, byKey('implementation')!))}
        {byKey('implementation') && byKey('test_plan')
          && edgePath(`M ${MX} ${Y.implementation + NH / 2} L ${MX} ${Y.gate2 - 24}`,
            trunkEdgeState(byKey('implementation')!, byKey('test_plan')!))}
        {edgePath(`M ${MX} ${Y.gate2 + 24} L ${MX} ${Y.test_plan - NH / 2}`, gateTestPlan.state === 'yes' ? 'done' : 'idle')}
        <path d={`M ${MX + 48} ${Y.gate2} L ${BX} ${Y.gate2} L ${BX} ${Y.testExecution} L ${MX + NW / 2} ${Y.testExecution}`}
              fill="none" style={{ stroke: gateTestPlan.state === 'no' ? 'var(--v2-border-outline)' : 'var(--v2-text-3)' }}
              strokeWidth={gateTestPlan.state === 'no' ? 2.4 : 1.8} strokeDasharray="4 3" />
        {byKey('test_plan') && te
          && edgePath(`M ${MX} ${Y.test_plan + NH / 2} L ${MX} ${Y.testExecution - NH / 2}`,
            trunkEdgeState(byKey('test_plan')!, te!))}
        {edgePath(`M ${MX} ${Y.testExecution + NH / 2} L ${MX} ${Y.acceptance - NH / 2}`, passEdge)}
        {repair.visible && (
          <path d={`M ${MX + NW / 2} ${Y.testExecution - 10} L 322 ${Y.testExecution - 14} L 322 ${Y.testExecution - 32} L ${MX + NW / 2} ${Y.testExecution - 28}`}
                fill="none" style={{ stroke: "var(--v2-err)" }} strokeWidth={repair.state === 'active' ? 2 : 1.4}
                strokeDasharray="3 3" className={repair.state === 'active' ? 'motion-safe:animate-pulse' : undefined} />
        )}
        <path d={`M ${MX + NW / 2} ${Y.testExecution + 14} L ${HX - 56} ${HY - 14} L ${HX - 56} ${HY}`}
              fill="none" style={{ stroke: EDGE_COLOR[humanEdge] }} strokeWidth={humanEdge === 'idle' ? 1.8 : 2.8}
              strokeDasharray={humanEdge === 'idle' ? '4 3' : undefined} />
        <path d={`M ${HX} ${HY + 20} L ${HX} ${Y.acceptance - 10} L ${MX + NW / 2} ${Y.acceptance}`}
              fill="none" style={{ stroke: EDGE_COLOR[humanEdge] }} strokeWidth={humanEdge === 'idle' ? 1.8 : 2.8}
              strokeDasharray={humanEdge === 'idle' ? '4 3' : undefined} />

        {/* 边标签 */}
        {edgeText('是', MX + 14, (Y.gate1 + Y.design) / 2, 'var(--v2-ok)', 'start')}
        {edgeText('是', MX + 14, (Y.gate2 + Y.test_plan) / 2, 'var(--v2-ok)', 'start')}
        {edgeText(gateDesign.state === 'no' ? '否·确认跳过' : '否', BX + 5, (Y.gate1 + Y.implementation) / 2, 'var(--v2-text-3)', 'start')}
        {edgeText(gateTestPlan.state === 'no' ? '否·确认跳过' : '否', BX + 5, (Y.gate2 + Y.testExecution) / 2, 'var(--v2-text-3)', 'start')}
        {edgeText('通过', MX + 14, (Y.testExecution + Y.acceptance) / 2 - 12, 'var(--v2-ok)', 'start')}
        {repair.visible && edgeText(repair.label, 244, Y.testExecution - 42, 'var(--v2-err)')}
        {edgeText('轮数上限·转人工', HX - 62, Y.testExecution + 36, 'var(--v2-warn)')}

        {/* 开始节点 */}
        <rect x={MX - 34} y={Y.start - 10} width={68} height={20} rx={10}
              style={{ fill: "var(--v2-bg-sunken)", stroke: "var(--v2-border-outline)" }} />
        <text x={MX} y={Y.start + 4} textAnchor="middle" fontSize={10} style={{ fill: "var(--v2-text-2)" }}>开始任务</text>

        {/* 阶段节点 */}
        {byKey('requirement') && stageNode(byKey('requirement')!, Y.requirement)}
        {byKey('design') && stageNode(byKey('design')!, Y.design,
          gateDesign.state === 'no' && gateDesign.noReason ? `理由:${truncate(gateDesign.noReason, 8)}` : undefined)}
        {byKey('implementation') && stageNode(byKey('implementation')!, Y.implementation)}
        {byKey('test_plan') && stageNode(byKey('test_plan')!, Y.test_plan,
          gateTestPlan.state === 'no' && gateTestPlan.noReason ? `理由:${truncate(gateTestPlan.noReason, 8)}` : undefined)}
        {te && stageNode(te, Y.testExecution,
          te.maxAttempts > 1 && te.repairRound > 0 ? `修复 ${te.repairRound}/${te.maxAttempts}` : undefined)}
        {byKey('acceptance') && stageNode(byKey('acceptance')!, Y.acceptance)}

        {/* 判断节点 */}
        {gateNode(gateDesign, Y.gate1)}
        {gateNode(gateTestPlan, Y.gate2)}

        {/* 人工确认节点 */}
        <g role="button" tabIndex={0}
           aria-label={`人工确认（测试例外/轮数上限裁决）${humanEdge !== 'idle' ? '，待处理' : ''}`}
           onClick={() => byKey('acceptance') && onSelectNode({ kind: 'stage', stageId: byKey('acceptance')!.id })}
           onKeyDown={onActivate(() => byKey('acceptance') && onSelectNode({ kind: 'stage', stageId: byKey('acceptance')!.id }))}
           className="cursor-pointer outline-none">
          <rect x={HX - 52} y={HY - 20} width={104} height={40} rx={4}
                style={{ fill: humanEdge !== 'idle' ? 'var(--v2-warn-soft)' : 'var(--v2-bg-sunken)', stroke: humanEdge !== 'idle' ? 'var(--v2-warn)' : 'var(--v2-text-3)' }}
                strokeWidth={1.2} />
          <text x={HX} y={HY - 2} textAnchor="middle" fontSize={10}
                style={{ fill: humanEdge !== 'idle' ? 'var(--v2-warn)' : 'var(--v2-text-2)' }}>人工确认</text>
          <text x={HX} y={HY + 11} textAnchor="middle" fontSize={8}
                style={{ fill: humanEdge !== 'idle' ? 'var(--v2-warn)' : 'var(--v2-text-2)' }}>例外/轮数上限</text>
        </g>
      </svg>
    </div>
  );
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function nodeTextClass(status: DevTaskStageStatus): string {
  switch (status) {
    case 'running': return 'border-accent2 bg-accent2-soft text-accent2-strong dark:text-accent2';
    case 'waiting_approval': return 'border-warn/60 bg-warnsoft text-warnstrong dark:text-warn';
    case 'blocked':
    case 'failed': return 'border-err/60 bg-errsoft text-errstrong dark:text-err';
    case 'passed': return 'border-ok/50 bg-oksoft text-ok';
    case 'skipped': return 'border-[var(--v2-border-hairline)] bg-sunken2 text-t3 border-dashed';
    default: return 'border-[var(--v2-border-hairline)] bg-surface2 text-t2';
  }
}
