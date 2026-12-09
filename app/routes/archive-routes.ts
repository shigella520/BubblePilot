import { z } from "zod";

import {
  messageImageMediaSources,
  messageImageMediaViews,
} from "../../modules/ai/message-image-media.js";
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
  })
  .strict()
  .refine(
    (identity) => identity.realName !== null || identity.nickname !== null,
    { message: "A participant identity requires a real name or nickname." },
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
      const executionLinks =
        options.workflow === undefined
          ? []
          : await options.workflow.repository.listExecutionsForMessages(
              messages.map((item) => item.providerMessageId),
            );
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
      return { data: message };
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
    url: "/api/v1/chats/:chatId/messages",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "chat" },
    schema: { params: chatParametersSchema, querystring: pageQuerySchema },
    handler: async (request) => {
      const messages = await repository.listMessages(request.params.chatId, {
        limit: request.query.limit + 1,
        cursor: decodeCursor(request.query.cursor),
      });
      return cursorPage(messages, request.query.limit, (message) => ({
        timestamp: message.sentAt,
        id: message.id,
      }));
    },
  });
}
