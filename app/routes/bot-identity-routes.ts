import { z } from "zod";

import { botIdentityUpdateSchema } from "../../modules/identity/bot-identity-service.js";
import { workflowParametersSchema, type AppRouteContext } from "./context.js";

const botAttributionQuerySchema = z
  .object({ workflowId: z.string().uuid().optional() })
  .strict();
const botAttributionBackfillBodySchema = z
  .object({ workflowId: z.string().uuid().optional() })
  .strict();
const botAttributionJobParamsSchema = z.object({ jobId: z.string().uuid() });
const botIdentityChatParamsSchema = z.object({ chatId: z.string().uuid() });
const botIdentityRebuildBodySchema = z
  .object({
    target: z.literal("memory").default("memory"),
  })
  .strict();

export function registerBotIdentityRoutes(ctx: AppRouteContext): void {
  const identity = ctx.options.botIdentity;
  if (!identity) return;

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/:workflowId/bot-identity",
    access: "admin",
    schema: { params: workflowParametersSchema },
    handler: async (request) => ({
      data: await identity.view(
        workflowParametersSchema.parse(request.params).workflowId,
      ),
    }),
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/workflows/:workflowId/bot-identity",
    access: "admin",
    audit: { action: "workflow.bot-identity.update", targetType: "workflow" },
    schema: { params: workflowParametersSchema, body: botIdentityUpdateSchema },
    handler: async (request) => ({
      data: await identity.update(
        workflowParametersSchema.parse(request.params).workflowId,
        botIdentityUpdateSchema.parse(request.body),
      ),
    }),
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/bot-attributions",
    access: "admin",
    schema: { querystring: botAttributionQuerySchema },
    handler: async (request) => ({
      data: await identity.status(
        botAttributionQuerySchema.parse(request.query).workflowId,
      ),
    }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/bot-attributions/backfill",
    access: "admin",
    audit: {
      action: "bot-attribution.backfill",
      targetType: "bot-attribution",
    },
    handler: async (request) => ({
      data: await identity.startBackfill(
        botAttributionBackfillBodySchema.parse(request.body ?? {}).workflowId,
      ),
    }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/bot-attributions/:jobId/retry",
    access: "admin",
    audit: { action: "bot-attribution.retry", targetType: "bot-attribution" },
    schema: { params: botAttributionJobParamsSchema },
    handler: async (request) => ({
      data: await identity.retry(
        botAttributionJobParamsSchema.parse(request.params).jobId,
      ),
    }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/chats/:chatId/bot-identity/rebuild",
    access: "sensitive",
    audit: { action: "bot-identity.rebuild", targetType: "chat" },
    schema: { params: botIdentityChatParamsSchema },
    handler: async (request) => ({
      data: await identity.rebuild(
        botIdentityChatParamsSchema.parse(request.params).chatId,
        botIdentityRebuildBodySchema.parse(request.body ?? {}).target,
      ),
    }),
  });
}
