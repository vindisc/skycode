/**
 * devTaskStore 时间线与打开失败路径测试：
 * - 超 100 条事件分页拉齐（不再静默截断）
 * - 并发同游标补取只追加一份（单飞合并）
 * - 切换/关闭任务后 latestSeq 归零（跨任务游标残留）
 * - openTask 非 404 失败记入 openError（区别于「任务不存在」）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockedObject } from 'vitest';
import { devTaskApi } from '../api/devTaskApi';
import type { DevTaskEventView } from '../types/devtask';
import { EVENTS_PAGE_SIZE, resetArtifactsRefreshState, useDevTaskStore } from './devTaskStore';
import type { DevTaskDetail } from '../types/devtask';

vi.mock('../api/devTaskApi', () => ({
  devTaskApi: {
    list: vi.fn(),
    detail: vi.fn(),
    events: vi.fn(),
    approvals: vi.fn(),
    artifacts: vi.fn(),
    pendingInteractions: vi.fn(),
  },
}));

const api = devTaskApi as unknown as MockedObject<typeof devTaskApi>;

const event = (seq: number, id = seq): DevTaskEventView => ({
  id, seq, type: 'stage_started', actorType: 'user', actorId: 'u',
  payload: {}, createdAt: '2026-11-29T00:00:00Z',
});

const detail = (id: string): DevTaskDetail => ({
  id, title: 't', kind: 'requirement', requirement: null, status: 'ready',
  workspaceRoot: null, projectId: null, projectRegistered: false,
  permissionMode: 'DEFAULT', maxRepairRounds: 3, currentStageKey: null,
  version: 1, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z',
  stages: [],
});

beforeEach(() => {
  resetArtifactsRefreshState();
  vi.resetAllMocks();
  api.list.mockResolvedValue({ tasks: [], hasMore: false, nextCursor: null });
  api.detail.mockResolvedValue(detail('t1'));
  api.approvals.mockResolvedValue([]);
  api.artifacts.mockResolvedValue([]);
  api.pendingInteractions.mockResolvedValue([]);
  useDevTaskStore.setState({
    panelActive: true, currentTaskId: null, detail: null, detailLoading: false,
    openError: null, events: [], latestSeq: 0, tasks: [], tasksLoading: false, tasksError: null,
  });
});

describe('loadEventsAfter 分页与去重', () => {
  it('超过一页的事件按游标翻页拉齐，latestSeq 到达全量最新', async () => {
    const total = EVENTS_PAGE_SIZE + 37;
    api.events.mockImplementation(async (_taskId, afterSeq?: number) => {
      const cursor = afterSeq ?? 0;
      const events = Array.from({ length: Math.min(EVENTS_PAGE_SIZE, total - cursor) },
        (_, i) => event(cursor + i + 1));
      return { events, latestSeq: total };
    });
    await useDevTaskStore.getState().openTask('t1');
    const { events, latestSeq } = useDevTaskStore.getState();
    expect(events).toHaveLength(total);
    expect(latestSeq).toBe(total);
    expect(api.events.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('并发同游标补取只追加一份事件（单飞合并 + 补拉不重复）', async () => {
    useDevTaskStore.setState({ currentTaskId: 't1' });
    let firstPageResolve: ((v: { events: DevTaskEventView[]; latestSeq: number }) => void) | null = null;
    api.events.mockImplementationOnce(() => new Promise(resolve => { firstPageResolve = resolve; }));
    const first = useDevTaskStore.getState().loadEventsAfter('t1', 0);
    const second = useDevTaskStore.getState().loadEventsAfter('t1', 0); // 同任务并发 → 合并
    const release = firstPageResolve as ((v: { events: DevTaskEventView[]; latestSeq: number }) => void) | null;
    release?.({ events: [event(1)], latestSeq: 1 });
    await Promise.all([first, second]);
    // 单飞期间第二条触发补拉标记；补拉只取游标之后的新事件
    expect(useDevTaskStore.getState().events.map(e => e.seq)).toEqual([1]);
  });

  it('追加去重：重复事件按 id 合并，不产生重复时间线行', async () => {
    useDevTaskStore.setState({ currentTaskId: 't1' });
    api.events
      .mockResolvedValueOnce({ events: [event(1, 101)], latestSeq: 1 })
      .mockResolvedValueOnce({ events: [event(1, 101), event(2, 102)], latestSeq: 2 });
    const store = useDevTaskStore.getState();
    await store.loadEventsAfter('t1', 0);
    await store.loadEventsAfter('t1', 1);
    const events = useDevTaskStore.getState().events;
    expect(events.map(e => e.seq)).toEqual([1, 2]);
    expect(new Set(events.map(e => e.id)).size).toBe(2);
  });
});

describe('latestSeq 跨任务残留', () => {
  it('切换任务与关闭任务后游标归零', async () => {
    api.events.mockResolvedValue({ events: [event(30)], latestSeq: 30 });
    await useDevTaskStore.getState().openTask('t1');
    expect(useDevTaskStore.getState().latestSeq).toBe(30);
    useDevTaskStore.getState().closeTask();
    expect(useDevTaskStore.getState().latestSeq).toBe(0);
  });
});

describe('openTask 失败路径', () => {
  it('非 404 失败记入 openError，不再一律显示「任务不存在或已删除」', async () => {
    api.detail.mockRejectedValue(Object.assign(new Error('服务暂不可用'), { code: 'HTTP_503', status: 503 }));
    await useDevTaskStore.getState().openTask('t1');
    expect(useDevTaskStore.getState().openError).toBe('服务暂不可用');
    expect(useDevTaskStore.getState().detail).toBeNull();
    // 重试成功后清空
    api.detail.mockResolvedValue(detail('t1'));
    await useDevTaskStore.getState().openTask('t1');
    expect(useDevTaskStore.getState().openError).toBeNull();
    expect(useDevTaskStore.getState().detail?.id).toBe('t1');
  });

  it('404 走 openError 通道但保持空 detail（UI 侧据此显示「不存在」）', async () => {
    api.detail.mockRejectedValue(Object.assign(new Error('请求失败（HTTP 404）'), { code: 'HTTP_404', status: 404 }));
    await useDevTaskStore.getState().openTask('t1');
    const state = useDevTaskStore.getState();
    // openError 有值、detail 为空：UI 依据 code/status 判定 404 文案
    expect(state.detail).toBeNull();
    expect(state.openError).toContain('404');
  });
});
