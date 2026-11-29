/**
 * 统一分支决策卡：未决显示是/否操作；「是」走阶段级 start、「否」必填理由走 skip；
 * 已决显示结果；提交失败保留状态并提示（方案 §9.2.9）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DevTaskGateDecisionCard } from '../DevTaskGateDecisionCard';
import { useDevTaskStore } from '../../../store/devTaskStore';
import { devTaskApi } from '../../../api/devTaskApi';
import type { DevTaskStageView } from '../../../types/devtask';

vi.mock('../../../api/devTaskApi', () => ({
  devTaskApi: {
    startStage: vi.fn(),
    skipStage: vi.fn(),
  },
}));

const stage = (status: DevTaskStageView['status'], extra?: Partial<DevTaskStageView>): DevTaskStageView => ({
  id: 'st-design', stageKey: 'design', status, required: true, approvalPolicy: 'manual',
  attemptCount: 0, maxAttempts: 1, repairRound: 0, skipReason: null, resultSummary: null,
  ...extra,
});

const detail = {
  id: 't1', currentStageKey: 'design',
} as never;

beforeEach(() => {
  vi.mocked(devTaskApi.startStage).mockReset().mockResolvedValue(undefined as never);
  vi.mocked(devTaskApi.skipStage).mockReset().mockResolvedValue(undefined as never);
  useDevTaskStore.setState({
    detail, detailLoading: false, actionError: null,
    events: [], latestSeq: 0, approvals: [], artifacts: [],
    artifactsRefreshing: false, artifactsError: null,
    pendingInteractions: [], tasks: [], tasksLoading: false, tasksError: null,
    panelActive: true, currentTaskId: 't1',
  });
});

describe('DevTaskGateDecisionCard', () => {
  it('当前 pending 阶段：显示精简的「是 / 否」选择，默认不显示理由框', () => {
    render(<DevTaskGateDecisionCard stage={stage('pending')} onVisitStage={vi.fn()} />);
    expect(screen.getByRole('button', { name: '是' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '否' })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('填写跳过理由')).not.toBeInTheDocument();
  });

  it('点击「否」后才显示理由输入；填写后确认跳过', async () => {
    render(<DevTaskGateDecisionCard stage={stage('pending')} onVisitStage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '否' }));
    expect(screen.getByPlaceholderText('填写跳过理由')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认跳过' })).toBeDisabled();
    expect(devTaskApi.skipStage).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('填写跳过理由'), { target: { value: '改动很小' } });
    fireEvent.click(screen.getByRole('button', { name: '确认跳过' }));
    await waitFor(() => expect(devTaskApi.skipStage).toHaveBeenCalledWith('t1', 'st-design', '改动很小'));
  });

  it('取消跳过后收起理由输入', () => {
    render(<DevTaskGateDecisionCard stage={stage('pending')} onVisitStage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '否' }));
    fireEvent.change(screen.getByPlaceholderText('填写跳过理由'), { target: { value: '暂不需要' } });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByPlaceholderText('填写跳过理由')).not.toBeInTheDocument();
  });

  it('选「是」调用阶段级 start（精确启动关联阶段）', async () => {
    render(<DevTaskGateDecisionCard stage={stage('pending')} onVisitStage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '是' }));
    await waitFor(() => expect(devTaskApi.startStage).toHaveBeenCalledWith('t1', 'st-design'));
  });

  it('已选否：显示结果与理由，不再给操作按钮', () => {
    render(<DevTaskGateDecisionCard
      stage={stage('skipped', { skipReason: '不需要方案' })} onVisitStage={vi.fn()} />);
    expect(screen.getByText(/已选择「否」/)).toBeInTheDocument();
    expect(screen.getByText(/理由：不需要方案/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '是' })).not.toBeInTheDocument();
  });

  it('未到达（pending 但非当前阶段）：只说明，不给操作', () => {
    useDevTaskStore.setState({ detail: Object.assign({}, detail, { currentStageKey: 'requirement' }) } as never);
    render(<DevTaskGateDecisionCard stage={stage('pending')} onVisitStage={vi.fn()} />);
    expect(screen.getByText(/未到达/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '是' })).not.toBeInTheDocument();
  });
});
