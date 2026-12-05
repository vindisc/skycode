package com.aicodeassistant.devtask;

import com.aicodeassistant.config.database.SqliteConfig;
import com.aicodeassistant.devtask.DevTask.Kind;
import com.aicodeassistant.devtask.DevTask.PermissionSetting;
import com.aicodeassistant.interaction.DurableInteractionService;
import com.aicodeassistant.interaction.InteractionDecisionProtocol;
import com.aicodeassistant.interaction.InteractionRequest;
import com.aicodeassistant.devtask.DevTaskArtifactRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;

/**
 * 开发任务 REST API（/api/dev-tasks）。
 * <p>
 * 响应绝不包含隐藏 Session ID、Run ID 或内部授权主体；
 * 时间线以数据库为权威，STOMP 只作通知。错误经 GlobalExceptionHandler
 * 映射 DevTaskException 的稳定 code。
 */
@RestController
@RequestMapping("/api/dev-tasks")
public class DevTaskController {

    private static final Logger log = LoggerFactory.getLogger(DevTaskController.class);

    private final DevTaskService service;
    private final DevTaskArtifactRepository artifacts;
    private final DevTaskRunLinkRepository runLinks;
    private final DurableInteractionService interactions;
    private final InteractionDecisionProtocol decisionProtocol;
    private final ObjectMapper json;

    public DevTaskController(DevTaskService service, DevTaskArtifactRepository artifacts,
                             DevTaskRunLinkRepository runLinks,
                             DurableInteractionService interactions,
                             InteractionDecisionProtocol decisionProtocol, ObjectMapper json) {
        this.service = service;
        this.artifacts = artifacts;
        this.runLinks = runLinks;
        this.interactions = interactions;
        this.decisionProtocol = decisionProtocol;
        this.json = json;
    }

    // ───── 任务 CRUD ─────

    @PostMapping
    public ResponseEntity<DevTaskView> create(@RequestBody(required = false) CreateTaskRequest body) {
        CreateTaskRequest request = body == null ? CreateTaskRequest.empty() : body;
        Kind kind = "defect".equalsIgnoreCase(request.kind()) ? Kind.DEFECT : Kind.REQUIREMENT;
        PermissionSetting mode = "AUTO_APPROVE".equalsIgnoreCase(request.permissionMode())
                ? PermissionSetting.AUTO_APPROVE : PermissionSetting.DEFAULT;
        DevTask task = service.createTask(request.title(), kind, request.requirement(),
                request.workspaceRoot(), request.projectId(), mode, request.maxRepairRounds(), "local",
                Boolean.TRUE.equals(request.testOnly()));
        return ResponseEntity.status(HttpStatus.CREATED).body(view(task, service.stagesOf(task.id())));
    }

    @GetMapping
    public ResponseEntity<DevTaskListResponse> list(@RequestParam(required = false) String cursor,
                                                    @RequestParam(defaultValue = "20") int limit,
                                                    @RequestParam(required = false) String workspaceRoot) {
        int pageSize = Math.min(Math.max(limit, 1), 100);
        Instant before = null;
        String beforeId = null;
        if (cursor != null && !cursor.isBlank()) {
            try {
                String[] parts = new String(Base64.getUrlDecoder().decode(cursor),
                        StandardCharsets.UTF_8).split("\\|", 2);
                before = Instant.parse(parts[0]);
                beforeId = parts.length > 1 ? parts[1] : "";
            } catch (Exception invalid) {
                return ResponseEntity.badRequest().build();
            }
        }
        List<DevTask> tasks = workspaceRoot != null && !workspaceRoot.isBlank()
                ? service.findTasksByWorkspaceRoot(workspaceRoot)
                : service.findTasks(before, beforeId, pageSize + 1);        boolean hasMore = tasks.size() > pageSize;
        List<DevTaskSummaryView> views = tasks.stream().limit(pageSize)
                .map(t -> new DevTaskSummaryView(
                        t.id(), t.title(), t.kind().name().toLowerCase(), t.status().dbValue(),
                        t.workspaceRoot(), t.currentStageKey(), t.updatedAt().toString(), t.testOnly()))
                .toList();
        String nextCursor = null;
        if (hasMore) {
            DevTask last = tasks.get(pageSize - 1);
            nextCursor = Base64.getUrlEncoder().encodeToString(
                    (last.createdAt().toString() + "|" + last.id()).getBytes(StandardCharsets.UTF_8));
        }
        return ResponseEntity.ok(new DevTaskListResponse(views, hasMore, nextCursor));
    }

    @GetMapping("/{taskId}")
    public ResponseEntity<DevTaskView> detail(@PathVariable String taskId) {
        DevTask task = service.requireTask(taskId);
        return ResponseEntity.ok(view(task, service.stagesOf(taskId)));
    }

    @PatchMapping("/{taskId}")
    public ResponseEntity<DevTaskView> update(@PathVariable String taskId,
                                              @RequestBody UpdateTaskRequest body) {
        PermissionSetting mode = body.permissionMode() == null ? null
                : ("AUTO_APPROVE".equalsIgnoreCase(body.permissionMode())
                ? PermissionSetting.AUTO_APPROVE : PermissionSetting.DEFAULT);
        DevTask task = service.updateTask(taskId, body.version(), body.title(),
                body.requirement(), mode, body.maxRepairRounds(), "local");
        return ResponseEntity.ok(view(task, service.stagesOf(taskId)));
    }

    @PutMapping("/{taskId}/workspace")
    public ResponseEntity<DevTaskView> associateWorkspace(@PathVariable String taskId,
                                                          @RequestBody WorkspaceRequest body) {
        DevTask task = service.associateWorkspace(taskId, body.workspaceRoot(), body.projectId(),
                "local", body.version());
        return ResponseEntity.ok(view(task, service.stagesOf(taskId)));
    }

    @DeleteMapping("/{taskId}")
    public ResponseEntity<DevTaskView> archive(@PathVariable String taskId,
                                               @RequestParam(required = false) Long version) {
        DevTask task = service.archiveTask(taskId, version);
        return ResponseEntity.ok(view(task, service.stagesOf(taskId)));
    }

    // ───── 阶段执行 ─────

    @PostMapping("/{taskId}/start")
    public ResponseEntity<StageView> start(@PathVariable String taskId) {
        return ResponseEntity.ok(stageView(service.startStage(taskId, "local")));
    }

    @PostMapping("/{taskId}/stages/{stageId}/skip")
    public ResponseEntity<StageView> skip(@PathVariable String taskId, @PathVariable String stageId,
                                          @RequestBody SkipRequest body) {
        return ResponseEntity.ok(stageView(
                service.skipStage(taskId, stageId, body.reason(), "local", body.version())));
    }

    @PostMapping("/{taskId}/stages/{stageId}/retry")
    public ResponseEntity<StageView> retry(@PathVariable String taskId, @PathVariable String stageId) {
        return ResponseEntity.ok(stageView(service.retryStage(taskId, stageId, "local")));
    }

    /** 阶段级启动（判断「是」入口）：仅当该阶段为当前可开始阶段时启动，否则 409。 */
    @PostMapping("/{taskId}/stages/{stageId}/start")
    public ResponseEntity<StageView> startStage(@PathVariable String taskId, @PathVariable String stageId) {
        return ResponseEntity.ok(stageView(service.startStage(taskId, stageId, "local")));
    }

    // ───── 审批 / 发言 / 时间线 / 产物 ─────

    @PostMapping("/{taskId}/approvals/{approvalId}/decision")
    public ResponseEntity<ApprovalView> decide(@PathVariable String taskId,
                                               @PathVariable String approvalId,
                                               @RequestBody ApprovalDecisionRequest body) {
        boolean approve = "approve".equalsIgnoreCase(body.decision());
        if (!approve && !"reject".equalsIgnoreCase(body.decision())) {
            return ResponseEntity.badRequest().build();
        }
        DevTaskApproval approval = service.decideApproval(taskId, approvalId, approve,
                body.reason(), body.version(), "local");
        return ResponseEntity.ok(approvalView(approval));
    }

    @PostMapping("/{taskId}/messages")
    public ResponseEntity<EventView> message(@PathVariable String taskId,
                                             @RequestBody MessageRequest body) {
        return ResponseEntity.ok(eventView(service.addUserMessage(taskId, body.content(), "local")));
    }

    @GetMapping("/{taskId}/events")
    public ResponseEntity<EventsResponse> events(@PathVariable String taskId,
                                                 @RequestParam(defaultValue = "0") long afterSeq,
                                                 @RequestParam(defaultValue = "100") int limit) {
        // 先取事件后取游标：两读之间新插入的事件只会抬高 latestSeq（客户端用它推进游标不会漏取）
        List<EventView> events = service.eventsAfter(taskId, afterSeq, limit).stream()
                .map(this::eventView).toList();
        long latestSeq = service.latestEventSeq(taskId);
        return ResponseEntity.ok(new EventsResponse(events, latestSeq));
    }

    @GetMapping("/{taskId}/artifacts")
    public ResponseEntity<List<ArtifactView>> artifactList(@PathVariable String taskId,
                                                           @RequestParam(required = false) String type) {
        service.requireTask(taskId);
        return ResponseEntity.ok(artifacts.findByTask(taskId).stream()
                .filter(a -> type == null || type.isBlank() || a.artifactType().startsWith(type))
                .map(this::artifactView).toList());
    }

    @GetMapping("/{taskId}/approvals")
    public ResponseEntity<List<ApprovalView>> approvalList(@PathVariable String taskId) {
        return ResponseEntity.ok(service.approvalsOf(taskId).stream().map(this::approvalView).toList());
    }

    // ───── 运行时权限交互（任务维度） ─────

    /** 任务视图当前滞留的待授权请求（脱敏视图，无隐藏 sessionId/runId）。 */
    @GetMapping("/{taskId}/interactions/pending")
    public ResponseEntity<List<Map<String, Object>>> pendingInteractions(@PathVariable String taskId) {
        service.requireTask(taskId);
        List<Map<String, Object>> result = new ArrayList<>();
        for (String sessionId : runLinks.findSessionIdsByTask(taskId)) {
            for (InteractionRequest pending : interactions.pending(sessionId)) {
                if (pending.status() != InteractionRequest.Status.PENDING) continue;
                var view = interactions.view(pending);
                result.add(Map.of(
                        "interactionId", view.interactionId(),
                        "interactionType", view.interactionType(),
                        "status", view.status(),
                        "prompt", view.prompt(),
                        "options", view.options(),
                        "operationHash", view.operationHash() == null ? "" : view.operationHash(),
                        "protocolVersion", view.protocolVersion(),
                        "version", view.version(),
                        "deliveryGeneration", view.deliveryGeneration(),
                        "decisionDeadlineAt", view.decisionDeadlineAt() == null
                                ? 0 : view.decisionDeadlineAt().toEpochMilli()));
            }
        }
        return ResponseEntity.ok(result);
    }

    /**
     * 任务维度权限决定：鉴权 = 交互所属隐藏会话必须映射到该任务
     * （不依赖也不修改会话绑定）；协议校验与持久化复用会话路径同一实现。
     */
    @PostMapping("/{taskId}/interactions/{interactionId}/decisions")
    public ResponseEntity<?> decideInteraction(@PathVariable String taskId,
                                               @PathVariable String interactionId,
                                               @RequestBody InteractionDecisionRequest body) {
        InteractionRequest current;
        try {
            current = interactions.findById(interactionId);
        } catch (Exception missing) {
            return ResponseEntity.notFound().build();
        }
        DevTaskRunLink link = runLinks.findBySessionId(current.sessionId()).orElse(null);
        if (link == null || !link.taskId().equals(taskId)) {
            log.warn("DevTask interaction decision access denied: interactionId={}, task={}",
                    interactionId, taskId);
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        var resolved = decisionProtocol.resolve(current, new InteractionDecisionProtocol.DecisionInput(
                body.decision(), body.remember(), body.scope(), body.optionId(),
                body.operationHash(), body.response(), body.deliveryGeneration()));
        if (resolved.protocolFailure() != null) {
            return ResponseEntity.status(resolved.failureStatus())
                    .body(Map.of("code", resolved.protocolFailure()));
        }
        if (current.status() != InteractionRequest.Status.PENDING) {
            return interactionDecisionView(current, resolved.requested());
        }
        try {
            String reasonCode = resolved.requested() == InteractionRequest.Status.ANSWERED
                    ? (current.type() == InteractionRequest.Type.PERMISSION ? "USER_APPROVED" : "USER_ANSWERED")
                    : resolved.requested() == InteractionRequest.Status.DENIED
                    ? "USER_DENIED" : "USER_CANCELLED";
            InteractionRequest decided = interactions.decideRequest(interactionId,
                    body.expectedVersion(), resolved.requested(), resolved.responsePayload(), reasonCode);
            return interactionDecisionView(decided, resolved.requested());
        } catch (SqliteConfig.DatabaseWriteUnavailableException busy) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .body(Map.of("code", busy.code()));
        } catch (IllegalArgumentException | IllegalStateException invalid) {
            String code = invalid.getMessage() == null ? "INTERACTION_DECISION_INVALID" : invalid.getMessage();
            HttpStatus status = code.startsWith("PERMISSION_") ? HttpStatus.CONFLICT : HttpStatus.BAD_REQUEST;
            return ResponseEntity.status(status).body(Map.of("code", code));
        }
    }

    private ResponseEntity<Map<String, Object>> interactionDecisionView(InteractionRequest request,
                                                                        InteractionRequest.Status expected) {
        return ResponseEntity.status(request.status() == expected ? HttpStatus.OK : HttpStatus.CONFLICT)
                .body(Map.of("interactionId", request.interactionId(), "status", request.status(),
                        "version", request.version()));
    }

    // ───── 视图（脱敏：latestRunId/latestSessionId/sourceRunId 不出 API） ─────

    private DevTaskView view(DevTask task, List<DevTaskStage> stages) {
        return new DevTaskView(
                task.id(), task.title(), task.kind().name().toLowerCase(), task.requirement(),
                task.status().dbValue(), task.workspaceRoot(), task.projectId(),
                task.projectRegistered(), task.permissionMode().name(), task.maxRepairRounds(),
                task.currentStageKey(), task.version(), task.createdAt().toString(),
                task.updatedAt().toString(),
                stages.stream().map(this::stageView).toList(), task.testOnly());
    }

    private StageView stageView(DevTaskStage stage) {
        return new StageView(stage.id(), stage.stageKey().dbValue(), stage.status().dbValue(),
                stage.required(), stage.approvalPolicy().dbValue(), stage.attemptCount(),
                stage.maxAttempts(), stage.repairRound(), stage.skipReason(), stage.resultSummary());
    }

    private ApprovalView approvalView(DevTaskApproval approval) {
        JsonNode payload;
        try {
            payload = json.readTree(approval.payloadJson() == null ? "{}" : approval.payloadJson());
        } catch (Exception malformed) {
            payload = json.createObjectNode();
        }
        return new ApprovalView(approval.id(), approval.stageId(),
                approval.type().name().toLowerCase(), approval.status().dbValue(), payload,
                approval.decision(), approval.reason(), approval.version(),
                approval.createdAt().toString());
    }

    private EventView eventView(DevTaskEvent event) {
        JsonNode payload;
        try {
            payload = json.readTree(event.payloadJson() == null ? "{}" : event.payloadJson());
        } catch (Exception malformed) {
            payload = json.createObjectNode();
        }
        return new EventView(event.id(), event.seq(), event.type(), event.actorType(),
                event.actorId(), payload, event.createdAt().toString());
    }

    private ArtifactView artifactView(DevTaskArtifact artifact) {
        return new ArtifactView(artifact.id(), artifact.stageId(), artifact.artifactType(),
                artifact.title(), artifact.content(), artifact.contentType(), artifact.version(),
                artifact.createdAt().toString());
    }

    // ───── DTO ─────

    public record CreateTaskRequest(String title, String kind, String requirement,
                                    String workspaceRoot, String projectId,
                                    String permissionMode, Integer maxRepairRounds, Boolean testOnly) {
        static CreateTaskRequest empty() { return new CreateTaskRequest(null, null, null, null, null, null, null, null); }
    }

    public record UpdateTaskRequest(Long version, String title, String requirement,
                                    String permissionMode, Integer maxRepairRounds) {}

    public record WorkspaceRequest(Long version, String workspaceRoot, String projectId) {}

    public record SkipRequest(Long version, String reason) {}

    public record ApprovalDecisionRequest(Long version, String decision, String reason) {}

    public record MessageRequest(String content) {}

    public record InteractionDecisionRequest(long expectedVersion, String decision, Object response,
                                             boolean remember, String scope, String optionId,
                                             String operationHash, int deliveryGeneration) {}

    public record DevTaskSummaryView(String id, String title, String kind, String status,
                                     String workspaceRoot, String currentStageKey, String updatedAt, boolean testOnly) {}

    public record DevTaskListResponse(List<DevTaskSummaryView> tasks, boolean hasMore, String nextCursor) {}

    public record DevTaskView(String id, String title, String kind, String requirement,
                              String status, String workspaceRoot, String projectId,
                              boolean projectRegistered, String permissionMode, int maxRepairRounds,
                              String currentStageKey, long version, String createdAt, String updatedAt,
                              List<StageView> stages, boolean testOnly) {}

    public record StageView(String id, String stageKey, String status, boolean required,
                            String approvalPolicy, int attemptCount, int maxAttempts,
                            int repairRound, String skipReason, String resultSummary) {}

    public record ApprovalView(String id, String stageId, String approvalType, String status,
                               JsonNode payload, String decision, String reason, long version,
                               String createdAt) {}

    public record EventView(long id, long seq, String type, String actorType, String actorId,
                            JsonNode payload, String createdAt) {}

    public record EventsResponse(List<EventView> events, long latestSeq) {}

    public record ArtifactView(String id, String stageId, String artifactType, String title,
                               String content, String contentType, int version, String createdAt) {}
}
