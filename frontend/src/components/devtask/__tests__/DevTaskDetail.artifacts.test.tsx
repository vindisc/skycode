/**
 * DevTaskDetail 产物可见性组件测试：
 * 焦点阶段选择、产物卡分组/版本展开、空产物诊断态、刷新失败保留提示。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { DevTaskDetail, pickFocusStage } from '../DevTaskDetail';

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
import type { DevTaskDetail as DevTaskDetailType, DevTaskStageView } from '../../../types/devtask';

vi.mock('../../../api/devTaskApi', () => ({
  devTaskApi: {
    detail: vi.fn(),
    events: vi.fn(),
    approvals: vi.fn(),
    artifacts: vi.fn(),
    pendingInteractions: vi.fn(),
    start: vi.fn(),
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
