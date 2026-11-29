package com.aicodeassistant.interaction;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 交互决定协议（纯裁决，不含访问控制与持久化）。
 * <p>
 * 会话路径（InteractionController）与开发任务路径（DevTaskInteractionGateway）
 * 共用同一实现，保证 permission-v3 协议校验不双份漂移。
 * 访问控制仍由各自调用方负责：会话路径校验连接↔会话绑定，任务路径校验任务↔隐藏会话映射。
 */
@Service
public class InteractionDecisionProtocol {

    private static final Logger log = LoggerFactory.getLogger(InteractionDecisionProtocol.class);

    private final DurableInteractionService interactions;
    private final ObjectMapper json;

    public InteractionDecisionProtocol(DurableInteractionService interactions, ObjectMapper json) {
        this.interactions = interactions;
        this.json = json;
    }

    public record DecisionInput(String decision, boolean remember, String scope,
                                String optionId, String operationHash, Object response,
                                int deliveryGeneration) {
    }

    /**
     * 协议裁决结果。protocolFailure 非 null 时按对应 httpStatus 与 code 拒绝；
     * 否则 requested/normalizedDecision/responsePayload 即为可持久化的决定。
     */
    public record Resolved(InteractionRequest.Status requested, String normalizedDecision,
                           Object responsePayload, String protocolFailure, Integer failureStatus) {

        public static Resolved fail(String code, int status) {
            return new Resolved(null, null, null, code, status);
        }

        public static Resolved ok(InteractionRequest.Status requested, String normalizedDecision,
                                  Object responsePayload) {
            return new Resolved(requested, normalizedDecision, responsePayload, null, null);
        }
    }

    public Resolved resolve(InteractionRequest current, DecisionInput input) {
        String effectiveDecision = input.decision();
        String effectiveScope = input.scope();
        boolean effectiveRemember = input.remember();
        if (current.type() == InteractionRequest.Type.PERMISSION) {
            try {
                if (input.optionId() == null || input.operationHash() == null) {
                    return Resolved.fail("PERMISSION_PROTOCOL_MISMATCH", 409);
                }
                InteractionView authoritative = interactions.view(current);
                if (authoritative.protocolVersion() != 3
                        || !input.operationHash().equals(authoritative.operationHash())) {
                    return Resolved.fail("PERMISSION_PROTOCOL_MISMATCH", 409);
                }
                var selected = authoritative.options().stream()
                        .filter(option -> input.optionId().equals(option.get("optionId")))
                        .findFirst().orElse(null);
                if (selected == null) return Resolved.fail("PERMISSION_OPTION_NOT_ALLOWED", 400);
                effectiveDecision = selected.get("decision");
                effectiveScope = selected.getOrDefault("scope", "once");
                effectiveRemember = effectiveDecision.equals("allow") && !effectiveScope.equals("once");
            } catch (Exception invalid) {
                log.error("Stored permission interaction protocol is invalid: interactionId={}",
                        current.interactionId(), invalid);
                return Resolved.fail("INTERACTION_PROTOCOL_INVALID", 500);
            }
        }
        InteractionRequest.Status requested;
        if ("allow".equalsIgnoreCase(effectiveDecision) || "answer".equalsIgnoreCase(effectiveDecision)) {
            requested = InteractionRequest.Status.ANSWERED;
        } else if ("deny".equalsIgnoreCase(effectiveDecision)) {
            requested = InteractionRequest.Status.DENIED;
        } else if ("cancel".equalsIgnoreCase(effectiveDecision)) {
            requested = InteractionRequest.Status.CANCELLED;
        } else {
            return Resolved.fail("INTERACTION_DECISION_INVALID", 400);
        }
        String normalizedDecision = requested == InteractionRequest.Status.ANSWERED
                ? (current.type() == InteractionRequest.Type.PERMISSION ? "allow" : "answer")
                : requested == InteractionRequest.Status.DENIED ? "deny" : "cancel";
        try {
            if (current.type() != InteractionRequest.Type.PERMISSION) {
                boolean allowed = false;
                for (var option : json.readTree(current.allowedDecisionsJson())) {
                    if (normalizedDecision.equalsIgnoreCase(option.asText())) allowed = true;
                }
                if (!allowed) return Resolved.fail("INTERACTION_DECISION_NOT_ALLOWED", 400);
            }
            if (effectiveRemember && current.type() != InteractionRequest.Type.PERMISSION) {
                String requestedScope = effectiveScope == null ? "session" : effectiveScope.toLowerCase();
                boolean scopeAllowed = false;
                for (var option : json.readTree(current.scopeOptionsJson())) {
                    if (requestedScope.equalsIgnoreCase(option.asText())) scopeAllowed = true;
                }
                if (!scopeAllowed) return Resolved.fail("PERMISSION_SCOPE_NOT_ALLOWED", 400);
            }
        } catch (Exception invalidStoredProtocol) {
            log.error("Stored interaction options are invalid: interactionId={}, type={}",
                    current.interactionId(), current.type(), invalidStoredProtocol);
            return Resolved.fail("INTERACTION_PROTOCOL_INVALID", 500);
        }
        Object response;
        if (current.type() == InteractionRequest.Type.PERMISSION) {
            Map<String, Object> permissionResponse = new LinkedHashMap<>();
            permissionResponse.put("decision", normalizedDecision);
            permissionResponse.put("remember", effectiveRemember);
            permissionResponse.put("scope", effectiveRemember
                    ? (effectiveScope == null ? "session" : effectiveScope.toLowerCase())
                    : "once");
            permissionResponse.put("optionId", input.optionId());
            permissionResponse.put("operationHash", input.operationHash());
            permissionResponse.put("deliveryGeneration", input.deliveryGeneration());
            response = Map.copyOf(permissionResponse);
        } else {
            response = input.response() == null
                    ? Map.of("decision", normalizedDecision)
                    : input.response();
        }
        return Resolved.ok(requested, normalizedDecision, response);
    }
}
