package com.aicodeassistant.devtask;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;

import java.util.Map;

/**
 * 任务时间线低延迟通知：监听任务域投影事件，推给当前订阅连接。
 * <p>
 * 数据库事件表是权威，seq 是游标；本推送只做通知，断线补取走 REST
 * {@code GET /api/dev-tasks/{taskId}/events?afterSeq=}。
 */
@Component
public class DevTaskEventPusher {

    private static final Logger log = LoggerFactory.getLogger(DevTaskEventPusher.class);

    private final DevTaskSubscriptionRegistry subscriptions;
    private final ObjectMapper objectMapper;

    public DevTaskEventPusher(DevTaskSubscriptionRegistry subscriptions, ObjectMapper objectMapper) {
        this.subscriptions = subscriptions;
        this.objectMapper = objectMapper;
    }

    /**
     * 事务提交后再推送：订阅者按 seq 补取时事务已落库（不会读到空）；
     * 事务回滚时不会有幽灵事件；broker IO 不再拉长写锁持有。
     */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void onTaskEvent(DevTaskService.DevTaskEventAppended event) {
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> payload = event.getPayloadJson() == null
                    ? Map.of() : objectMapper.readValue(event.getPayloadJson(), Map.class);
            subscriptions.push(event.getTaskId(), "devtask_event", Map.of(
                    "seq", event.getSeq(),
                    "eventId", event.getEventId(),
                    "eventType", event.getType(),
                    "payload", payload));
        } catch (Exception e) {
            log.warn("DevTask event push failed: task={} seq={}: {}",
                    event.getTaskId(), event.getSeq(), e.getMessage());
        }
    }

    /** 传输断开：清理该连接的全部任务订阅（重连后由前端恢复）。 */
    @EventListener
    public void onDisconnect(SessionDisconnectEvent event) {
        StompHeaderAccessor accessor = StompHeaderAccessor.wrap(event.getMessage());
        String transportId = accessor.getSessionId();
        if (transportId != null) subscriptions.disconnectTransport(transportId);
    }
}
