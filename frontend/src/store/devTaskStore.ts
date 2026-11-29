/**
 * 开发任务面板状态：模式开关 + 当前任务 + 时间线 + 审批 + 待授权。
 * <p>
 * 与聊天会话 store 完全隔离（新旧模式数据不互通）；WS 走独立任务队列
 * （useStompSubscription，不经过 /user/queue/messages 的 dispatch 白名单）。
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
  loadArtifacts: (taskId: string) => Promise<void>;

  pendingInteractions: DevTaskPendingInteraction[];
  loadPendingInteractions: (taskId: string) => Promise<void>;
  removeInteraction: (interactionId: string) => void;

  actionError: string | null;
  setActionError: (message: string | null) => void;
}

export const useDevTaskStore = create<DevTaskState>()((set, get) => ({
  panelActive: false,
  openPanel: () => { set({ panelActive: true }); void get().listTasks(); },
  closePanel: () => set({ panelActive: false, currentTaskId: null, detail: null, events: [], approvals: [], artifacts: [], pendingInteractions: [] }),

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
    set({ currentTaskId: taskId, detailLoading: true, events: [], approvals: [], artifacts: [], pendingInteractions: [] });
    try {
      const detail = await devTaskApi.detail(taskId);
      set({ detail, detailLoading: false });
      await Promise.all([
        get().loadEventsAfter(taskId, 0),
        get().loadApprovals(taskId),
        get().loadArtifacts(taskId),
        get().loadPendingInteractions(taskId),
      ]);
    } catch (e) {
      set({ detailLoading: false, actionError: e instanceof Error ? e.message : '打开任务失败' });
    }
  },
  closeTask: () => set({ currentTaskId: null, detail: null, events: [], approvals: [], artifacts: [], pendingInteractions: [] }),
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
  loadArtifacts: async (taskId) => {
    try {
      const artifacts = await devTaskApi.artifacts(taskId);
      if (get().currentTaskId === taskId) set({ artifacts });
    } catch { /* best-effort */ }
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
