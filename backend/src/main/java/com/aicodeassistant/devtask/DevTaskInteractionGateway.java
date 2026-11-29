package com.aicodeassistant.devtask;

import com.aicodeassistant.interaction.InteractionCreatedEvent;
import com.aicodeassistant.interaction.InteractionRequest;
import com.aicodeassistant.interaction.InteractionView;
import com.aicodeassistant.permission.PermissionInteractionService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 隐藏会话交互 → 任务订阅者的授权投递通道。
 * <p>
 * 现有 {@code deliverInteraction} 只投递给「绑定了该会话的连接」，隐藏会话永远无人绑定，
 * 请求只能滞留到 600 秒超时。本网关对 session_kind=devtask 的交互改走任务订阅：
 * 创建事件即时投递 + 周期重投（订阅恢复后补投），投递视图不含隐藏 sessionId/runId。
 * ACK 与决定仍由 DurableInteractionService 统一裁决，本网关不持有第二份状态。
 */
@Component
public class DevTaskInteractionGateway {

    private static final Logger log = LoggerFactory.getLogger(DevTaskInteractionGateway.class);

    private final PermissionInteractionService interactions;
    private final DevTaskRunLinkRepository runLinks;
    private final DevTaskSubscriptionRegistry subscriptions;

    public DevTaskInteractionGateway(PermissionInteractionService interactions,
                                     DevTaskRunLinkRepository runLinks,
                                     DevTaskSubscriptionRegistry subscriptions) {
        this.interactions = interactions;
        this.runLinks = runLinks;
        this.subscriptions = subscriptions;
    }

    /** 交互创建：隐藏会话的交互投给任务订阅者（普通会话不受影响——主控制器照旧）。 */
    @EventListener
    public void onInteractionCreated(InteractionCreatedEvent event) {
        deliverIfDevTask(event.request());
    }

    /** 周期重投：无订阅时滞留、断线重连恢复后补投。 */
    @Scheduled(fixedDelay = 2000, initialDelay = 4000)
    public void redeliverPending() {
        for (InteractionRequest candidate : interactions.redeliveryCandidates(Instant.now())) {
            deliverIfDevTask(candidate);
        }
    }

    private void deliverIfDevTask(InteractionRequest request) {
        try {
            if (request.sessionId() == null || request.status() != InteractionRequest.Status.PENDING) return;
            DevTaskRunLink link = runLinks.findBySessionId(request.sessionId()).orElse(null);
            if (link == null) return; // 普通会话/子代理：主控制器负责
            if (!subscriptions.hasSubscribers(link.taskId())) return;
            String transportId = subscriptions.firstTransport(link.taskId());
            if (!interactions.markInteractionDispatched(request.interactionId(), transportId)) return;
            pushInteractionView(link.taskId(), interactions.findInteraction(request.interactionId()));
        } catch (Exception e) {
            log.warn("DevTask interaction delivery failed: id={}: {}",
                    request.interactionId(), e.getMessage());
        }
    }

    /** 任务订阅恢复：补投该任务所有滞留的待处理交互。 */
    public void replayPendingForTask(String taskId) {
        for (String sessionId : runLinks.findSessionIdsByTask(taskId)) {
            for (InteractionRequest pending : interactions.getPendingInteractions(sessionId)) {
                String transportId = subscriptions.firstTransport(taskId);
                if (transportId == null) return;
                if (interactions.markInteractionDispatched(pending.interactionId(), transportId)) {
                    pushInteractionView(taskId, pending);
                }
            }
        }
    }

    /**
     * 任务维度 ACK（WS /app/interaction-received 的 taskId 回退分支调用）：
     * 校验 transport 订阅了该任务、且交互属于该任务的隐藏会话。
     */
    public boolean tryTaskAck(Map<String, Object> payload, String transportId) {
        Object taskIdValue = payload.get("taskId");
        if (!(taskIdValue instanceof String taskId) || taskId.isBlank()) return false;
        Object interactionIdValue = payload.get("interactionId");
        if (!(interactionIdValue instanceof String interactionId) || interactionId.isBlank()) return false;
        InteractionRequest request;
        try {
            request = interactions.findInteraction(interactionId);
        } catch (Exception missing) {
            return false;
        }
        DevTaskRunLink link = runLinks.findBySessionId(request.sessionId()).orElse(null);
        if (link == null || !link.taskId().equals(taskId)) return false;
        if (!subscriptions.isSubscribed(taskId, transportId)) {
            log.warn("DevTask ACK rejected (transport not subscribed): task={} transport={}", taskId, transportId);
            return true; // 属于任务路径但未订阅：吞掉，不落入会话路径
        }
        int deliveryGeneration = payload.get("deliveryGeneration") instanceof Number number
                ? number.intValue() : -1;
        if (interactions.acknowledgeInteraction(interactionId, deliveryGeneration, transportId)) {
            var acknowledged = interactions.findInteraction(interactionId);
            subscriptions.push(taskId, "devtask_interaction_updated", Map.of(
                    "interactionId", interactionId,
                    "decisionDeadlineAt", acknowledged.decisionDeadlineAt() == null
                            ? 0 : acknowledged.decisionDeadlineAt().toEpochMilli(),
                    "serverNow", System.currentTimeMillis(),
                    "version", acknowledged.version()));
        }
        return true;
    }

    /** 投递视图：脱敏（不泄漏隐藏 sessionId / runId / 授权内部主体）。 */
    private void pushInteractionView(String taskId, InteractionRequest request) {
        InteractionView view = interactions.view(request);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("interactionId", view.interactionId());
        body.put("interactionType", view.interactionType());
        body.put("status", view.status());
        body.put("prompt", view.prompt());
        body.put("allowedDecisions", view.allowedDecisions());
        body.put("scopeOptions", view.scopeOptions());
        body.put("options", view.options());
        body.put("operationHash", view.operationHash());
        body.put("protocolVersion", view.protocolVersion());
        body.put("deliveryGeneration", view.deliveryGeneration());
        body.put("createdAt", view.createdAt() == null ? 0 : view.createdAt().toEpochMilli());
        body.put("decisionDeadlineAt", view.decisionDeadlineAt() == null
                ? 0 : view.decisionDeadlineAt().toEpochMilli());
        subscriptions.push(taskId, "devtask_interaction", body);
    }
}
