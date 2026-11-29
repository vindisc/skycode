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

/** 仅供测试：复位模块级代次与去抖句柄。 */
export function resetArtifactsRefreshState(): void {
  artifactGeneration = 0;
  if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
}

export const useDevTaskStore = create<DevTaskState>()((set, get) => ({
  panelActive: false,
  openPanel: () => { set({ panelActive: true }); void get().listTasks(); },
  closePanel: () => {
    if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
    artifactGeneration += 1; // 让在途请求全部失效
    set({ panelActive: false, currentTaskId: null, detail: null, events: [], approvals: [], artifacts: [], artifactsRefreshing: false, artifactsError: null, pendingInteractions: [] });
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
  openTask: async (taskId) => {
    // 打开新任务即让旧任务在途产物响应失效
    artifactGeneration += 1;
    if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
    set({ currentTaskId: taskId, detailLoading: true, events: [], approvals: [], artifacts: [], artifactsRefreshing: false, artifactsError: null, pendingInteractions: [] });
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
      set({ detailLoading: false, actionError: e instanceof Error ? e.message : '打开任务失败' });
    }
  },
  closeTask: () => {
    artifactGeneration += 1;
    if (artifactDebounceTimer) { clearTimeout(artifactDebounceTimer); artifactDebounceTimer = null; }
    set({ currentTaskId: null, detail: null, events: [], approvals: [], artifacts: [], artifactsRefreshing: false, artifactsError: null, pendingInteractions: [] });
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
    try {
      const result = await devTaskApi.events(taskId, afterSeq);
      if (get().currentTaskId !== taskId) return;
      set(state => ({
        events: afterSeq === 0 ? result.events : [...state.events, ...result.events],
        latestSeq: Math.max(result.latestSeq, afterSeq),
      }));
    } catch { /* 断线补取失败下次再试 */ }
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
    if (artifactDebounceTimer) clearTimeout(artifactDebounceTimer);
    artifactDebounceTimer = setTimeout(() => {
      artifactDebounceTimer = null;
      if (get().currentTaskId === taskId) void get().loadArtifacts(taskId);
    }, ARTIFACT_REFRESH_DEBOUNCE_MS);
  },

  pendingInteractions: [],
  loadPendingInteractions: async (taskId) => {
    try {
      const pending = await devTaskApi.pendingInteractions(taskId);
      if (get().currentTaskId === taskId) set({ pendingInteractions: pending });
    } catch { /* best-effort */ }
  },
  removeInteraction: (interactionId) => set(state => ({
    pendingInteractions: state.pendingInteractions.filter(i => i.interactionId !== interactionId),
  })),

  actionError: null,
  setActionError: (message) => set({ actionError: message }),
}));
