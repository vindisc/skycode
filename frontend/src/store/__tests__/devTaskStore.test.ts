/**
 * devTaskStore：面板开关、任务打开时拉取聚合数据、时间线增量合并（seq 游标语义）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDevTaskStore } from '../devTaskStore';
import type { DevTaskDetail } from '../../types/devtask';

const detail: DevTaskDetail = {
  id: 't1', title: '任务一', kind: 'requirement', requirement: null,
  status: 'in_progress', workspaceRoot: '/app/workspace/p', projectId: 'p1',
  projectRegistered: true, permissionMode: 'DEFAULT', maxRepairRounds: 3,
  currentStageKey: 'requirement', version: 2,
  createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z',
  stages: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const fetchMock = vi.fn();

describe('devTaskStore', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    useDevTaskStore.getState().closePanel();
    useDevTaskStore.setState({
      tasks: [], events: [], latestSeq: 0, approvals: [], artifacts: [],
      pendingInteractions: [], actionError: null,
    });
  });

  it('openPanel 拉取任务列表', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ tasks: [{ id: 't1' }], hasMore: false, nextCursor: null }));
    useDevTaskStore.getState().openPanel();
    expect(useDevTaskStore.getState().panelActive).toBe(true);
    await vi.waitFor(() => expect(useDevTaskStore.getState().tasks).toHaveLength(1));
  });

  it('openTask 聚合拉取详情/时间线/审批/产物/待授权', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/dev-tasks/t1') return jsonResponse(detail);
      if (url.includes('/events')) return jsonResponse({ events: [{ id: 1, seq: 1 }], latestSeq: 1 });
      if (url.includes('/approvals')) return jsonResponse([]);
      if (url.includes('/artifacts')) return jsonResponse([]);
      if (url.includes('/interactions/pending')) return jsonResponse([]);
      throw new Error(`unexpected url: ${url}`);
    });

    await useDevTaskStore.getState().openTask('t1');

    const s = useDevTaskStore.getState();
    expect(s.currentTaskId).toBe('t1');
    expect(s.detail?.id).toBe('t1');
    expect(s.events).toHaveLength(1);
    expect(s.latestSeq).toBe(1);
  });

  it('loadEventsAfter 增量合并且按 seq 单调', async () => {
    useDevTaskStore.setState({ currentTaskId: 't1', events: [{ id: 1, seq: 1 } as never], latestSeq: 1 });
    fetchMock.mockResolvedValueOnce(jsonResponse({ events: [{ id: 2, seq: 2 }], latestSeq: 2 }));

    await useDevTaskStore.getState().loadEventsAfter('t1', 1);

    const s = useDevTaskStore.getState();
    expect(s.events.map(e => e.seq)).toEqual([1, 2]);
    expect(s.latestSeq).toBe(2);
  });

  it('打开失败提示错误且不设置详情', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 'DEVTASK_NOT_FOUND', message: '任务不存在' } }, 404));
    await useDevTaskStore.getState().openTask('missing');
    const s = useDevTaskStore.getState();
    expect(s.detail).toBeNull();
    expect(s.actionError).toContain('任务不存在');
  });

  it('closePanel 清空全部任务态（模式互斥，不残留）', () => {
    useDevTaskStore.setState({ panelActive: true, currentTaskId: 't1', detail, events: [{ id: 1 } as never] });
    useDevTaskStore.getState().closePanel();
    const s = useDevTaskStore.getState();
    expect(s.panelActive).toBe(false);
    expect(s.currentTaskId).toBeNull();
    expect(s.events).toHaveLength(0);
  });
});
