import { z } from "zod";

import type { DataRetentionSettingsRepository } from "../../modules/maintenance/data-retention-settings.js";
import type { MemoryService } from "../../modules/memory/memory-service.js";
import { memorySearchSchema } from "../../modules/memory/memory-types.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import { networkSettingsUpdateSchema } from "../../modules/shared/network-settings.js";
import { cursorPage, decodeCursor } from "../../modules/shared/pagination.js";
import {
  chatParametersSchema,
  pageQuerySchema,
  type AppRouteContext,
} from "./context.js";

const memoryChatUpdateBodySchema = z.object({
  enabled: z.boolean(),
  expectedVersion: z.number().int().min(0),
});
const memoryJobCreateBodySchema = z
  .object({
    generationId: z.string().uuid(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    requestKey: z.string().uuid(),
  })
  .refine((v) => !v.from || !v.to || Date.parse(v.from) <= Date.parse(v.to));
const memoryJobParamsSchema = z.object({ jobId: z.string().uuid() });
const memoryJobActionBodySchema = z.object({
  action: z.enum(["pause", "resume", "cancel", "activate"]),
  expectedVersion: z.number().int().min(1),
});
const memorySourceParamsSchema = z.object({
  id: z.string().uuid(),
  ref: z.string().regex(/^M[1-9][0-9]*$/u),
});

export function registerMemoryAndSystemRoutes(ctx: AppRouteContext): void {
  ctx.kit.route({
    method: "get",
    url: "/api/v1/settings/network",
    access: "admin",
    handler: async () => {
      if (!ctx.options.networkSettings)
        throw new ApplicationError(
          "NETWORK_SETTINGS_UNAVAILABLE",
          "Network settings unavailable.",
          503,
        );
      return { data: await ctx.options.networkSettings.view() };
    },
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/settings/network",
    access: "sensitive",
    audit: {
      action: "network.settings.update",
      targetType: "network-settings",
    },
    schema: { body: networkSettingsUpdateSchema },
    handler: async (request) => {
      if (!ctx.options.networkSettings)
        throw new ApplicationError(
          "NETWORK_SETTINGS_UNAVAILABLE",
          "Network settings unavailable.",
          503,
        );
      const value = await ctx.options.networkSettings.update(request.body);
      if (!value)
        throw new ApplicationError(
          "NETWORK_SETTINGS_CONFLICT",
          "Network settings changed; refresh before retrying.",
          409,
        );
      return { data: value };
    },
  });

  const memory = (): MemoryService => {
    if (!ctx.options.memory)
      throw new ApplicationError(
        "MEMORY_UNAVAILABLE",
        "Memory service unavailable.",
        503,
      );
    return ctx.options.memory;
  };
  const repairChatMemory = async (chatId: string, serviceTested = false) => {
    const result = await memory().repair(chatId, serviceTested);
    if (result.action === "rebuild") {
      if (!ctx.options.botIdentity)
        throw new ApplicationError(
          "BOT_IDENTITY_UNAVAILABLE",
          "Bot identity service unavailable.",
          503,
        );
      await ctx.options.botIdentity.rebuild(chatId);
      memory().invalidateHealth();
    }
    return result;
  };
  const dataRetention = (): DataRetentionSettingsRepository => {
    if (!ctx.options.dataRetention)
      throw new ApplicationError(
        "DATA_RETENTION_UNAVAILABLE",
        "Data retention settings unavailable.",
        503,
      );
    return ctx.options.dataRetention;
  };

  ctx.kit.route({
    method: "get",
    url: "/api/v1/system/data-retention",
    access: "admin",
    handler: async () => ({ data: await dataRetention().view() }),
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/system/data-retention",
    access: "sensitive",
    audit: { action: "data-retention.update", targetType: "settings" },
    handler: async (request) => ({
      data: await dataRetention().update(request.body),
    }),
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/ai/memory/settings",
    access: "admin",
    handler: async () => ({ data: await memory().view() }),
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/ai/memory/settings",
    access: "sensitive",
    audit: { action: "memory.settings.update", targetType: "memory" },
    handler: async (request) => ({ data: await memory().update(request.body) }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/ai/memory/probe",
    access: "sensitive",
    audit: { action: "memory.probe", targetType: "memory" },
    handler: async (request) => ({ data: await memory().probe(request.body) }),
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/chats/:chatId/memory",
    access: "admin",
    schema: { params: chatParametersSchema },
    handler: async (request) => ({
      data: await memory().repository.chatView(request.params.chatId),
    }),
  });
  ctx.kit.route({
    method: "put",
    url: "/api/v1/chats/:chatId/memory",
    access: "sensitive",
    audit: { action: "memory.chat.update", targetType: "chat" },
    schema: { params: chatParametersSchema, body: memoryChatUpdateBodySchema },
    handler: async (request) => {
      const { chatId } = request.params;
      const backfillJobIds = await memory().repository.authorize(
        chatId,
        request.body.enabled,
        request.body.expectedVersion,
      );
      memory().invalidateHealth();
      return {
        data: {
          ...(await memory().repository.chatView(chatId)),
          backfillJobIds,
        },
      };
    },
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/memory/health",
    access: "admin",
    handler: async () => ({ data: await memory().health() }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/chats/:chatId/memory/repair",
    access: "sensitive",
    audit: { action: "memory.repair", targetType: "chat" },
    schema: { params: chatParametersSchema },
    handler: async (request) => ({
      data: await repairChatMemory(request.params.chatId),
    }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/memory/repair",
    access: "sensitive",
    audit: { action: "memory.repair.all", targetType: "memory" },
    handler: async () => {
      const health = await memory().health(true);
      const repairable = health.chats.filter((c) =>
        ["missing", "service-error", "rebuild-required"].includes(c.state),
      );
      const tested = repairable.some((c) => c.state === "service-error");
      if (tested) await memory().testActive();
      const repaired: { chatId: string; action: string; jobIds: string[] }[] =
        [];
      for (const chat of repairable)
        repaired.push({
          chatId: chat.chatId,
          ...(await repairChatMemory(chat.chatId, tested)),
        });
      return { data: { repaired } };
    },
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/ai/memory/purge",
    access: "sensitive",
    audit: { action: "memory.purge", targetType: "memory" },
    handler: async () => ({ data: await memory().purgeHistory() }),
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/chats/:chatId/memory/search",
    access: "sensitive",
    audit: { action: "memory.search", targetType: "chat" },
    schema: { params: chatParametersSchema, body: memorySearchSchema },
    handler: async (request) => {
      const { chatId } = request.params;
      const view = await memory().repository.chatView(chatId);
      const scope = await memory().repository.scope(
        chatId,
        view.upperIndex,
        null,
      );
      if (!scope)
        throw new ApplicationError(
          "MEMORY_DISABLED",
          "Enable memory for this chat.",
          409,
        );
      const session = await memory().session(scope);
      return { data: await session.search(request.body) };
    },
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/chats/:chatId/memory/jobs",
    access: "admin",
    schema: { params: chatParametersSchema, querystring: pageQuerySchema },
    handler: async (request) => {
      const rows = await memory().repository.jobs(request.params.chatId, {
        limit: request.query.limit + 1,
        cursor: decodeCursor(request.query.cursor),
      });
      return cursorPage(rows, request.query.limit, (row) => ({
        timestamp: row.created_at.toISOString(),
        id: row.id,
      }));
    },
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/chats/:chatId/memory/jobs",
    access: "sensitive",
    audit: { action: "memory.job.create", targetType: "chat" },
    schema: { params: chatParametersSchema, body: memoryJobCreateBodySchema },
    handler: async (request) => ({
      data: await memory().repository.createJob(
        request.params.chatId,
        request.body.generationId,
        request.body.from,
        request.body.to,
        request.body.requestKey,
      ),
    }),
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/memory/jobs",
    access: "admin",
    schema: { querystring: pageQuerySchema },
    handler: async (request) => {
      const rows = await memory().repository.jobs(undefined, {
        limit: request.query.limit + 1,
        cursor: decodeCursor(request.query.cursor),
      });
      return cursorPage(rows, request.query.limit, (row) => ({
        timestamp: row.created_at.toISOString(),
        id: row.id,
      }));
    },
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/memory/jobs/:jobId",
    access: "admin",
    schema: { params: memoryJobParamsSchema },
    handler: async (request) => {
      const job = (
        await memory().repository.jobs(undefined, {
          limit: 1,
          id: request.params.jobId,
        })
      )[0];
      if (!job)
        throw new ApplicationError(
          "MEMORY_JOB_NOT_FOUND",
          "Index job unavailable.",
          404,
        );
      return { data: job };
    },
  });
  ctx.kit.route({
    method: "post",
    url: "/api/v1/memory/jobs/:jobId/actions",
    access: "sensitive",
    audit: { action: "memory.job.action", targetType: "memory-job" },
    schema: { params: memoryJobParamsSchema, body: memoryJobActionBodySchema },
    handler: async (request) => {
      await memory().repository.action(
        request.params.jobId,
        request.body.action,
        request.body.expectedVersion,
      );
      return { data: { updated: true } };
    },
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/memory/retrievals/:id/sources/:ref",
    access: "sensitive",
    audit: { action: "memory.source.view", targetType: "memory-source" },
    schema: { params: memorySourceParamsSchema },
    handler: async (request) => {
      const { id, ref } = request.params;
      const repo = memory().repository;
      const rows = await repo.pool.query<{
        chat_id: string;
        upper_index: string;
        message_index: string;
        source_hash: string;
        start_offset: number;
        end_offset: number | null;
      }>(
        `SELECT r.chat_id,r.upper_index,m.message_index,s.source_hash,s.start_offset,s.end_offset FROM memory_retrievals r JOIN memory_retrieval_sources s ON s.retrieval_id=r.id JOIN messages m ON m.id=s.message_id WHERE r.id=$1 AND s.ref=$2 AND m.chat_id=r.chat_id AND m.message_index<r.upper_index AND m.content_redacted_at IS NULL ORDER BY m.message_index`,
        [id, ref],
      );
      const expected = await repo.pool.query<{ count: string }>(
        "SELECT count(*) FROM memory_retrieval_sources WHERE retrieval_id=$1 AND ref=$2",
        [id, ref],
      );
      if (
        !rows.rows.length ||
        rows.rows.length !== Number(expected.rows[0]?.count)
      )
        throw new ApplicationError(
          "MEMORY_SOURCE_UNAVAILABLE",
          "Source unavailable.",
          404,
        );
      const messages = [];
      for (const row of rows.rows) {
        if (!(await repo.scope(row.chat_id, Number(row.upper_index), null)))
          throw new ApplicationError(
            "MEMORY_SOURCE_UNAVAILABLE",
            "Source unavailable.",
            404,
          );
        const current = (
          await repo.messages(
            row.chat_id,
            Number(row.message_index),
            Number(row.message_index),
          )
        )[0];
        if (!current || current.hash !== row.source_hash)
          throw new ApplicationError(
            "MEMORY_SOURCE_UNAVAILABLE",
            "Source unavailable.",
            404,
          );
        messages.push({
          ...current,
          text: current.text.slice(
            row.start_offset,
            row.end_offset ?? undefined,
          ),
        });
      }
      return { data: { messages } };
    },
  });
}
