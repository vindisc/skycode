/**
 * 开发任务面板状态：模式开关 + 当前任务 + 时间线 + 审批 + 待授权 + 产物。
 * <p>
 * 与聊天会话 store 完全隔离（新旧模式数据不互通）；WS 走独立任务队列
 * （useStompSubscription，不经过 /user/queue/messages 的 dispatch 白名单）。
 * <p>
 * 产物刷新语义（防旧请求覆盖新请求、防闪回空态）：
 * - 每次加载携带单调递增代次，仅当代次与 taskId 都匹配时才落库；
 * - 刷新开始不清空已有产物，标记 refreshing；失败保留旧数据并记 error；
 * - 连续触发合并为一次 trailing 去抖拉取（阶段完成事件不会长期不刷新）。
 */
import { create } from 'zustand';
import { devTaskApi, type DevTaskListResult } from '../api/devTaskApi';
import type {
  DevTaskApprovalView,
  DevTaskArtifactView,
  DevTaskDetail,
  DevTaskEventView,
  DevTaskPendingInteraction,
  DevTaskSummary,
} from '../types/devtask';

/** 产物去抖窗口：阶段事件密集时合并拉取。 */
export const ARTIFACT_REFRESH_DEBOUNCE_MS = 300;

interface DevTaskState {
  /** 开发任务面板是否激活（关闭即回到旧聊天工作台，互不迁移）。 */
  panelActive: boolean;
  openPanel: () => void;
  closePanel: () => void;

  tasks: DevTaskSummary[];
  tasksLoading: boolean;
  tasksError: string | null;
  listTasks: () => Promise<void>;

  currentTaskId: string | null;
  detail: DevTaskDetail | null;
  detailLoading: boolean;
  /** openTask 失败原因（区别于 404 的「不存在」）；成功打开后清空。 */
  openError: string | null;
  /** openError 对应的 HTTP 状态码（404 → UI 显示「任务不存在」，其余显示可重试的失败）。 */
  openErrorStatus: number | null;
  openTask: (taskId: string) => Promise<void>;
  closeTask: () => void;
  refreshDetail: () => Promise<void>;

  events: DevTaskEventView[];
  latestSeq: number;
  loadEventsAfter: (taskId: string, afterSeq: number) => Promise<void>;

  approvals: DevTaskApprovalView[];
  loadApprovals: (taskId: string) => Promise<void>;

  artifacts: DevTaskArtifactView[];
  artifactsRefreshing: boolean;
  artifactsError: string | null;
  /** 立即刷新产物（带代次与归属校验）；UI 侧入口。 */
  loadArtifacts: (taskId: string) => Promise<void>;
  /** 去抖刷新：阶段事件密集时合并为一次拉取。 */
  scheduleArtifactsRefresh: (taskId: string) => void;

  pendingInteractions: DevTaskPendingInteraction[];
  loadPendingInteractions: (taskId: string) => Promise<void>;
  removeInteraction: (interactionId: string) => void;

  actionError: string | null;
  setActionError: (message: string | null) => void;
}

/** 模块级刷新代次与去抖句柄（store 重建也保持单调；测试经 resetArtifactsRefreshState 复位）。 */
let artifactGeneration = 0;
let artifactDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let interactionGeneration = 0;

/** 时间线补取单飞：同任务并发调用合并，完成后按需补一次（防同游标重复追加）。 */
let eventsInflight: { taskId: string; promise: Promise<void> } | null = null;
let eventsPendingRerun = false;

/** 事件分页页大小（与 devTaskApi.events 默认值一致，作翻页终止判据）。 */
export const EVENTS_PAGE_SIZE = 100;
/** 分页拉齐的页数上限（100 条/页 × 50 页 = 5000 条，防御性上限）。 */
const EVENTS_MAX_PAGES = 50;

/** 仅供测试：复位模块级代次、去抖句柄与时间线单飞状态。 */
export function resetArtifactsRefreshState(): void {
  artifactGeneration = 0;
  if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
  eventsInflight = null;
  eventsPendingRerun = false;
}

export const useDevTaskStore = create<DevTaskState>()((set, get) => ({
  panelActive: false,
  openPanel: () => { set({ panelActive: true }); void get().listTasks(); },
  closePanel: () => {
    if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
    artifactGeneration += 1; // 让在途请求全部失效
    interactionGeneration += 1;
    set({ panelActive: false, currentTaskId: null, detail: null, events: [], latestSeq: 0, openError: null, openErrorStatus: null, approvals: [], artifacts: [], artifactsRefreshing: false, artifactsError: null, pendingInteractions: [] });
  },

  tasks: [],
  tasksLoading: false,
  tasksError: null,
  listTasks: async () => {
    set({ tasksLoading: true, tasksError: null });
    try {
      const result: DevTaskListResult = await devTaskApi.list({ limit: 50 });
      set({ tasks: result.tasks, tasksLoading: false });
    } catch (e) {
      set({ tasksLoading: false, tasksError: e instanceof Error ? e.message : '加载失败' });
    }
  },

  currentTaskId: null,
  detail: null,
  detailLoading: false,
  openError: null,
  openErrorStatus: null,
  openTask: async (taskId) => {
    // 打开新任务即让旧任务在途产物响应失效
    artifactGeneration += 1;
    interactionGeneration += 1;
    if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
    set({ currentTaskId: taskId, detailLoading: true, openError: null, openErrorStatus: null, events: [], latestSeq: 0, approvals: [], artifacts: [], artifactsRefreshing: true, artifactsError: null, pendingInteractions: [] });
    try {
      const detail = await devTaskApi.detail(taskId);
      if (get().currentTaskId !== taskId) return;
      set({ detail, detailLoading: false });
      await Promise.all([
        get().loadEventsAfter(taskId, 0),
        get().loadApprovals(taskId),
        get().loadArtifacts(taskId),
        get().loadPendingInteractions(taskId),
      ]);
    } catch (e) {
      if (get().currentTaskId !== taskId) return;
      const message = e instanceof Error ? e.message : '打开任务失败';
      const status = typeof (e as { status?: unknown })?.status === 'number'
        ? (e as { status: number }).status : null;
      set({ detailLoading: false, artifactsRefreshing: false, openError: message, openErrorStatus: status, actionError: message });
    }
  },
  closeTask: () => {
    artifactGeneration += 1;
    interactionGeneration += 1;
    if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
    set({ currentTaskId: null, detail: null, events: [], latestSeq: 0, openError: null, openErrorStatus: null, approvals: [], artifacts: [], artifactsRefreshing: false, artifactsError: null, pendingInteractions: [] });
  },
  refreshDetail: async () => {
    const { currentTaskId } = get();
    if (!currentTaskId) return;
    try {
      const detail = await devTaskApi.detail(currentTaskId);
      if (get().currentTaskId === currentTaskId) set({ detail });
    } catch { /* 刷新失败保留现态 */ }
  },

  events: [],
  latestSeq: 0,
  loadEventsAfter: async (taskId, afterSeq) => {
    // 同任务已有在途补取：合并为一次，完成后按新游标补拉（两条推送同窗口到达时只追加一份）
    if (eventsInflight?.taskId === taskId) {
      eventsPendingRerun = true;
      await eventsInflight.promise;
      return;
    }
    eventsPendingRerun = false;
    const promise = (async () => {
      try {
        const collected = new Map<number, DevTaskEventView>();
        let cursor = afterSeq;
        let responseLatestSeq = afterSeq;
        for (let page = 0; page < EVENTS_MAX_PAGES; page += 1) {
          const result = await devTaskApi.events(taskId, cursor, EVENTS_PAGE_SIZE);
          if (get().currentTaskId !== taskId) return;
          result.events.forEach(e => collected.set(e.id, e));
          responseLatestSeq = Math.max(responseLatestSeq, result.latestSeq);
          if (result.events.length < EVENTS_PAGE_SIZE) break;
          const next = Math.max(...result.events.map(e => e.seq));
          if (next <= cursor) break; // 无进展即终止，防游标异常时死循环
          cursor = next;
        }
        if (get().currentTaskId !== taskId) return;
        set(state => {
          const merged = new Map<number, DevTaskEventView>();
          state.events.forEach(e => merged.set(e.id, e));
          collected.forEach((e, id) => merged.set(id, e));
          const events = [...merged.values()].sort((a, b) => a.seq - b.seq);
          const maxSeq = events.length > 0 ? events[events.length - 1].seq : afterSeq;
          return { events, latestSeq: Math.max(afterSeq, maxSeq, responseLatestSeq) };
        });
      } catch { /* 断线补取失败下次再试 */ }
    })().finally(() => {
      eventsInflight = null;
      if (eventsPendingRerun && get().currentTaskId === taskId) {
        eventsPendingRerun = false;
        void get().loadEventsAfter(taskId, get().latestSeq);
      }
    });
    eventsInflight = { taskId, promise };
    await promise;
  },

  approvals: [],
  loadApprovals: async (taskId) => {
    try {
      const approvals = await devTaskApi.approvals(taskId);
      if (get().currentTaskId === taskId) set({ approvals });
    } catch { /* best-effort */ }
  },

  artifacts: [],
  artifactsRefreshing: false,
  artifactsError: null,
  loadArtifacts: async (taskId) => {
    if (get().currentTaskId !== taskId) return;
    const generation = ++artifactGeneration;
    // 保留已有产物，只标记刷新中（防闪回 0 条）
    set({ artifactsRefreshing: true, artifactsError: null });
    try {
      const artifacts = await devTaskApi.artifacts(taskId);
      if (generation !== artifactGeneration || get().currentTaskId !== taskId) return;
      set({ artifacts, artifactsRefreshing: false });
    } catch (e) {
      if (generation !== artifactGeneration || get().currentTaskId !== taskId) return;
      // 失败保留旧数据，给出非阻断提示
      set({ artifactsRefreshing: false, artifactsError: e instanceof Error ? e.message : '产物刷新失败' });
    }
  },
  scheduleArtifactsRefresh: (taskId) => {
    if (get().currentTaskId !== taskId) return;
    if (artifactDebounceTimer) clearTimeout(artifactDebounceTimer);
    // 立即标记，阶段状态先抵达时展示同步中。作废已经在途的旧快照。
    artifactGeneration += 1;
    set({ artifactsRefreshing: true, artifactsError: null });
    artifactDebounceTimer = setTimeout(() => {
      artifactDebounceTimer = null;
      if (get().currentTaskId === taskId) void get().loadArtifacts(taskId);
    }, ARTIFACT_REFRESH_DEBOUNCE_MS);
  },

  pendingInteractions: [],
  loadPendingInteractions: async (taskId) => {
    if (get().currentTaskId !== taskId) return;
    const generation = ++interactionGeneration;
    try {
      const pending = await devTaskApi.pendingInteractions(taskId);
      if (generation === interactionGeneration && get().currentTaskId === taskId) set({ pendingInteractions: pending });
    } catch { /* best-effort */ }
  },
  removeInteraction: (interactionId) => {
    interactionGeneration += 1;
    set(state => ({ pendingInteractions: state.pendingInteractions.filter(i => i.interactionId !== interactionId) }));
  },

  actionError: null,
  setActionError: (message) => set({ actionError: message }),
}));
