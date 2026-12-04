package com.aicodeassistant.devtask;

import com.aicodeassistant.config.database.DatabaseResolver;
import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.config.database.V031_CreateDevTaskSchema;
import com.aicodeassistant.interaction.InteractionCreatedEvent;
import com.aicodeassistant.interaction.InteractionRequest;
import com.aicodeassistant.interaction.InteractionTerminalEvent;
import com.aicodeassistant.interaction.InteractionView;
import com.aicodeassistant.permission.PermissionInteractionService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.messaging.simp.SimpMessagingTemplate;

import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * 隐藏会话交互 → 任务订阅投递（Spike 3 特征测试）：
 * 脱敏视图（不泄漏隐藏 sessionId/runId）、订阅校验、ACK 路径、普通会话不受影响。
 */
@Tag("smoke")
class DevTaskInteractionGatewayTest {

    @TempDir
    Path temp;
    private SqliteConfig sqlite;
    private DevTaskRunLinkRepository runLinks;
    private DevTaskSubscriptionRegistry registry;
    private PermissionInteractionService interactions;
    private DevTaskInteractionGateway gateway;
    private SimpMessagingTemplate messaging;

    @AfterEach
    void close() {
        if (sqlite != null) sqlite.destroy();
    }

    private JdbcTemplate jdbc;

    @BeforeEach
    void setUp() {
        DatabaseResolver resolver = new DatabaseResolver("", temp.toString());
        sqlite = new SqliteConfig(resolver);
        var dataSource = sqlite.getProjectDataSource(Path.of("ignored"));
        jdbc = new JdbcTemplate(dataSource);
        new V031_CreateDevTaskSchema(jdbc).execute();
        runLinks = new DevTaskRunLinkRepository(jdbc);
        messaging = mock(SimpMessagingTemplate.class);
        registry = new DevTaskSubscriptionRegistry(messaging);
        interactions = mock(PermissionInteractionService.class);
        gateway = new DevTaskInteractionGateway(interactions, runLinks, registry);
    }

    /** FK 要求 run link 的父行存在：建最小任务 + 阶段行。 */
    private void insertTaskAndStage(String taskId, String stageId) {
        String now = Instant.now().toString();
        jdbc.update("""
                INSERT INTO dev_tasks (id, title, kind, status, permission_mode, created_at, updated_at)
                VALUES (?, '标题', 'requirement', 'in_progress', 'DEFAULT', ?, ?)
                """, taskId, now, now);
        jdbc.update("""
                INSERT INTO dev_task_stages (id, task_id, stage_key, status, required, approval_policy,
                    attempt_count, max_attempts, repair_round, version, created_at, updated_at)
                VALUES (?, ?, 'implementation', 'running', 1, 'auto', 1, 1, 0, 1, ?, ?)
                """, stageId, taskId, now, now);
    }

    private InteractionRequest interaction(String id, String sessionId) {
        return interaction(id, sessionId, InteractionRequest.Type.PERMISSION, InteractionRequest.Status.PENDING, 0);
    }

    private InteractionRequest interaction(String id, String sessionId, InteractionRequest.Type type,
                                           InteractionRequest.Status status, int generation) {
        Instant now = Instant.now();
        return new InteractionRequest(id, "corr-" + id, sessionId, "run-x",
                type, status,
                "{}", "[\"allow\",\"deny\"]", "[\"once\",\"session\"]", null,
                now, now.plusSeconds(600), null, null, null, null,
                null, null, "descendant", null, generation, generation, null, now, 0);
    }

    private InteractionView view(InteractionRequest request) {
        boolean permission = request.type() == InteractionRequest.Type.PERMISSION;
        return new InteractionView(permission ? 3 : 2, request.interactionId(), request.correlationKey(),
                request.sessionId(), request.runId(), InteractionRequest.db(request.type()),
                InteractionRequest.db(request.status()),
                permission ? Map.of("toolName", "Bash", "reason", "run command", "reviewCommand", "long command")
                        : Map.of("question", "要运行哪组检查？"),
                permission ? List.of("allow", "deny") : List.of("answer", "cancel"),
                permission ? List.of("once", "session") : List.of(),
                null, request.source(), null, null, null, request.deliveryGeneration(), request.dispatchAttempts(),
                request.createdAt(), null, request.decisionDeadlineAt(),
                request.deliveryWindowEndsAt(), null, null, 0, System.currentTimeMillis(),
                permission ? "hash-1" : null,
                permission ? List.of(Map.of("optionId", "opt-1", "decision", "allow", "scope", "session"))
                        : List.of());
    }

    @Test
    void deliversHiddenSessionInteractionToTaskSubscribersWithSanitizedView() {
        insertTaskAndStage("task-1", "stage-1");
        runLinks.insert("task-1", "stage-1", 1, "devtask-s1", "run-x");
        registry.subscribe("task-1", "transport-A", "user-A");
        InteractionRequest request = interaction("i1", "devtask-s1");
        when(interactions.findInteraction("i1")).thenReturn(request);
        when(interactions.view(request)).thenReturn(view(request));
        when(interactions.markInteractionDispatched("i1", "transport-A")).thenReturn(true);

        gateway.onInteractionCreated(new InteractionCreatedEvent(request));

        ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
        verify(messaging).convertAndSendToUser(eq("user-A"), eq("/queue/devtask/task-1"), captor.capture());
        Map<String, Object> body = captor.getValue();
        assertThat(body.get("type")).isEqualTo("devtask_interaction");
        assertThat(body.get("taskId")).isEqualTo("task-1");
        // 脱敏：隐藏 sessionId / runId 不得出现在推送体里
        assertThat(body.toString()).doesNotContain("devtask-s1").doesNotContain("run-x");
        assertThat(((Map<?, ?>) body.get("prompt")).get("toolName")).isEqualTo("Bash");
        assertThat(body.toString()).doesNotContain("reviewCommand", "long command");
    }

    @Test
    void deliversAndAcknowledgesElicitationWithoutPermissionHash() {
        insertTaskAndStage("task-1", "stage-1");
        runLinks.insert("task-1", "stage-1", 1, "devtask-s1", "run-x");
        registry.subscribe("task-1", "transport-A", "user-A");
        InteractionRequest request = interaction("question-1", "devtask-s1", InteractionRequest.Type.ELICITATION,
                InteractionRequest.Status.PENDING, 1);
        when(interactions.findInteraction("question-1")).thenReturn(request);
        when(interactions.view(request)).thenReturn(view(request));
        when(interactions.markInteractionDispatched("question-1", "transport-A")).thenReturn(true);
        when(interactions.acknowledgeInteraction("question-1", 1, "transport-A")).thenReturn(true);

        gateway.onInteractionCreated(new InteractionCreatedEvent(request));

        ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
        verify(messaging).convertAndSendToUser(eq("user-A"), eq("/queue/devtask/task-1"), captor.capture());
        assertThat(captor.getValue()).containsEntry("interactionType", "elicitation")
                .containsEntry("deliveryGeneration", 1).containsEntry("allowedDecisions", List.of("answer", "cancel"))
                .doesNotContainKey("operationHash");
        assertThat(gateway.tryTaskAck(Map.of("taskId", "task-1", "interactionId", "question-1",
                "deliveryGeneration", 1), "transport-A")).isTrue();
        verify(interactions).acknowledgeInteraction("question-1", 1, "transport-A");
    }

    @Test
    void normalSessionInteractionIsNotRoutedByGateway() {
        registry.subscribe("task-1", "transport-A", "user-A");
        InteractionRequest request = interaction("i2", "normal-chat-session");

        gateway.onInteractionCreated(new InteractionCreatedEvent(request));

        verify(messaging, never()).convertAndSendToUser(anyString(), anyString(), any(Object.class));
        verify(interactions, never()).markInteractionDispatched(anyString(), anyString());
    }

    @Test
    void taskAckRequiresSubscriptionAndTaskOwnership() {
        insertTaskAndStage("task-1", "stage-1");
        runLinks.insert("task-1", "stage-1", 1, "devtask-s1", "run-x");
        InteractionRequest request = interaction("i1", "devtask-s1");
        when(interactions.findInteraction("i1")).thenReturn(request);

        // 未订阅：吞掉（true），不落入会话路径，也不 ACK
        assertThat(gateway.tryTaskAck(Map.of("taskId", "task-1", "interactionId", "i1"), "transport-X"))
                .isTrue();
        verify(interactions, never()).acknowledgeInteraction(anyString(), org.mockito.ArgumentMatchers.anyInt(),
                anyString());

        // 订阅后：ACK 按投递代际提交
        registry.subscribe("task-1", "transport-A", "user-A");
        request = interaction("i1", "devtask-s1");
        when(interactions.findInteraction("i1")).thenReturn(request);
        when(interactions.acknowledgeInteraction("i1", 3, "transport-A")).thenReturn(true);
        when(interactions.view(any())).thenReturn(view(request));
        assertThat(gateway.tryTaskAck(Map.of(
                "taskId", "task-1", "interactionId", "i1", "deliveryGeneration", 3), "transport-A"))
                .isTrue();
        verify(interactions).acknowledgeInteraction("i1", 3, "transport-A");

        // 交互属于其他任务的隐藏会话：拒绝且不落入会话路径
        InteractionRequest foreign = interaction("i9", "devtask-other");
        when(interactions.findInteraction("i9")).thenReturn(foreign);
        assertThat(gateway.tryTaskAck(Map.of("taskId", "task-1", "interactionId", "i9"), "transport-A"))
                .isFalse();
    }

    @Test
    void disconnectClearsSubscriptions() {
        registry.subscribe("task-1", "transport-A", "user-A");
        registry.subscribe("task-2", "transport-A", "user-A");
        registry.disconnectTransport("transport-A");
        assertThat(registry.hasSubscribers("task-1")).isFalse();
        assertThat(registry.hasSubscribers("task-2")).isFalse();
        assertThat(registry.isSubscribed("task-1", "transport-A")).isFalse();
    }

    @Test
    void replayPendingSendsFreshDeliveryGenerationAfterReconnect() {
        insertTaskAndStage("task-1", "stage-1");
        runLinks.insert("task-1", "stage-1", 1, "devtask-s1", "run-x");
        registry.subscribe("task-1", "transport-A", "user-A");
        InteractionRequest pending = interaction("i3", "devtask-s1");
        InteractionRequest recovered = interaction("i3", "devtask-s1", InteractionRequest.Type.PERMISSION,
                InteractionRequest.Status.PENDING, 1);
        when(interactions.getPendingInteractions("devtask-s1")).thenReturn(List.of(pending));
        when(interactions.prepareRecoveryDelivery("i3", "transport-A")).thenReturn(recovered);
        when(interactions.view(recovered)).thenReturn(view(recovered));

        gateway.replayPendingForTask("task-1");

        ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
        verify(messaging).convertAndSendToUser(eq("user-A"), eq("/queue/devtask/task-1"), captor.capture());
        assertThat(captor.getValue()).containsEntry("deliveryGeneration", 1);
    }

    @Test
    void scheduledRedeliveryUsesBoundedClaimAndFreshGeneration() {
        insertTaskAndStage("task-1", "stage-1");
        runLinks.insert("task-1", "stage-1", 1, "devtask-s1", "run-x");
        registry.subscribe("task-1", "transport-A", "user-A");
        InteractionRequest pending = interaction("i3", "devtask-s1", InteractionRequest.Type.ELICITATION,
                InteractionRequest.Status.PENDING, 2);
        InteractionRequest redelivered = interaction("i3", "devtask-s1", InteractionRequest.Type.ELICITATION,
                InteractionRequest.Status.PENDING, 3);
        when(interactions.redeliveryCandidates(any())).thenReturn(List.of(pending));
        when(interactions.claimRedelivery("i3", 2, "transport-A")).thenReturn(true, false);
        when(interactions.findInteraction("i3")).thenReturn(redelivered);
        when(interactions.view(redelivered)).thenReturn(view(redelivered));

        gateway.redeliverPending();
        gateway.redeliverPending();

        ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
        verify(messaging).convertAndSendToUser(eq("user-A"), eq("/queue/devtask/task-1"), captor.capture());
        assertThat(captor.getValue()).containsEntry("deliveryGeneration", 3);
        verify(interactions, never()).markInteractionDispatched(anyString(), anyString());
    }

    @Test
    void terminalInteractionOnlyNotifiesTaskSubscribersToRefresh() {
        insertTaskAndStage("task-1", "stage-1");
        runLinks.insert("task-1", "stage-1", 1, "devtask-s1", "run-x");
        registry.subscribe("task-1", "transport-A", "user-A");
        InteractionRequest answered = interaction("question-1", "devtask-s1", InteractionRequest.Type.ELICITATION,
                InteractionRequest.Status.ANSWERED, 1);

        gateway.onInteractionTerminal(new InteractionTerminalEvent(answered));

        ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
        verify(messaging).convertAndSendToUser(eq("user-A"), eq("/queue/devtask/task-1"), captor.capture());
        assertThat(captor.getValue()).containsEntry("type", "devtask_interaction_updated")
                .containsEntry("interactionId", "question-1")
                .doesNotContainKeys("sessionId", "runId", "prompt", "response");
    }
}
