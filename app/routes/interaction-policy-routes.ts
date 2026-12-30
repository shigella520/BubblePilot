import {
  interactionPolicyIdParamsSchema,
  interactionPolicyQuerySchema,
  interactionPolicyUpsertSchema,
} from "../../modules/capabilities/index.js";
import type { AppRouteContext } from "./context.js";

export function registerInteractionPolicyRoutes(ctx: AppRouteContext): void {
  const service = ctx.options.interactionPolicies;
  if (!service) return;

  ctx.kit.route({
    method: "get",
    url: "/api/v1/interaction-policies",
    access: "admin",
    schema: { querystring: interactionPolicyQuerySchema },
    handler: async (request) => ({
      data: await service.listPolicies({
        ...(request.query.workflowId
          ? { workflowId: request.query.workflowId }
          : {}),
        ...(request.query.capability
          ? { capability: request.query.capability }
          : {}),
        ...(request.query.chatId ? { chatId: request.query.chatId } : {}),
      }),
    }),
  });

  ctx.kit.route({
    method: "put",
    url: "/api/v1/interaction-policies",
    access: "sensitive",
    audit: {
      action: "interaction-policy.upsert",
      targetType: "interaction-policy",
    },
    schema: { body: interactionPolicyUpsertSchema },
    handler: async (request) => ({
      data: await service.upsertPolicy(request.body),
    }),
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/interaction-policies/:policyId",
    access: "sensitive",
    audit: {
      action: "interaction-policy.delete",
      targetType: "interaction-policy",
    },
    schema: { params: interactionPolicyIdParamsSchema },
    handler: async (request) => ({
      data: await service.deletePolicy(request.params.policyId),
    }),
  });
}
