import { z } from "zod";

import { agentSettingsUpdateSchema } from "../../modules/ai/agent-settings-types.js";
import type { AiMutationResult } from "../../modules/ai/ai-repository.js";
import {
  aiProviderConfigurationSchema,
  aiProviderEnabledSchema,
  aiProviderReorderSchema,
  aiProviderUpdateSchema,
  aiRouteConfigurationSchema,
  aiRouteEnabledSchema,
  aiRouteUpdateSchema,
  aiUsageHoursSchema,
} from "../../modules/ai/ai-types.js";
import { imageInputSettingsUpdateSchema } from "../../modules/ai/image-input-settings-types.js";
import { webSearchSettingsUpdateSchema } from "../../modules/ai/web-search-settings-types.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import { contextSettingsUpdateSchema } from "../../modules/workflow/context-settings-types.js";
import { expectedVersionQuerySchema, type AppRouteContext } from "./context.js";

const aiProviderParametersSchema = z.object({ providerId: z.string().uuid() });
const aiRouteParametersSchema = z.object({ routeId: z.string().uuid() });

function validTimeZone(value: string): boolean {
  try {
    void new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

const aiUsageQuerySchema = z.object({
  hours: z.preprocess(
    (value) => (value === undefined ? 24 : value),
    z.coerce.number().pipe(aiUsageHoursSchema),
  ),
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .default("UTC")
    .refine(validTimeZone, "Invalid IANA time zone."),
});

function aiMutationValue<T>(
  result: AiMutationResult<T>,
  notFoundCode: string,
  notFoundMessage: string,
): T {
  if (result.status === "ok") {
    return result.value;
  }
  if (result.status === "not-found") {
    throw new ApplicationError(notFoundCode, notFoundMessage, 404);
  }
  throw new ApplicationError("AI_CONFIGURATION_CONFLICT", result.reason, 409);
}

interface SingletonSettingsController<TInput, TView> {
  view(): Promise<TView>;
  update(
    input: TInput,
  ): Promise<{ status: "ok"; value: TView } | { status: "conflict" }>;
}

function singletonHandlers<TInput, TView>(
  getService: () => SingletonSettingsController<TInput, TView> | undefined,
  schema: z.ZodType<TInput>,
  unavailableCode: string,
  unavailableMessage: string,
  conflictCode: string,
  conflictMessage: string,
) {
  const requireService = () => {
    const service = getService();
    if (service === undefined) {
      throw new ApplicationError(unavailableCode, unavailableMessage, 503);
    }
    return service;
  };
  return {
    get: async () => ({ data: await requireService().view() }),
    put: async (request: { body: unknown }) => {
      const result = await requireService().update(schema.parse(request.body));
      if (result.status === "conflict") {
        throw new ApplicationError(conflictCode, conflictMessage, 409);
      }
      return { data: result.value };
    },
  };
}

export function registerAiRoutes(ctx: AppRouteContext): void {
  const aiOptions = ctx.options.ai;
  if (aiOptions === undefined) return;
  const ai = aiOptions.management;

  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/search/status",
    access: "admin",
    handler: async () => ({
      data: {
        enabled: ctx.config.enableWebSearch ?? false,
        backend: "searxng",
        ready:
          (ctx.config.enableWebSearch ?? false) &&
          aiOptions.searchTool !== undefined
            ? await aiOptions.searchTool.isReady()
            : false,
      },
    }),
  });

  const agentSettings = singletonHandlers(
    () => aiOptions.agentSettings,
    agentSettingsUpdateSchema,
    "AI_AGENT_SETTINGS_UNAVAILABLE",
    "Agent settings are unavailable.",
    "AI_AGENT_SETTINGS_CONFLICT",
    "Agent settings changed; refresh before retrying.",
  );
  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/agent/settings",
    access: "admin",
    handler: agentSettings.get,
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/agent/settings",
    access: "admin",
    audit: {
      action: "ai.agent.settings.update",
      targetType: "ai-agent-settings",
    },
    handler: agentSettings.put,
  });

  const searchSettings = singletonHandlers(
    () => aiOptions.searchSettings,
    webSearchSettingsUpdateSchema,
    "AI_WEB_SEARCH_SETTINGS_UNAVAILABLE",
    "Web search settings are unavailable.",
    "AI_WEB_SEARCH_SETTINGS_CONFLICT",
    "Web search settings changed; refresh before retrying.",
  );
  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/search/settings",
    access: "admin",
    handler: searchSettings.get,
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/search/settings",
    access: "admin",
    audit: {
      action: "ai.web-search.settings.update",
      targetType: "ai-web-search-settings",
    },
    handler: searchSettings.put,
  });

  const imageInputSettings = singletonHandlers(
    () => aiOptions.imageInputSettings,
    imageInputSettingsUpdateSchema,
    "AI_IMAGE_INPUT_SETTINGS_UNAVAILABLE",
    "Image input settings are unavailable.",
    "AI_IMAGE_INPUT_SETTINGS_CONFLICT",
    "Image input settings changed; refresh before retrying.",
  );
  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/image-input/settings",
    access: "admin",
    handler: imageInputSettings.get,
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/image-input/settings",
    access: "admin",
    audit: {
      action: "ai.image-input.settings.update",
      targetType: "ai-image-input-settings",
    },
    handler: imageInputSettings.put,
  });

  const contextSettings = singletonHandlers(
    () => aiOptions.contextSettings,
    contextSettingsUpdateSchema,
    "AI_CONTEXT_SETTINGS_UNAVAILABLE",
    "Context settings are unavailable.",
    "AI_CONTEXT_SETTINGS_CONFLICT",
    "Context settings changed; refresh before retrying.",
  );
  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/context/settings",
    access: "admin",
    handler: contextSettings.get,
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/context/settings",
    access: "admin",
    audit: {
      action: "ai.context.settings.update",
      targetType: "conversation-context-settings",
    },
    handler: contextSettings.put,
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/providers",
    access: "admin",
    handler: async () => ({ data: await ai.listProviders() }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/ai/providers",
    access: "admin",
    audit: { action: "ai.provider.create", targetType: "ai-provider" },
    schema: { body: aiProviderConfigurationSchema },
    handler: async (request, reply) => {
      const provider = aiMutationValue(
        await ai.createProvider(request.body),
        "AI_PROVIDER_NOT_FOUND",
        "The AI provider does not exist.",
      );
      return reply.status(201).send({ data: provider });
    },
  });

  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/providers/reorder",
    access: "admin",
    audit: { action: "ai.provider.reorder", targetType: "ai-provider" },
    schema: { body: aiProviderReorderSchema },
    handler: async (request) => ({
      data: aiMutationValue(
        await ai.reorderProviders(request.body.providers),
        "AI_PROVIDER_NOT_FOUND",
        "An AI provider in the order no longer exists.",
      ),
    }),
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/providers/:providerId",
    access: "admin",
    schema: { params: aiProviderParametersSchema },
    handler: async (request) => {
      const provider = await ai.getProvider(request.params.providerId);
      if (provider === null) {
        throw new ApplicationError(
          "AI_PROVIDER_NOT_FOUND",
          "The AI provider does not exist.",
          404,
        );
      }
      return { data: provider };
    },
  });

  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/providers/:providerId",
    access: "admin",
    audit: { action: "ai.provider.update", targetType: "ai-provider" },
    schema: {
      params: aiProviderParametersSchema,
      body: aiProviderUpdateSchema,
    },
    handler: async (request) => {
      const { expectedVersion, ...configuration } = request.body;
      return {
        data: aiMutationValue(
          await ai.updateProvider(
            request.params.providerId,
            expectedVersion,
            configuration,
          ),
          "AI_PROVIDER_NOT_FOUND",
          "The AI provider does not exist.",
        ),
      };
    },
  });

  ctx.kit.route({
    method: "patch",
    url: "/api/v1/ai/providers/:providerId/enabled",
    access: "admin",
    audit: { action: "ai.provider.enabled.update", targetType: "ai-provider" },
    schema: {
      params: aiProviderParametersSchema,
      body: aiProviderEnabledSchema,
    },
    handler: async (request) => ({
      data: aiMutationValue(
        await ai.setProviderEnabled(
          request.params.providerId,
          request.body.expectedVersion,
          request.body.enabled,
        ),
        "AI_PROVIDER_NOT_FOUND",
        "The AI provider does not exist.",
      ),
    }),
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/ai/providers/:providerId",
    access: "admin",
    audit: { action: "ai.provider.delete", targetType: "ai-provider" },
    schema: {
      params: aiProviderParametersSchema,
      querystring: expectedVersionQuerySchema,
    },
    handler: async (request) => ({
      data: aiMutationValue(
        await ai.deleteProvider(
          request.params.providerId,
          request.query.expectedVersion,
        ),
        "AI_PROVIDER_NOT_FOUND",
        "The AI provider does not exist.",
      ),
    }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/ai/providers/:providerId/test",
    access: "admin",
    audit: { action: "ai.provider.test", targetType: "ai-provider" },
    schema: { params: aiProviderParametersSchema },
    handler: async (request) => {
      const result = await ai.testProvider(request.params.providerId);
      if (result === null) {
        throw new ApplicationError(
          "AI_PROVIDER_NOT_FOUND",
          "The AI provider does not exist.",
          404,
        );
      }
      return { data: result };
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/ai/providers/:providerId/health/reset",
    access: "admin",
    audit: { action: "ai.provider.health.reset", targetType: "ai-provider" },
    schema: { params: aiProviderParametersSchema },
    handler: async (request) => {
      const provider = await ai.resetProviderHealth(request.params.providerId);
      if (provider === null) {
        throw new ApplicationError(
          "AI_PROVIDER_NOT_FOUND",
          "The AI provider does not exist.",
          404,
        );
      }
      return { data: provider };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/routes",
    access: "admin",
    handler: async () => ({ data: await ai.listRoutes() }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/ai/routes",
    access: "admin",
    audit: { action: "ai.route.create", targetType: "ai-route" },
    schema: { body: aiRouteConfigurationSchema },
    handler: async (request, reply) => {
      const route = aiMutationValue(
        await ai.createRoute(request.body),
        "AI_ROUTE_NOT_FOUND",
        "The AI provider route does not exist.",
      );
      return reply.status(201).send({ data: route });
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/routes/:routeId",
    access: "admin",
    schema: { params: aiRouteParametersSchema },
    handler: async (request) => {
      const route = await ai.getRoute(request.params.routeId);
      if (route === null) {
        throw new ApplicationError(
          "AI_ROUTE_NOT_FOUND",
          "The AI provider route does not exist.",
          404,
        );
      }
      return { data: route };
    },
  });

  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/routes/:routeId",
    access: "admin",
    audit: { action: "ai.route.update", targetType: "ai-route" },
    schema: { params: aiRouteParametersSchema, body: aiRouteUpdateSchema },
    handler: async (request) => {
      const { expectedVersion, ...configuration } = request.body;
      return {
        data: aiMutationValue(
          await ai.updateRoute(
            request.params.routeId,
            expectedVersion,
            configuration,
          ),
          "AI_ROUTE_NOT_FOUND",
          "The AI provider route does not exist.",
        ),
      };
    },
  });

  ctx.kit.route({
    method: "patch",
    url: "/api/v1/ai/routes/:routeId/enabled",
    access: "admin",
    audit: { action: "ai.route.enabled.update", targetType: "ai-route" },
    schema: { params: aiRouteParametersSchema, body: aiRouteEnabledSchema },
    handler: async (request) => ({
      data: aiMutationValue(
        await ai.setRouteEnabled(
          request.params.routeId,
          request.body.expectedVersion,
          request.body.enabled,
        ),
        "AI_ROUTE_NOT_FOUND",
        "The AI provider route does not exist.",
      ),
    }),
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/ai/routes/:routeId",
    access: "admin",
    audit: { action: "ai.route.delete", targetType: "ai-route" },
    schema: {
      params: aiRouteParametersSchema,
      querystring: expectedVersionQuerySchema,
    },
    handler: async (request) => ({
      data: aiMutationValue(
        await ai.deleteRoute(
          request.params.routeId,
          request.query.expectedVersion,
        ),
        "AI_ROUTE_NOT_FOUND",
        "The AI provider route does not exist.",
      ),
    }),
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/usage",
    access: "admin",
    handler: async (request) => {
      const query = aiUsageQuerySchema.parse(request.query);
      return {
        data: await aiOptions.repository.getUsage({
          hours: query.hours,
          timeZone: query.timeZone,
          now: new Date(),
        }),
      };
    },
  });
}
