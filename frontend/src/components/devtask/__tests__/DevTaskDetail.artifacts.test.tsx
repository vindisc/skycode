/**
 * DevTaskDetail 产物可见性组件测试：
 * 焦点阶段选择、产物卡分组/版本展开、空产物诊断态、刷新失败保留提示。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DevTaskDetail, pickFocusStage } from '../DevTaskDetail';
import { devTaskApi } from '../../../api/devTaskApi';

/** 受控包装：模拟 Workbench 对 selectedStageId 的提升持有。 */
function Harness() {
  const [selectedNode, setSelectedNode] = useState<Parameters<typeof DevTaskDetail>[0]['selectedNode']>(null);
  return (
    <DevTaskDetail
      selectedNode={selectedNode}
      onSelectNode={setSelectedNode}
      artifactFocus={null}
      onFocusArtifact={vi.fn()}
    />
  );
}

import { useDevTaskStore } from '../../../store/devTaskStore';
import type { DevTaskArtifactView, DevTaskDetail as DevTaskDetailType, DevTaskStageView } from '../../../types/devtask';

vi.mock('../../../api/devTaskApi', () => ({
  devTaskApi: {
    detail: vi.fn(),
    events: vi.fn(),
    approvals: vi.fn(),
    artifacts: vi.fn(),
    pendingInteractions: vi.fn(),
    start: vi.fn(),
    startStage: vi.fn(),
    skipStage: vi.fn(),
    retryStage: vi.fn(),
    decideApproval: vi.fn(),
    sendMessage: vi.fn(),
    decideInteraction: vi.fn(),
    archive: vi.fn(),
    associateWorkspace: vi.fn(),
  },
}));

const stage = (id: string, key: DevTaskStageView['stageKey'], status: DevTaskStageView['status']): DevTaskStageView => ({
  id, stageKey: key, status, required: true, approvalPolicy: 'manual',
  attemptCount: 1, maxAttempts: 1, repairRound: 0, skipReason: null, resultSummary: null,
});

const detail: DevTaskDetailType = {
  id: 't1', title: '任务一', kind: 'requirement', requirement: '需求正文',
  status: 'waiting_approval', workspaceRoot: '/app/workspace/p', projectId: 'p1',
  projectRegistered: true, permissionMode: 'DEFAULT', maxRepairRounds: 3,
  currentStageKey: 'design', version: 2,
  createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z',
  stages: [
    stage('st-req', 'requirement', 'passed'),
    stage('st-design', 'design', 'waiting_approval'),
    stage('st-impl', 'implementation', 'pending'),
    stage('st-test-plan', 'test_plan', 'pending'),
    stage('st-test-exec', 'test_execution', 'pending'),
    stage('st-accept', 'acceptance', 'pending'),
  ],
};

function traceArtifact(attempt: number, content: string): DevTaskArtifactView {
  return {
    id: `trace-${attempt}`, stageId: 'st-test-exec', artifactType: 'test_case_trace', contentType: 'json',
    title: `测试记录 · 尝试 ${attempt}`, version: 1, content,
    createdAt: `2026-11-29T00:0${attempt}:00Z`,
  };
}

beforeEach(() => {
  useDevTaskStore.setState({
    panelActive: true, currentTaskId: 't1', detail, detailLoading: false,
    events: [], latestSeq: 0, approvals: [], artifacts: [],
    artifactsRefreshing: false, artifactsError: null,
    pendingInteractions: [], actionError: null, tasks: [], tasksLoading: false, tasksError: null,
  });
});

describe('pickFocusStage 焦点优先级', () => {
  it('running > waiting_approval > blocked/failed > 最近 passed > 下一个 pending', () => {
    const stages = [
      stage('a', 'requirement', 'passed'),
      stage('b', 'design', 'passed'),
      stage('c', 'implementation', 'pending'),
    ];
    expect(pickFocusStage(stages)?.id).toBe('c'); // 下一个待执行优先于最近完成
    expect(pickFocusStage([stage('x', 'design', 'waiting_approval')])?.id).toBe('x');
    expect(pickFocusStage([stage('run', 'implementation', 'running'), stage('approval', 'design', 'waiting_approval')])?.id).toBe('approval');
    expect(pickFocusStage([stage('y', 'test_execution', 'failed')])?.id).toBe('y');
    expect(pickFocusStage([stage('z', 'requirement', 'running')])?.id).toBe('z');
    expect(pickFocusStage([])).toBeNull();
  });
});

describe('DevTaskDetail 产物区', () => {
  it('授权超时展示中文原因，重试时将旧原因标为上次执行', () => {
    const blocked: DevTaskStageView = {
      ...stage('st-req', 'requirement', 'blocked'), resultSummary: 'decision_deadline_exceeded',
    };
    const expired: DevTaskDetailType = {
      ...detail, status: 'blocked', currentStageKey: 'requirement',
      stages: [blocked, ...detail.stages.slice(1).map(candidate => ({ ...candidate, status: 'pending' as const }))],
    };
    useDevTaskStore.setState({
      detail: expired, events: [{
        id: 1, seq: 1, type: 'stage_blocked', actorType: 'system', actorId: null,
        payload: { reason: 'decision_deadline_exceeded' }, createdAt: detail.createdAt,
      }],
    });
    render(<Harness />);
    expect(screen.getAllByText('等待工具授权超时')).toHaveLength(2);
    expect(screen.queryByText(/decision_deadline_exceeded/)).not.toBeInTheDocument();

    act(() => useDevTaskStore.setState({
      detail: { ...expired, status: 'in_progress', stages: [
        { ...blocked, status: 'running', attemptCount: 2 }, ...expired.stages.slice(1),
      ] },
    }));
    expect(screen.getByText('上次执行 ·').parentElement).toHaveTextContent('等待工具授权超时');
    expect(screen.getByText(/正在进行：需求分析/)).toBeVisible();
  });

  it('当前轮次的审批材料同步完成前，旧方案不能解锁审批', () => {
    const artifact: DevTaskArtifactView = {
      id: 'old-design', stageId: 'st-design', artifactType: 'design',
      content: '旧方案正文', title: '技术方案（第 1 次）', contentType: 'markdown',
      version: 1, createdAt: detail.createdAt,
    };
    useDevTaskStore.setState({
      artifacts: [artifact], artifactsRefreshing: true,
      approvals: [{
        id: 'approval', stageId: 'st-design', approvalType: 'stage_result', status: 'pending',
        payload: { attempt: 2, reviewArtifactId: 'new-design' }, createdAt: detail.createdAt,
        decision: null, reason: null, version: 1,
      }],
    });
    render(<Harness />);
    expect(screen.getByText('正在同步审批材料…')).toBeVisible();
    const approve = screen.getByRole('button', { name: '同意' });
    expect(approve).toBeDisabled();
    act(() => useDevTaskStore.setState({
      artifacts: [{ ...artifact, id: 'new-design', content: '第二轮技术方案正文' }], artifactsRefreshing: false,
    }));
    expect(within(document.getElementById('devtask-approvals')!).getByText('第二轮技术方案正文')).toBeVisible();
    expect(approve).toBeEnabled();
  });

  it('一次点击确认当前测试方案并启动指定的测试执行阶段', async () => {
    const planApproval = {
      id: 'test-plan-approval', stageId: 'st-test-plan', approvalType: 'stage_result' as const,
      status: 'pending' as const, payload: { attempt: 1 }, createdAt: detail.createdAt,
      decision: null, reason: null, version: 2,
    };
    useDevTaskStore.setState({
      detail: {
        ...detail, currentStageKey: 'test_plan', stages: detail.stages.map(candidate => ({
          ...candidate,
          status: candidate.stageKey === 'test_plan' ? 'waiting_approval'
            : candidate.stageKey === 'test_execution' || candidate.stageKey === 'acceptance' ? 'pending' : 'passed',
        })),
      },
      approvals: [planApproval],
      artifacts: [{
        id: 'plan', stageId: 'st-test-plan', artifactType: 'test_plan',
        content: '测试方案正文', title: '测试方案（第 1 次）', contentType: 'markdown',
        version: 1, createdAt: detail.createdAt,
      }],
    });
    vi.mocked(devTaskApi.decideApproval).mockResolvedValueOnce({ ...planApproval, status: 'approved' });
    vi.mocked(devTaskApi.startStage).mockResolvedValueOnce(stage('st-test-exec', 'test_execution', 'running'));
    vi.mocked(devTaskApi.detail).mockResolvedValueOnce(useDevTaskStore.getState().detail!);
    vi.mocked(devTaskApi.approvals).mockResolvedValueOnce([]);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '确认方案并开始测试' }));
    await waitFor(() => expect(devTaskApi.startStage).toHaveBeenCalledWith('t1', 'st-test-exec'));
    expect(devTaskApi.decideApproval).toHaveBeenCalledWith('t1', planApproval.id, 'approve', undefined, 2);
  });

  it('选中阶段产物按类型分组、最新版本默认展开', async () => {
    useDevTaskStore.setState({
      artifacts: [
        { id: 'a2', stageId: 'st-req', artifactType: 'requirement_summary', title: '需求摘要 v2',
          content: '第二版正文', contentType: 'markdown', version: 2, createdAt: '2026-11-29T02:00:00Z' },
        { id: 'a1', stageId: 'st-req', artifactType: 'requirement_summary', title: '需求摘要 v1',
          content: '第一版正文', contentType: 'markdown', version: 1, createdAt: '2026-11-29T01:00:00Z' },
        { id: 'm1', stageId: 'st-req', artifactType: 'workspace_map', title: '地图',
          content: '{}', contentType: 'json', version: 1, createdAt: '2026-11-29T00:30:00Z' },
      ] as never,
    });

    render(<Harness />);
    // 焦点在 waiting_approval 的 design；点击 requirement 阶段 chip 切换
    fireEvent.click(within(screen.getByLabelText('流程步骤')).getByRole('button', { name: /需求分析/ }));
    expect(screen.getByText('第二版正文')).toBeInTheDocument();   // 最新版本默认展开
    expect(screen.queryByText('第一版正文')).not.toBeInTheDocument(); // 旧版本默认折叠
    expect(screen.getAllByText('最新')).toHaveLength(1); // 仅展示正式交付物
    expect(screen.getByText(/2 个版本/)).toBeInTheDocument();
    expect(screen.queryByText('工作区地图')).not.toBeInTheDocument();
    expect(screen.queryByText(/结构化/)).not.toBeInTheDocument();
    const artifactRow = screen.getByText('第二版正文').closest('li');
    const artifactToggle = artifactRow?.querySelector('button');
    expect(artifactToggle).not.toBeNull();
    fireEvent.click(artifactToggle!);
    expect(screen.queryByText('第二版正文')).not.toBeInTheDocument();
    fireEvent.click(artifactToggle!);
    expect(screen.getByText('第二版正文')).toBeInTheDocument();
  });

  it('阶段待审批时隐藏开始入口，主操作展示审批入口', () => {
    useDevTaskStore.setState({ approvals: [{
      id: 'approval-1', stageId: 'st-design', approvalType: 'stage_result', status: 'pending',
      payload: { hint: '请审阅技术方案' }, decision: null, reason: null, version: 1,
      createdAt: '2026-11-29T00:00:00Z',
    }] as never });
    render(<Harness />);
    expect(screen.getByText('技术方案 · 待你审批')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /开始：/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看审批' })).toBeInTheDocument();
    expect(screen.getByText('请审阅技术方案')).toBeInTheDocument();
  });

  it('展示关联业务规则的用例、退出码和不同执行状态，可展开历史尝试', () => {
    const rule = '提交过期版本不能改动标题';
    const caseData = {
      id: 'TC-1', rule, command: 'node scripts/check.mjs', expectedExitCode: 0,
    };
    const latest = traceArtifact(2, JSON.stringify({ schemaVersion: 1, attempt: 2, cases: [
      { ...caseData, status: 'passed', exitCode: 0, detail: '复测通过 <img src=x>' },
      { id: 'TC-2', rule: '获准后执行', status: 'blocked', exitCode: null, detail: '未获授权' },
      { id: 'TC-3', rule: '补测归档', status: 'not_run' },
    ] }));
    const previous = traceArtifact(1, JSON.stringify({ schemaVersion: 1, attempt: 1, cases: [
      { ...caseData, status: 'failed', exitCode: 1, detail: '修改前断言失败' },
    ] }));
    useDevTaskStore.setState({ artifacts: [latest, previous] });
    render(<Harness />);
    fireEvent.click(within(screen.getByLabelText('流程步骤')).getByRole('button', { name: /测试执行/ }));

    const currentCases = within(screen.getByRole('list', { name: '测试用例执行记录' }));
    const currentCase = within(currentCases.getAllByRole('listitem')[0]);
    expect(currentCase.getByText('TC-1')).toBeInTheDocument();
    expect(currentCase.getByText(rule)).toBeInTheDocument();
    expect(currentCase.getByText('通过')).toBeInTheDocument();
    expect(currentCase.getByText('node scripts/check.mjs')).toBeInTheDocument();
    expect(currentCase.getByText('预期退出码').nextElementSibling).toHaveTextContent('0');
    expect(currentCase.getByText('实际退出码').nextElementSibling).toHaveTextContent('0');
    expect(currentCase.getByText('复测通过 <img src=x>')).toBeInTheDocument();
    expect(currentCase.queryByRole('img')).not.toBeInTheDocument();
    expect(currentCases.getByText('受阻')).toBeInTheDocument();
    expect(currentCases.getByText('未执行')).toBeInTheDocument();
    expect(currentCases.queryByText('缺陷草稿', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('修改前断言失败')).not.toBeInTheDocument();

    fireEvent.click(document.getElementById('devtask-artifact-trace-1')!.querySelector('button')!);
    const previousCases = within(screen.getAllByRole('list', { name: '测试用例执行记录' })[1]);
    expect(previousCases.getAllByText(rule)[0]).toBeVisible();
    expect(previousCases.getByText('失败')).toBeInTheDocument();
    expect(previousCases.getByText('实际退出码').nextElementSibling).toHaveTextContent('1');
    expect(previousCases.getByText('修改前断言失败')).toBeInTheDocument();
    const draft = previousCases.getByText('缺陷草稿', { exact: true }).closest('details')!;
    draft.open = true;
    expect(within(draft).getByText('第 1 次执行记录的实际退出码为 1。')).toBeVisible();
    expect(within(draft).getByText('第 2 次复测通过，实际退出码 0。')).toBeVisible();
  });

  it('同编号但业务规则不同的历史用例不会被当成原缺陷已通过复测', () => {
    const sample = { id: 'TC-1', command: 'npm test', expectedExitCode: 0 };
    const original = traceArtifact(1, JSON.stringify({ schemaVersion: 1, attempt: 1, cases: [
      { ...sample, rule: '空输入时报错', status: 'failed', exitCode: 1 },
    ] }));
    const changed = traceArtifact(2, JSON.stringify({ schemaVersion: 1, attempt: 2, cases: [
      { ...sample, rule: '非空输入时返回结果', status: 'passed', exitCode: 0 },
    ] }));
    useDevTaskStore.setState({ artifacts: [changed, original] });
    render(<Harness />);
    fireEvent.click(within(screen.getByLabelText('流程步骤')).getByRole('button', { name: /测试执行/ }));
    fireEvent.click(document.getElementById('devtask-artifact-trace-1')!.querySelector('button')!);
    const draft = screen.getByText('缺陷草稿', { exact: true }).closest('details')!;
    draft.open = true;
    expect(within(draft).getByText('暂无后续复测记录。')).toBeVisible();
    expect(within(draft).queryByText(/复测通过/)).not.toBeInTheDocument();
  });

  it('资料历史可打开旧格式用例记录并查看原文', () => {
    const raw = '{"schemaVersion":0,"旧格式":"<script>示例</script>"}';
    useDevTaskStore.setState({ artifacts: [traceArtifact(1, raw)] });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /资料历史/ }));
    fireEvent.click(screen.getByRole('button', { name: /测试记录 · 尝试 1/ }));

    expect(screen.getByText('这份记录无法按用例显示，原始记录如下。')).toBeInTheDocument();
    expect(screen.getByText(raw)).toBeInTheDocument();
  });

  it('阶段已通过但无产物显示诊断空态（不是静默 0 条）', async () => {
    useDevTaskStore.setState({ artifacts: [] });
    render(<Harness />);
    fireEvent.click(within(screen.getByLabelText('流程步骤')).getByRole('button', { name: /需求分析/ }));
    expect(screen.getByText('阶段已通过，但没有可读产物。')).toBeInTheDocument();
  });

  it('产物刷新失败提示保留旧数据并给重试入口', async () => {
    useDevTaskStore.setState({
      artifacts: [{ id: 'keep', stageId: 'st-req', artifactType: 'requirement_summary',
        title: '保留产物', content: '旧内容', contentType: 'markdown', version: 1,
        createdAt: '2026-11-29T00:00:00Z' }] as never,
      artifactsError: '网络错误',
    });
    render(<Harness />);
    fireEvent.click(within(screen.getByLabelText('流程步骤')).getByRole('button', { name: /需求分析/ }));
    expect(screen.getByText(/产物刷新失败：网络错误/)).toBeInTheDocument();
    expect(screen.getByText('旧内容')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /重试/ })).toBeInTheDocument();
  });
});
