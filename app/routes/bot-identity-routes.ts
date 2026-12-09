import { z } from "zod";

import { botIdentityUpdateSchema } from "../../modules/identity/bot-identity-service.js";
import { workflowParametersSchema, type AppRouteContext } from "./context.js";

export function registerBotIdentityRoutes(ctx: AppRouteContext): void {
  const identity = ctx.options.botIdentity;
  if (!identity) return;

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/:workflowId/bot-identity",
    access: "admin",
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
    handler: async (request) => ({
      data: await identity.status(
        z
          .object({ workflowId: z.string().uuid().optional() })
          .strict()
          .parse(request.query).workflowId,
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
        z
          .object({ workflowId: z.string().uuid().optional() })
          .strict()
          .parse(request.body ?? {}).workflowId,
      ),
    }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/bot-attributions/:jobId/retry",
    access: "admin",
    audit: { action: "bot-attribution.retry", targetType: "bot-attribution" },
    handler: async (request) => ({
      data: await identity.retry(
        z.object({ jobId: z.string().uuid() }).parse(request.params).jobId,
      ),
    }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/chats/:chatId/bot-identity/rebuild",
    access: "sensitive",
    audit: { action: "bot-identity.rebuild", targetType: "chat" },
    handler: async (request) => ({
      data: await identity.rebuild(
        z.object({ chatId: z.string().uuid() }).parse(request.params).chatId,
        z
          .object({
            target: z.literal("memory").default("memory"),
          })
          .strict()
          .parse(request.body ?? {}).target,
      ),
    }),
  });
}
