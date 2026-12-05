/**
 * 开发任务（DevTask）域类型。
 * <p>
 * 命名全部带 DevTask 前缀，与既有 TaskState / AgentTask / WorkbenchTask（后台任务页签）
 * 严格区分；API 响应不含隐藏 Session/Run ID。
 */

export type DevTaskKind = 'requirement' | 'defect';

export type DevTaskStatus =
  | 'draft' | 'ready' | 'in_progress' | 'waiting_approval' | 'blocked' | 'completed' | 'cancelled';

export type DevTaskStageKey =
  | 'requirement' | 'design' | 'implementation' | 'test_plan' | 'test_execution' | 'acceptance';

export type DevTaskStageStatus =
  | 'pending' | 'running' | 'waiting_approval' | 'blocked' | 'passed' | 'failed' | 'skipped';

export type DevTaskPermissionMode = 'DEFAULT' | 'AUTO_APPROVE';

export interface DevTaskStageView {
  id: string;
  stageKey: DevTaskStageKey;
  status: DevTaskStageStatus;
  required: boolean;
  approvalPolicy: 'manual' | 'auto';
  attemptCount: number;
  maxAttempts: number;
  repairRound: number;
  skipReason: string | null;
  resultSummary: string | null;
}

export interface DevTaskSummary {
  id: string;
  title: string;
  kind: DevTaskKind;
  testOnly?: boolean;
  status: DevTaskStatus;
  workspaceRoot: string | null;
  currentStageKey: string | null;
  updatedAt: string;
}

export interface DevTaskDetail {
  id: string;
  title: string;
  kind: DevTaskKind;
  testOnly?: boolean;
  requirement: string | null;
  status: DevTaskStatus;
  workspaceRoot: string | null;
  projectId: string | null;
  projectRegistered: boolean;
  permissionMode: DevTaskPermissionMode;
  maxRepairRounds: number;
  currentStageKey: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  stages: DevTaskStageView[];
}

export interface DevTaskApprovalView {
  id: string;
  stageId: string | null;
  approvalType: 'stage_result' | 'test_exception' | 'repair_limit' | 'completion';
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  payload: Record<string, unknown>;
  decision: string | null;
  reason: string | null;
  version: number;
  createdAt: string;
}

export interface DevTaskEventView {
  id: number;
  seq: number;
  type: string;
  actorType: string;
  actorId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface DevTaskArtifactView {
  id: string;
  stageId: string | null;
  artifactType: string;
  title: string;
  content: string | null;
  contentType: string;
  version: number;
  createdAt: string;
}

/** 任务维度待授权（脱敏视图：无隐藏 sessionId/runId）。 */
export interface DevTaskPendingInteraction {
  interactionId: string;
  interactionType: string;
  status: string;
  prompt: {
    toolName?: string;
    reason?: string;
    riskLevel?: string;
    inputSummary?: string;
    reviewCommand?: string;
    question?: string;
    options?: Array<{ value: string; label: string; description?: string }>;
    multiSelect?: boolean;
    [key: string]: unknown;
  };
  options: Array<{ optionId: string; decision: string; scope: string }>;
  operationHash: string;
  protocolVersion: number;
  /** 乐观锁版本：提交决定时回传，后端 version CAS 校验（旧视图缺省按 0 处理）。 */
  version: number;
  deliveryGeneration: number;
  decisionDeadlineAt: number;
}

/** /user/queue/devtask/{taskId} 推送信封。 */
export interface DevTaskChannelEvent {
  type: 'devtask_event' | 'devtask_interaction' | 'devtask_interaction_updated';
  taskId: string;
  ts: number;
  seq?: number;
  eventId?: number;
  eventType?: string;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
}

export const DEV_TASK_STAGE_LABELS: Record<DevTaskStageKey, string> = {
  requirement: '需求分析',
  design: '技术方案',
  implementation: '编码实现',
  test_plan: '测试方案',
  test_execution: '测试执行',
  acceptance: '人工验收',
};

export const DEV_TASK_STATUS_LABELS: Record<DevTaskStatus, string> = {
  draft: '草稿',
  ready: '待开始',
  in_progress: '进行中',
  waiting_approval: '待审批',
  blocked: '受阻',
  completed: '已完成',
  cancelled: '已取消',
};

export const DEV_TASK_STAGE_STATUS_LABELS: Record<DevTaskStageStatus, string> = {
  pending: '待执行',
  running: '执行中',
  waiting_approval: '待审批',
  blocked: '受阻',
  passed: '已通过',
  failed: '未通过',
  skipped: '已跳过',
};
