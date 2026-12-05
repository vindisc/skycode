/**
 * 开发任务 WS 通道：在同一 STOMP 连接上订阅任务用户队列。
 * <p>
 * 不新建第二个 STOMP 客户端（单例互踢）；连接/重连恢复由 useStompSubscription 处理。
 * 订阅建立时发送 /app/devtask-subscribe 登记并触发滞留交互补投；断开时取消登记。
 * 阶段结果类事件按类型过滤触发产物刷新（REST 权威列表），普通时间线事件不拉产物。
 */
import { useEffect } from 'react';
import { useStompSubscription } from './useStompSubscription';
import { onStompConnect, sendToServer } from '../api/stompClient';
import { useDevTaskStore } from '../store/devTaskStore';
import type { DevTaskChannelEvent } from '../types/devtask';

/** 会改变阶段产物集合的任务事件类型（集中定义，演进时补测试）。 */
export const ARTIFACT_REFRESH_EVENT_TYPES: ReadonlySet<string> = new Set([
  'stage_run_finished',
  'stage_passed',
  'stage_blocked',
  'stage_reconciled',
  'approval_requested',
]);

/** 纯函数：该事件是否应触发产物列表刷新（供单测直接覆盖）。 */
export function shouldRefreshArtifacts(eventType: string | undefined): boolean {
  return !!eventType && ARTIFACT_REFRESH_EVENT_TYPES.has(eventType);
}

export function useDevTaskChannel(taskId: string | null | undefined): void {
  const topic = taskId ? `/user/queue/devtask/${taskId}` : null;

  useStompSubscription(topic, (message) => {
    let envelope: DevTaskChannelEvent | null = null;
    try { envelope = JSON.parse(message.body) as DevTaskChannelEvent; } catch { return; }
    if (!envelope || envelope.taskId !== taskId) return;
    const store = useDevTaskStore.getState();
    switch (envelope.type) {
      case 'devtask_event':
        if (shouldRefreshArtifacts(envelope.eventType)) {
          store.scheduleArtifactsRefresh(envelope.taskId);
        }
        // 低延迟通知：补取该 seq 之后的事件（数据库为权威，天然去重）
        void store.loadEventsAfter(envelope.taskId, store.latestSeq);
        void store.refreshDetail();
        void store.loadApprovals(envelope.taskId);
        break;
      case 'devtask_interaction':
        void store.loadPendingInteractions(envelope.taskId);
        break;
      case 'devtask_interaction_updated':
        // ACK 后刷新决定时限（拉取一次待授权即可）
        void store.loadPendingInteractions(envelope.taskId);
        break;
      default:
        break;
    }
  });

  // 订阅登记/取消 + 重连校准：连接重建后除重发订阅外，统一刷新一次任务数据
  useEffect(() => {
    if (!taskId) return;
    const resubscribe = () => {
      sendToServer('/app/devtask-subscribe', { taskId, subscribe: true });
      // 断线期间可能丢失阶段事件：以 REST 为权威整体校准一次
      const store = useDevTaskStore.getState();
      if (store.currentTaskId === taskId) {
        void store.refreshDetail();
        void store.loadEventsAfter(taskId, store.latestSeq);
        void store.loadApprovals(taskId);
        void store.loadPendingInteractions(taskId);
        void store.loadArtifacts(taskId);
      }
    };
    resubscribe();
    const offConnect = onStompConnect(resubscribe);
    return () => {
      offConnect();
      sendToServer('/app/devtask-subscribe', { taskId, subscribe: false });
    };
  }, [taskId]);
}

/** 任务维度 ACK：与聊天 ACK 同端点，payload 带 taskId 走任务回退分支。 */
export function ackDevTaskInteraction(taskId: string, interactionId: string,
                                      deliveryGeneration: number): boolean {
  return sendToServer('/app/interaction-received', {
    taskId,
    interactionId,
    deliveryGeneration,
  });
}
