/**
 * 开发任务 REST 封装。
 * <p>
 * 全部走同源 fetch（凭 Cookie 鉴权，与 request.ts 约定一致）；
 * 错误体格式 { error: { code, message } }。
 */
import type {
  DevTaskApprovalView,
  DevTaskArtifactView,
  DevTaskDetail,
  DevTaskEventView,
  DevTaskKind,
  DevTaskPendingInteraction,
  DevTaskStatus,
  DevTaskSummary,
} from '../types/devtask';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const body = text ? safeParse(text) : null;
  if (!response.ok) {
    const code = (body as { error?: { code?: string; message?: string } })?.error?.code ?? `HTTP_${response.status}`;
    const message = (body as { error?: { message?: string } })?.error?.message ?? `请求失败（HTTP ${response.status}）`;
    throw Object.assign(new Error(message), { code, status: response.status });
  }
  return body as T;
}

function safeParse(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

export interface DevTaskListResult {
  tasks: DevTaskSummary[];
  hasMore: boolean;
  nextCursor: string | null;
}

export const devTaskApi = {
  list: (params?: { cursor?: string; limit?: number; workspaceRoot?: string }) => {
    const search = new URLSearchParams();
    if (params?.cursor) search.set('cursor', params.cursor);
    if (params?.limit) search.set('limit', String(params.limit));
    if (params?.workspaceRoot) search.set('workspaceRoot', params.workspaceRoot);
    const qs = search.toString();
    return call<DevTaskListResult>(`/api/dev-tasks${qs ? `?${qs}` : ''}`);
  },

  detail: (taskId: string) => call<DevTaskDetail>(`/api/dev-tasks/${taskId}`),

  create: (input: {
    title: string;
    kind: DevTaskKind;
    testOnly?: boolean;
    requirement?: string;
    workspaceRoot?: string;
    projectId?: string;
    permissionMode?: string;
    maxRepairRounds?: number;
  }) => call<DevTaskDetail>('/api/dev-tasks', {
    method: 'POST',
    body: JSON.stringify(input),
  }),

  update: (taskId: string, input: {
    version?: number;
    title?: string;
    requirement?: string;
    permissionMode?: string;
    maxRepairRounds?: number;
  }) => call<DevTaskDetail>(`/api/dev-tasks/${taskId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  }),

  associateWorkspace: (taskId: string, input: {
    workspaceRoot?: string;
    projectId?: string;
    version?: number;
  }) => call<DevTaskDetail>(`/api/dev-tasks/${taskId}/workspace`, {
    method: 'PUT',
    body: JSON.stringify(input),
  }),

  archive: (taskId: string, version?: number) =>
    call<DevTaskDetail>(`/api/dev-tasks/${taskId}${version ? `?version=${version}` : ''}`, {
      method: 'DELETE',
    }),

  start: (taskId: string) =>
    call<DevTaskDetail['stages'][number]>(`/api/dev-tasks/${taskId}/start`, { method: 'POST' }),

  skipStage: (taskId: string, stageId: string, reason: string, version?: number) =>
    call<DevTaskDetail['stages'][number]>(`/api/dev-tasks/${taskId}/stages/${stageId}/skip`, {
      method: 'POST',
      body: JSON.stringify({ reason, version }),
    }),

  startStage: (taskId: string, stageId: string) =>
    call<DevTaskDetail['stages'][number]>(`/api/dev-tasks/${taskId}/stages/${stageId}/start`, {
      method: 'POST',
    }),

  retryStage: (taskId: string, stageId: string) =>
    call<DevTaskDetail['stages'][number]>(`/api/dev-tasks/${taskId}/stages/${stageId}/retry`, {
      method: 'POST',
    }),

  approvals: (taskId: string) => call<DevTaskApprovalView[]>(`/api/dev-tasks/${taskId}/approvals`),

  decideApproval: (taskId: string, approvalId: string, decision: 'approve' | 'reject',
                   reason?: string, version?: number) =>
    call<DevTaskApprovalView>(`/api/dev-tasks/${taskId}/approvals/${approvalId}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, reason, version }),
    }),

  sendMessage: (taskId: string, content: string) =>
    call<DevTaskEventView>(`/api/dev-tasks/${taskId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  events: (taskId: string, afterSeq = 0, limit = 100) =>
    call<{ events: DevTaskEventView[]; latestSeq: number }>(
      `/api/dev-tasks/${taskId}/events?afterSeq=${afterSeq}&limit=${limit}`),

  artifacts: (taskId: string) => call<DevTaskArtifactView[]>(`/api/dev-tasks/${taskId}/artifacts`),

  pendingInteractions: (taskId: string) =>
    call<DevTaskPendingInteraction[]>(`/api/dev-tasks/${taskId}/interactions/pending`),

  decideInteraction: (taskId: string, interactionId: string, input: {
    expectedVersion: number;
    decision: 'allow' | 'deny' | 'answer';
    optionId?: string;
    operationHash?: string;
    response?: string | string[];
    deliveryGeneration: number;
    scope?: string;
    remember?: boolean;
  }) => call<unknown>(`/api/dev-tasks/${taskId}/interactions/${interactionId}/decisions`, {
    method: 'POST',
    body: JSON.stringify(input),
  }),
};

export function isDevTaskTerminal(status: DevTaskStatus): boolean {
  return status === 'completed' || status === 'cancelled';
}
