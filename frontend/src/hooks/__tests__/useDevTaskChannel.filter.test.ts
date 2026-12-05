/**
 * 产物刷新事件过滤（纯函数契约）：
 * 阶段结果类事件触发产物刷新；普通时间线事件（用户发言/审批决定等）不触发。
 */
import { describe, expect, it } from 'vitest';
import { shouldRefreshArtifacts } from '../useDevTaskChannel';

describe('shouldRefreshArtifacts', () => {
  it('阶段结果、受阻、对账和审批请求触发刷新', () => {
    for (const type of ['stage_run_finished', 'stage_passed', 'stage_blocked', 'stage_reconciled', 'approval_requested']) {
      expect(shouldRefreshArtifacts(type)).toBe(true);
    }
  });

  it('普通事件不触发产物拉取', () => {
    for (const type of ['user_message', 'approval_decided', 'stage_started', 'task_created', undefined]) {
      expect(shouldRefreshArtifacts(type)).toBe(false);
    }
  });
});
