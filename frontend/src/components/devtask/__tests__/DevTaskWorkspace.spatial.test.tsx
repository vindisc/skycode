/**
 * 空间型工作台组件测试：工作流图状态映射与选中联动、产物导航定位、
 * 紧凑工具菜单（复用 dialogStore）、布局单 DOM。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { DevTaskWorkflowMap } from '../DevTaskWorkflowMap';
import { DevTaskArtifactNavigator } from '../DevTaskArtifactNavigator';
import { DevTaskToolbarMenu } from '../DevTaskToolbarMenu';
import { DevTaskWorkspaceLayout } from '../DevTaskWorkspaceLayout';
import { useDevTaskStore } from '../../../store/devTaskStore';
import { useDialogStore } from '../../../store/dialogStore';
import type { DevTaskStageView } from '../../../types/devtask';

const stage = (id: string, key: DevTaskStageView['stageKey'], status: DevTaskStageView['status'],
               extra?: Partial<DevTaskStageView>): DevTaskStageView => ({
  id, stageKey: key, status, required: true, approvalPolicy: 'manual',
  attemptCount: 0, maxAttempts: 1, repairRound: 0, skipReason: null, resultSummary: null,
  ...extra,
});

const STAGES: DevTaskStageView[] = [
  stage('s1', 'requirement', 'passed', { attemptCount: 1 }),
  stage('s2', 'design', 'waiting_approval', { attemptCount: 1 }),
  stage('s3', 'implementation', 'pending'),
  stage('s4', 'test_plan', 'skipped'),
  stage('s5', 'test_execution', 'failed', { attemptCount: 2, repairRound: 2, maxAttempts: 3 }),
  stage('s6', 'acceptance', 'blocked', { attemptCount: 1 }),
];

describe('DevTaskWorkflowMap', () => {
  it('独立测试任务只显示三个测试阶段，无方案跳过分支', () => {
    const stages = [
      stage('s4', 'test_plan', 'pending'),
      stage('s5', 'test_execution', 'pending'),
      stage('s6', 'acceptance', 'pending'),
    ];
    const onSelect = vi.fn();
    render(<DevTaskWorkflowMap stages={stages} selectedNode={null} currentStageKey="test_plan"
      testOnly onSelectNode={onSelect} orientation="vertical" />);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /测试方案·|需求分析|编码实现/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^测试方案/ }));
    expect(onSelect).toHaveBeenCalledWith({ kind: 'stage', stageId: 's4' });
  });

  it('六阶段与状态标签按服务端 stages 呈现（不只靠颜色）', () => {
    render(<DevTaskWorkflowMap stages={STAGES} selectedNode={{ kind: 'stage', stageId: 's2' }} currentStageKey="design" onSelectNode={vi.fn()} orientation="vertical" />);
    for (const name of ['需求分析', '技术方案', '编码实现', '测试方案', '测试执行', '人工验收']) {
      expect(screen.getByRole('button', { name: new RegExp('^' + name) })).toBeInTheDocument();
    }
    expect(screen.getByText(/已通过/)).toBeInTheDocument();
    expect(screen.getByText(/待审批/)).toBeInTheDocument();
    expect(screen.getByText(/已跳过/)).toBeInTheDocument();
    expect(screen.getByText(/未通过/)).toBeInTheDocument();
    expect(screen.getByText(/受阻/)).toBeInTheDocument();
    // 选中态与提示语
    expect(screen.getByRole('button', { name: /^技术方案/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(/决策在中央卡片提交/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("开发任务流程图")).toBeInTheDocument();
  });

  it('点击节点只切换查看（回调选中，不触发业务）', () => {
    const onSelect = vi.fn();
    render(<DevTaskWorkflowMap stages={STAGES} selectedNode={null} currentStageKey="design" onSelectNode={onSelect} orientation="horizontal" />);
    fireEvent.click(screen.getAllByRole('button', { name: /^需求分析/ })[0]);
    expect(onSelect).toHaveBeenCalledWith({ kind: 'stage', stageId: 's1' });
  });

  it('running 节点带 motion-safe 动画类；非 running 无', () => {
    const withRunning = [stage('r1', 'requirement', 'running'), ...STAGES.slice(1)];
    const { container, rerender } = render(
      <DevTaskWorkflowMap stages={withRunning} selectedNode={null} currentStageKey="requirement" onSelectNode={vi.fn()} orientation="vertical" />);
    // 纵向图为 SVG：running 阶段节点的 rect 带 motion-safe 动画类
    const runningRect = container.querySelectorAll('g[role="button"] rect')[0];
    expect(runningRect.getAttribute('class') ?? '').toContain('motion-safe:animate-pulse');
    rerender(<DevTaskWorkflowMap stages={STAGES} selectedNode={null} currentStageKey="design" onSelectNode={vi.fn()} orientation="vertical" />);
    const idleRect = container.querySelectorAll('g[role="button"] rect')[0];
    expect(idleRect.getAttribute('class') ?? '').not.toContain('animate-pulse');
  });
});

describe('DevTaskArtifactNavigator', () => {
  beforeEach(() => {
    useDevTaskStore.setState({
      artifacts: [
        { id: 'a1', stageId: 's1', artifactType: 'requirement_summary', title: '需求摘要',
          content: 'x', contentType: 'markdown', version: 1, createdAt: '2026-11-29T00:00:00Z' },
        { id: 'a2', stageId: 's1', artifactType: 'workspace_map', title: '地图',
          content: '{}', contentType: 'json', version: 1, createdAt: '2026-11-29T00:00:00Z' },
      ] as never,
      artifactsRefreshing: false, artifactsError: null, currentTaskId: 't1',
    });
  });

  it('按阶段分组并显示类型/版本；点击定位回调', () => {
    const onFocus = vi.fn();
    render(<DevTaskArtifactNavigator stages={STAGES} focusStageId="s1" onFocusArtifact={onFocus} />);
    expect(screen.getByText('需求分析')).toBeInTheDocument(); // 分组头
    expect(screen.getByText('交付物').parentElement).toHaveTextContent('交付物（1）');
    expect(screen.queryByText(/地图 v1/)).not.toBeInTheDocument(); // 工作区地图是内部上下文
    const group = screen.getByRole('button', { name: /需求分析/ });
    fireEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/需求 v1/)).not.toBeInTheDocument();
    fireEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'true');
    const item = screen.getByText(/需求 v1/);
    fireEvent.click(item.closest('button')!);
    expect(onFocus).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1', stageId: 's1' }));
  });

  it('本阶段/全部只切换侧栏列表，不影响中央产物选择', () => {
    useDevTaskStore.setState({ artifacts: [
      { id: 'a1', stageId: 's1', artifactType: 'requirement_summary', title: '需求摘要', content: 'x', contentType: 'markdown', version: 1, createdAt: '2026-11-29T00:00:00Z' },
      { id: 'a3', stageId: 's3', artifactType: 'test_plan', title: '测试方案', content: '# 方案', contentType: 'markdown', version: 1, createdAt: '2026-11-29T00:00:00Z' },
    ] as never });
    const { container } = render(<DevTaskArtifactNavigator stages={STAGES} focusStageId="s1" onFocusArtifact={vi.fn()} />);
    expect(screen.getByText('需求摘要')).toBeInTheDocument();
    expect(screen.queryByText('测试方案')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    expect(screen.getByText('需求摘要')).toBeInTheDocument();
    expect(screen.getByText('测试方案')).toBeInTheDocument();
    expect(container.querySelector('article')).toBeNull();
  });

  it('刷新失败保留数据并显示提示', () => {
    useDevTaskStore.setState({ artifactsError: '网络错误' });
    render(<DevTaskArtifactNavigator stages={STAGES} focusStageId="s1" onFocusArtifact={vi.fn()} />);
    expect(screen.getByText(/刷新失败：网络错误/)).toBeInTheDocument();
    expect(screen.getByText(/需求 v1/)).toBeInTheDocument();
  });
});

describe('DevTaskToolbarMenu', () => {
  it('紧凑菜单四项复用全局 dialogStore', () => {
    render(<DevTaskToolbarMenu />);
    fireEvent.click(screen.getByRole('button', { name: '更多工具' }));
    for (const item of ['MCP 管理', '记忆', 'Skill 管理', '设置']) {
      expect(screen.getByRole('menuitem', { name: item })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('menuitem', { name: '设置' }));
    expect(useDialogStore.getState().activeDialog).toBe('settings');
  });
});

describe('DevTaskWorkspaceLayout', () => {
  it('单 DOM：横向步骤与纵向图各一份，中央只渲染一次', () => {
    const Center = () => <div data-testid="center-once" />;
    render(
      <DevTaskWorkspaceLayout
        overview={<div data-testid="ov" />}
        navigator={<div data-testid="nav" />}
        workflow={<div data-testid="wf-vertical" />}
        workflowBar={<div data-testid="wf-bar" />}
        centerRef={createRef<HTMLDivElement>()}
        center={<Center />} />,
    );
    expect(screen.getAllByTestId('center-once')).toHaveLength(1);
    expect(screen.getByTestId('wf-vertical')).toBeInTheDocument();
    expect(screen.getByTestId('wf-bar')).toBeInTheDocument();
  });
});
