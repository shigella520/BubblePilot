import { z } from "zod";

import {
  messageImageMediaSources,
  messageImageMediaViews,
} from "../../modules/ai/message-image-media.js";
import {
  AsrError,
  isAudioCandidate,
  loadMessageAudioForPlayback,
  type PolishedVoiceTranscriptView,
} from "../../modules/speech/index.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import {
  cursorPage,
  decodeChatMonitoringCursor,
  decodeCursor,
  encodeChatMonitoringCursor,
} from "../../modules/shared/pagination.js";
import {
  chatParametersSchema,
  expectedVersionQuerySchema,
  pageQuerySchema,
  type AppRouteContext,
} from "./context.js";

const inboundEventQuerySchema = pageQuerySchema.extend({
  source: z.enum(["webhook", "reconcile"]).optional(),
});

const messageParametersSchema = z.object({ messageId: z.string().uuid() });
const messageImageQuerySchema = z.object({
  attachmentRef: z.string().min(1).max(255),
});
const messageAudioQuerySchema = z.object({
  attachmentIndex: z.coerce.number().int().min(0).max(99),
});

function parseSingleByteRange(
  header: string,
  totalBytes: number,
): { start: number; end: number } | "invalid" | null {
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return null;
  const spec = trimmed.slice(6).trim();
  if (spec.includes(",") || spec.length === 0) return null;
  const match = /^(\d*)-(\d*)$/u.exec(spec);
  if (!match || (match[1] === "" && match[2] === "")) return "invalid";
  if (totalBytes === 0) return "invalid";
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    const start = Math.max(totalBytes - suffix, 0);
    return { start, end: totalBytes - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? totalBytes - 1 : Number(match[2]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= totalBytes ||
    end < start
  ) {
    return "invalid";
  }
  return { start, end: Math.min(end, totalBytes - 1) };
}

const chatMonitoringBodySchema = z.object({
  enabled: z.boolean(),
  expectedVersion: z.number().int().positive(),
});

const chatParticipantNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), {
    message: "Participant names must not contain control characters.",
  });

const chatParticipantIdentitySchema = z
  .object({
    senderId: z.string().trim().min(1).max(500),
    realName: chatParticipantNameSchema.nullable(),
    nickname: chatParticipantNameSchema.nullable(),
    memoryAdmin: z.boolean().optional().default(false),
  })
  .strict()
  .refine(
    (identity) =>
      identity.realName !== null ||
      identity.nickname !== null ||
      identity.memoryAdmin,
    {
      message:
        "A participant entry requires a real name, nickname, or memory admin permission.",
    },
  );

const chatParticipantIdentitiesBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    identities: z.array(chatParticipantIdentitySchema).max(100),
  })
  .strict()
  .superRefine((body, context) => {
    const senderIds = new Set<string>();
    for (const [index, identity] of body.identities.entries()) {
      if (senderIds.has(identity.senderId)) {
        context.addIssue({
          code: "custom",
          path: ["identities", index, "senderId"],
          message: "Participant sender IDs must be unique.",
        });
      }
      senderIds.add(identity.senderId);
    }
  });

const messageSearchQuerySchema = pageQuerySchema
  .extend({
    chatId: z.string().uuid().optional(),
    q: z.string().trim().min(1).max(200).optional(),
    senderId: z.string().trim().min(1).max(500).optional(),
    sentFrom: z.string().datetime({ offset: true }).optional(),
    sentTo: z.string().datetime({ offset: true }).optional(),
  })
  .refine(
    (value) =>
      value.sentFrom === undefined ||
      value.sentTo === undefined ||
      Date.parse(value.sentFrom) <= Date.parse(value.sentTo),
    { message: "sentFrom must not be later than sentTo." },
  );

export function registerArchiveRoutes(ctx: AppRouteContext): void {
  const { repository, options } = ctx;

  ctx.kit.route({
    method: "get",
    url: "/api/v1/inbound-events",
    access: "admin",
    schema: { querystring: inboundEventQuerySchema },
    handler: async (request) => {
      const events = await repository.listInboundEvents({
        limit: request.query.limit + 1,
        cursor: decodeCursor(request.query.cursor),
        ...(request.query.source === undefined
          ? {}
          : { source: request.query.source }),
      });
      return cursorPage(events, request.query.limit, (event) => ({
        timestamp: event.receivedAt,
        id: event.id,
      }));
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/chats",
    access: "admin",
    schema: { querystring: pageQuerySchema },
    handler: async (request) => {
      const chats = await repository.listChats({
        limit: request.query.limit + 1,
        cursor: decodeCursor(request.query.cursor),
      });
      return cursorPage(chats, request.query.limit, (chat) => ({
        timestamp: chat.updatedAt,
        id: chat.id,
      }));
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/chat-monitoring",
    access: "admin",
    schema: { querystring: pageQuerySchema },
    handler: async (request) => {
      const chats = await repository.listChatMonitoring({
        limit: request.query.limit + 1,
        cursor: decodeChatMonitoringCursor(request.query.cursor),
      });
      const data = chats.slice(0, request.query.limit);
      const last = data.at(-1);
      return {
        data,
        page: {
          nextCursor:
            chats.length > request.query.limit && last !== undefined
              ? encodeChatMonitoringCursor({
                  enabled: last.enabled,
                  timestamp: last.updatedAt,
                  id: last.id,
                })
              : null,
        },
      };
    },
  });

  ctx.kit.route({
    method: "patch",
    url: "/api/v1/chat-monitoring/:chatId",
    access: "sensitive",
    audit: { action: "chat.monitoring.update", targetType: "chat" },
    schema: { params: chatParametersSchema, body: chatMonitoringBodySchema },
    handler: async (request) => {
      const result = await repository.setChatMonitoring({
        chatId: request.params.chatId,
        enabled: request.body.enabled,
        expectedVersion: request.body.expectedVersion,
      });
      if (result.status === "not-found") {
        throw new ApplicationError(
          "CHAT_NOT_FOUND",
          "The chat does not exist or is unavailable.",
          404,
        );
      }
      if (result.status === "conflict") {
        throw new ApplicationError(
          "CHAT_MONITORING_CONFLICT",
          "The chat monitoring state changed; refresh before retrying.",
          409,
        );
      }
      return { data: result.value };
    },
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/chats/:chatId",
    access: "sensitive",
    audit: { action: "chat.delete", targetType: "chat" },
    schema: {
      params: chatParametersSchema,
      querystring: expectedVersionQuerySchema,
    },
    handler: async (request) => {
      const result = await repository.deleteChat({
        chatId: request.params.chatId,
        expectedVersion: request.query.expectedVersion,
      });
      if (result.status === "not-found") {
        throw new ApplicationError(
          "CHAT_NOT_FOUND",
          "The chat does not exist or is unavailable.",
          404,
        );
      }
      if (result.status === "still-enabled") {
        throw new ApplicationError(
          "CHAT_STILL_ENABLED",
          "Disable monitoring before deleting the chat.",
          409,
        );
      }
      if (result.status === "conflict") {
        throw new ApplicationError(
          "CHAT_DELETE_CONFLICT",
          "The chat changed; refresh before retrying.",
          409,
        );
      }
      return { data: { deleted: true } };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/chats/:chatId/participants",
    access: "admin",
    audit: { action: "chat.participants.view", targetType: "chat" },
    schema: { params: chatParametersSchema },
    handler: async (request) => {
      const participants = await repository.getChatParticipants(
        request.params.chatId,
      );
      if (participants === null) {
        throw new ApplicationError(
          "CHAT_NOT_FOUND",
          "The chat does not exist or is unavailable.",
          404,
        );
      }
      return { data: participants };
    },
  });

  ctx.kit.route({
    method: "put",
    url: "/api/v1/chats/:chatId/participants",
    access: "admin",
    audit: { action: "chat.participants.update", targetType: "chat" },
    schema: {
      params: chatParametersSchema,
      body: chatParticipantIdentitiesBodySchema,
    },
    handler: async (request) => {
      const result = await repository.saveChatParticipantIdentities({
        chatId: request.params.chatId,
        expectedVersion: request.body.expectedVersion,
        identities: request.body.identities,
      });
      if (result.status === "not-found") {
        throw new ApplicationError(
          "CHAT_NOT_FOUND",
          "The chat does not exist or is unavailable.",
          404,
        );
      }
      if (result.status === "conflict") {
        throw new ApplicationError(
          "CHAT_PARTICIPANT_IDENTITIES_CONFLICT",
          "The participant mapping changed; refresh before retrying.",
          409,
        );
      }
      if (result.status === "invalid-sender") {
        throw new ApplicationError(
          "CHAT_PARTICIPANT_NOT_DISCOVERED",
          "Every mapped sender ID must already appear in this chat history.",
          400,
        );
      }
      return { data: result.value };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/messages/search",
    access: "sensitive",
    audit: { action: "message.content.search", targetType: "message" },
    schema: { querystring: messageSearchQuerySchema },
    handler: async (request) => {
      const query = request.query;
      const fetchedMessages = await repository.searchMessages({
        chatId: query.chatId ?? null,
        keyword: query.q ?? null,
        senderId: query.senderId ?? null,
        sentFrom:
          query.sentFrom === undefined ? null : new Date(query.sentFrom),
        sentTo: query.sentTo === undefined ? null : new Date(query.sentTo),
        limit: query.limit + 1,
        cursor: decodeCursor(query.cursor),
      });
      const messagePage = cursorPage(
        fetchedMessages,
        query.limit,
        (message) => ({ timestamp: message.sentAt, id: message.id }),
      );
      const messages = messagePage.data;
      const [executionLinks, transcriptsByMessage] = await Promise.all([
        options.workflow === undefined
          ? Promise.resolve([])
          : options.workflow.repository.listExecutionsForMessages(
              messages.map((item) => item.providerMessageId),
            ),
        options.speech?.transcripts === undefined
          ? Promise.resolve(
              new Map<string, readonly PolishedVoiceTranscriptView[]>(),
            )
          : options.speech.transcripts.listForMessageIds(
              messages.map((item) => item.id),
            ),
      ]);
      const executionsByMessage = new Map<
        string,
        Array<{
          id: string;
          triggerId: string;
          triggerName: string;
          workflowId: string;
          workflowName: string;
          workflowVersion: number;
          correlationId: string;
          status: string;
          errorCode: string | null;
          createdAt: string;
        }>
      >();
      for (const link of executionLinks) {
        const execution = link.execution;
        const items = executionsByMessage.get(link.providerMessageId) ?? [];
        items.push({
          id: execution.id,
          triggerId: execution.triggerId,
          triggerName: execution.triggerName,
          workflowId: execution.workflowId,
          workflowName: execution.workflowName,
          workflowVersion: execution.workflowVersion,
          correlationId: execution.correlationId,
          status: execution.status,
          errorCode: execution.errorCode,
          createdAt: execution.createdAt,
        });
        executionsByMessage.set(link.providerMessageId, items);
      }
      return {
        data: messages.map((item) => ({
          ...item,
          executions: executionsByMessage.get(item.providerMessageId) ?? [],
          voiceTranscripts: transcriptsByMessage.get(item.id) ?? [],
        })),
        page: messagePage.page,
      };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/messages/:messageId",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "message" },
    schema: { params: messageParametersSchema },
    handler: async (request) => {
      const message = await repository.findMessage(request.params.messageId);
      if (!message)
        throw new ApplicationError(
          "MESSAGE_NOT_FOUND",
          "Message unavailable",
          404,
        );
      const transcriptsByMessage =
        options.speech?.transcripts === undefined
          ? new Map<string, readonly PolishedVoiceTranscriptView[]>()
          : await options.speech.transcripts.listForMessageIds([message.id]);
      return {
        data: {
          ...message,
          voiceTranscripts: transcriptsByMessage.get(message.id) ?? [],
        },
      };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/messages/:messageId/media",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "message" },
    schema: { params: messageParametersSchema },
    handler: async (request) => {
      const { messageId } = request.params;
      const archived = await repository.findMessage(messageId);
      if (archived === null) {
        throw new ApplicationError(
          "MESSAGE_NOT_FOUND",
          "The message does not exist or is unavailable.",
          404,
        );
      }
      const sources = messageImageMediaSources(archived);
      const summariesByMessage =
        await options.imageSummary?.repository.listForMessageIds([messageId]);
      const summaries = summariesByMessage?.get(messageId) ?? [];
      const mediaItems = messageImageMediaViews(sources, summaries);
      const routeTraces =
        (await options.ai?.repository.listRouteTraces({
          backgroundOperationIds: mediaItems.flatMap((item) =>
            item.operationId === null ? [] : [item.operationId],
          ),
        })) ?? [];
      return {
        data: {
          messageId,
          contentRedactedAt: archived.contentRedactedAt,
          items: mediaItems.map((item) => ({
            ...item,
            routeTraces: routeTraces.filter(
              (trace) => trace.backgroundOperationId === item.operationId,
            ),
            previewUrl: `/api/v1/messages/${encodeURIComponent(messageId)}/image?${new URLSearchParams({ attachmentRef: item.attachmentRef }).toString()}`,
          })),
        },
      };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/messages/:messageId/image",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "message" },
    schema: {
      params: messageParametersSchema,
      querystring: messageImageQuerySchema,
    },
    handler: async (request, reply) => {
      const archived = await repository.findMessage(request.params.messageId);
      if (archived === null || archived.contentRedactedAt !== null) {
        throw new ApplicationError(
          "MESSAGE_IMAGE_NOT_FOUND",
          "The message image does not exist or is unavailable.",
          404,
        );
      }
      const source = messageImageMediaSources(archived).find(
        (item) => item.source.attachmentRef === request.query.attachmentRef,
      );
      if (source === undefined || options.imageSummary === undefined) {
        throw new ApplicationError(
          "MESSAGE_IMAGE_NOT_FOUND",
          "The message image does not exist or is unavailable.",
          404,
        );
      }
      const loaded = await options.imageSummary.imageInput.loadForSummary(
        source.source,
      );
      if (loaded.status === "failed") {
        throw new ApplicationError(
          "MESSAGE_IMAGE_PREVIEW_UNAVAILABLE",
          "The message image preview is currently unavailable.",
          404,
        );
      }
      const data =
        /^data:(image\/(?:gif|jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/u.exec(
          loaded.part.dataUrl,
        );
      if (data?.[1] === undefined || data[2] === undefined) {
        throw new ApplicationError(
          "MESSAGE_IMAGE_PREVIEW_INVALID",
          "The message image preview could not be decoded.",
          500,
        );
      }
      return reply
        .type(data[1])
        .header("Cache-Control", "private, max-age=300")
        .send(Buffer.from(data[2], "base64"));
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/messages/:messageId/audio",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "message" },
    schema: {
      params: messageParametersSchema,
      querystring: messageAudioQuerySchema,
    },
    handler: async (request, reply) => {
      reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff");
      const archived = await repository.findMessage(request.params.messageId);
      if (
        archived === null ||
        archived.contentRedactedAt !== null ||
        (archived.revisionState ?? "active") !== "active"
      ) {
        throw new ApplicationError(
          "MESSAGE_AUDIO_NOT_FOUND",
          "语音消息不存在、已撤回或已按保留策略清理。",
          404,
        );
      }
      const attachment = archived.attachments[request.query.attachmentIndex];
      if (
        attachment === undefined ||
        !isAudioCandidate(attachment) ||
        options.speech?.audioDownloader === undefined
      ) {
        throw new ApplicationError(
          "MESSAGE_AUDIO_NOT_FOUND",
          "语音附件不存在或当前实例未启用附件下载。",
          404,
        );
      }
      const abort = new AbortController();
      const cancel = () => abort.abort();
      request.raw.once("close", cancel);
      let loaded;
      try {
        loaded = await loadMessageAudioForPlayback(
          options.speech.audioDownloader,
          attachment,
          abort.signal,
        );
      } catch (error) {
        if (error instanceof AsrError) {
          if (error.code === "ASR_SOURCE_UNAVAILABLE") {
            throw new ApplicationError(
              "MESSAGE_AUDIO_UNAVAILABLE",
              "语音附件在网关已不可用。",
              404,
            );
          }
          if (error.code === "ASR_AUDIO_TOO_LARGE") {
            throw new ApplicationError(
              "MESSAGE_AUDIO_TOO_LARGE",
              "语音文件超出在线播放大小上限。",
              413,
            );
          }
          if (error.code === "ASR_AUDIO_FORMAT_UNSUPPORTED") {
            throw new ApplicationError(
              "MESSAGE_AUDIO_UNSUPPORTED",
              "语音附件不是受支持的音频格式。",
              415,
            );
          }
        }
        throw new ApplicationError(
          "MESSAGE_AUDIO_DOWNLOAD_FAILED",
          "无法从 BlueBubbles 网关读取语音附件。",
          502,
        );
      } finally {
        request.raw.off("close", cancel);
      }
      await ctx.recheckSensitive(request, "message.content.view", "message");
      const total = loaded.bytes.byteLength;
      reply.header("Accept-Ranges", "bytes");
      const rangeHeader =
        typeof request.headers.range === "string"
          ? request.headers.range
          : undefined;
      if (rangeHeader !== undefined) {
        const range = parseSingleByteRange(rangeHeader, total);
        if (range === "invalid") {
          return reply
            .code(416)
            .header("Content-Range", `bytes */${total}`)
            .send();
        }
        if (range !== null) {
          const slice = loaded.bytes.subarray(range.start, range.end + 1);
          return reply
            .code(206)
            .type(loaded.mimeType)
            .header(
              "Content-Range",
              `bytes ${range.start}-${range.end}/${total}`,
            )
            .header("Content-Length", String(slice.byteLength))
            .send(slice);
        }
      }
      return reply
        .type(loaded.mimeType)
        .header("Content-Length", String(total))
        .send(loaded.bytes);
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/chats/:chatId/messages",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "chat" },
    schema: { params: chatParametersSchema, querystring: pageQuerySchema },
    handler: async (request) => {
      const messages = await repository.listMessages(request.params.chatId, {
        limit: request.query.limit + 1,
        cursor: decodeCursor(request.query.cursor),
      });
      const page = cursorPage(messages, request.query.limit, (message) => ({
        timestamp: message.sentAt,
        id: message.id,
      }));
      const transcriptsByMessage =
        options.speech?.transcripts === undefined
          ? new Map<string, readonly PolishedVoiceTranscriptView[]>()
          : await options.speech.transcripts.listForMessageIds(
              page.data.map((item) => item.id),
            );
      return {
        data: page.data.map((item) => ({
          ...item,
          voiceTranscripts: transcriptsByMessage.get(item.id) ?? [],
        })),
        page: page.page,
      };
    },
  });
}
