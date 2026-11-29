package com.aicodeassistant.controller;

import com.aicodeassistant.interaction.DurableInteractionService;
import com.aicodeassistant.interaction.InteractionRequest;
import com.aicodeassistant.interaction.InteractionView;
import com.aicodeassistant.security.SessionAccessAuthorizer;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/** 交互恢复查询与数据库 CAS 决策入口。 */
@RestController
@RequestMapping("/api/interactions")
public class InteractionController {
    private static final Logger log = LoggerFactory.getLogger(InteractionController.class);
    private final DurableInteractionService interactions;
    private final SessionAccessAuthorizer access;
    private final ObjectMapper json;
    private final com.aicodeassistant.interaction.InteractionDecisionProtocol decisionProtocol;

    public InteractionController(DurableInteractionService interactions,
                                 SessionAccessAuthorizer access, ObjectMapper json,
                                 com.aicodeassistant.interaction.InteractionDecisionProtocol decisionProtocol) {
        this.interactions = interactions;
        this.access = access;
        this.json = json;
        this.decisionProtocol = decisionProtocol;
    }

    @GetMapping("/pending")
    public ResponseEntity<List<InteractionView>> pending(
            @RequestParam String sessionId,
            @RequestHeader("X-Session-Id") String headerSessionId) {
        if (!access.canAccessSession(sessionId, headerSessionId)) {
            log.warn("Pending interaction access denied: requestedSessionId={}, callerSessionId={}",
                    sessionId, headerSessionId);
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        return ResponseEntity.ok(interactions.pendingViews(sessionId));
    }

    @PostMapping("/{interactionId}/decisions")
    public ResponseEntity<?> decide(@PathVariable String interactionId,
                                    @RequestHeader("X-Session-Id") String sessionId,
                                    @RequestBody DecisionRequest body) {
        InteractionRequest current;
        try {
            current = interactions.findById(interactionId);
        } catch (org.springframework.dao.EmptyResultDataAccessException missing) {
            return ResponseEntity.notFound().build();
        }
        if (!access.canAccessSession(current.sessionId(), sessionId)) {
            log.warn("Interaction decision access denied: interactionId={}, ownerSessionId={}, callerSessionId={}",
                    interactionId, current.sessionId(), sessionId);
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        // 协议裁决抽取为 InteractionDecisionProtocol，与会话路径共用（开发任务网关同用）
        var resolved = decisionProtocol.resolve(current, new com.aicodeassistant.interaction.InteractionDecisionProtocol.DecisionInput(
                body.decision(), body.remember(), body.scope(),
                body.optionId(), body.operationHash(), body.response(),
                body.deliveryGeneration()));
        if (resolved.protocolFailure() != null) {
            return ResponseEntity.status(resolved.failureStatus())
                    .body(Map.of("code", resolved.protocolFailure()));
        }
        InteractionRequest.Status requested = resolved.requested();
        if (current.status() != InteractionRequest.Status.PENDING) {
            return current.status() == requested ? ResponseEntity.ok(current)
                    : ResponseEntity.status(HttpStatus.CONFLICT).body(current);
        }
        Object response = resolved.responsePayload();
        InteractionRequest decided;
        try {
            String reasonCode = requested == InteractionRequest.Status.ANSWERED
                    ? "USER_APPROVED" : requested == InteractionRequest.Status.DENIED
                    ? "USER_DENIED" : "USER_CANCELLED";
            decided = interactions.decideRequest(interactionId, body.expectedVersion(),
                    requested, response, reasonCode);
        } catch (com.aicodeassistant.config.database.SqliteConfig.DatabaseWriteUnavailableException busy) {
            log.warn("Interaction decision database unavailable: interactionId={}, code={}",
                    interactionId, busy.code());
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("code", busy.code()));
        } catch (IllegalArgumentException | IllegalStateException invalidDecision) {
            String code = invalidDecision.getMessage() == null
                    ? "INTERACTION_DECISION_INVALID" : invalidDecision.getMessage();
            HttpStatus status = code.startsWith("PERMISSION_")
                    ? HttpStatus.CONFLICT : HttpStatus.BAD_REQUEST;
            log.debug("Interaction decision rejected: interactionId={}, code={}, expectedVersion={}",
                    interactionId, code, body.expectedVersion());
            return ResponseEntity.status(status).body(Map.of("code", code));
        }
        if (decided.status() != requested) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(decided);
        }
        return ResponseEntity.ok(decided);
    }

    public record DecisionRequest(long expectedVersion, String decision, Object response,
                                  boolean remember, String scope, String optionId, String operationHash,
                                  int deliveryGeneration) {}
}
