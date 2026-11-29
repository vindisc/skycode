/**
 * 开发任务 WS 通道：在同一 STOMP 连接上订阅任务用户队列。
 * <p>
 * 不新建第二个 STOMP 客户端（单例互踢）；连接/重连恢复由 useStompSubscription 处理。
 * 订阅建立时发送 /app/devtask-subscribe 登记并触发滞留交互补投；断开时取消登记。
 */
import { useEffect } from 'react';
import { useStompSubscription } from './useStompSubscription';
import { sendToServer } from '../api/stompClient';
import { useDevTaskStore } from '../store/devTaskStore';
import type { DevTaskChannelEvent } from '../types/devtask';

export function useDevTaskChannel(taskId: string | null | undefined): void {
  const topic = taskId ? `/user/queue/devtask/${taskId}` : null;

  useStompSubscription(topic, (message) => {
    let envelope: DevTaskChannelEvent | null = null;
    try { envelope = JSON.parse(message.body) as DevTaskChannelEvent; } catch { return; }
    if (!envelope || envelope.taskId !== taskId) return;
    const store = useDevTaskStore.getState();
    switch (envelope.type) {
      case 'devtask_event':
        // 低延迟通知：直接补取该 seq 之后的事件（数据库为权威，天然去重）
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

  // 订阅登记/取消（连接未就绪时 sendToServer 返回 false——重连后组件重挂或事件驱动补拉）
  useEffect(() => {
    if (!taskId) return;
    const subscribe = () => {
      sendToServer('/app/devtask-subscribe', { taskId, subscribe: true });
    };
    subscribe();
    return () => {
      sendToServer('/app/devtask-subscribe', { taskId, subscribe: false });
    };
  }, [taskId]);
}

/** 任务维度 ACK：与聊天 ACK 同端点，payload 带 taskId 走任务回退分支。 */
export function ackDevTaskInteraction(taskId: string, interactionId: string,
                                      deliveryGeneration: number): void {
  sendToServer('/app/interaction-received', {
    taskId,
    interactionId,
    deliveryGeneration,
  });
}
