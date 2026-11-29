package com.aicodeassistant.devtask;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * STOMP 连接 ↔ 开发任务的订阅登记。
 * <p>
 * 与聊天会话绑定（一个连接一个会话）不同：同一连接可订阅多个任务，
 * 多个连接可订阅同一任务。推送走同一 STOMP 连接上的独立用户队列
 * {@code /user/queue/devtask/{taskId}}，不新建第二个客户端。
 * 断线由 {@code DevTaskEventPusher} 监听 SessionDisconnectEvent 清理；
 * 重连后前端重新发送订阅（与 coordinator 订阅恢复同模式）。
 */
@Component
public class DevTaskSubscriptionRegistry {

    private static final Logger log = LoggerFactory.getLogger(DevTaskSubscriptionRegistry.class);

    /** taskId → (transportId → principalName)。 */
    private final Map<String, Map<String, String>> taskSubscribers = new ConcurrentHashMap<>();
    /** transportId → 订阅的 taskId 集合（断线清理用）。 */
    private final Map<String, Set<String>> transportTasks = new ConcurrentHashMap<>();

    private final SimpMessagingTemplate messaging;

    public DevTaskSubscriptionRegistry(SimpMessagingTemplate messaging) {
        this.messaging = messaging;
    }

    public void subscribe(String taskId, String transportId, String principalName) {
        requireKnown(taskId);
        taskSubscribers.computeIfAbsent(taskId, k -> new ConcurrentHashMap<>()).put(transportId, principalName);
        transportTasks.computeIfAbsent(transportId, k -> ConcurrentHashMap.newKeySet()).add(taskId);
        log.debug("DevTask subscribed: task={} transport={}", taskId, transportId);
    }

    public void unsubscribe(String taskId, String transportId) {
        var subscribers = taskSubscribers.get(taskId);
        if (subscribers != null) {
            subscribers.remove(transportId);
            if (subscribers.isEmpty()) taskSubscribers.remove(taskId);
        }
        var tasks = transportTasks.get(transportId);
        if (tasks != null) {
            tasks.remove(taskId);
            if (tasks.isEmpty()) transportTasks.remove(transportId);
        }
    }

    public void disconnectTransport(String transportId) {
        var tasks = transportTasks.remove(transportId);
        if (tasks == null) return;
        for (String taskId : tasks) {
            var subscribers = taskSubscribers.get(taskId);
            if (subscribers != null) {
                subscribers.remove(transportId);
                if (subscribers.isEmpty()) taskSubscribers.remove(taskId);
            }
        }
        log.debug("DevTask subscriptions cleared on disconnect: transport={} tasks={}", transportId, tasks.size());
    }

    public boolean isSubscribed(String taskId, String transportId) {
        var subscribers = taskSubscribers.get(taskId);
        return subscribers != null && subscribers.containsKey(transportId);
    }

    public boolean hasSubscribers(String taskId) {
        var subscribers = taskSubscribers.get(taskId);
        return subscribers != null && !subscribers.isEmpty();
    }

    /** 任一订阅 transport（投递单播用）；无订阅返回 null。 */
    public String firstTransport(String taskId) {
        var subscribers = taskSubscribers.get(taskId);
        return subscribers == null || subscribers.isEmpty() ? null : subscribers.keySet().iterator().next();
    }

    /** 向任务的所有订阅连接推送（无订阅静默跳过——数据以 REST 补取为准）。 */
    public void push(String taskId, String type, Map<String, Object> fields) {
        var subscribers = taskSubscribers.get(taskId);
        if (subscribers == null || subscribers.isEmpty()) return;
        Map<String, Object> envelope = new ConcurrentHashMap<>(fields);
        envelope.put("type", type);
        envelope.put("taskId", taskId);
        envelope.put("ts", System.currentTimeMillis());
        subscribers.forEach((transportId, principal) -> {
            try {
                messaging.convertAndSendToUser(principal, "/queue/devtask/" + taskId, envelope);
            } catch (Exception e) {
                log.warn("DevTask push failed: task={} transport={}: {}", taskId, transportId, e.getMessage());
            }
        });
    }

    private void requireKnown(String taskId) {
        if (taskId == null || taskId.isBlank()) {
            throw new IllegalArgumentException("DEVTASK_ID_REQUIRED");
        }
    }
}
