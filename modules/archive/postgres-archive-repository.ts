import { randomUUID } from "node:crypto";

import { sql, type Kysely, type Transaction } from "kysely";
import type { Pool } from "pg";

import type { MessageAuthor } from "../identity/index.js";
import {
  linkPreviewItemSchema,
  linkPreviewStatusSchema,
  type IgnoredInboundEvent,
  type LinkPreviewBundle,
  type LinkPreviewDiagnostic,
  type MessageAttachment,
  type MessageEnvelope,
  type ReplyWakeDecision,
  type ReplyWakeStatus,
} from "../ingestion/index.js";
import { createKysely, type Database } from "../shared/kysely.js";
import { createPostgresPool } from "../shared/postgres-pool.js";

import type {
  ArchiveRepository,
  ArchivedMessage,
  AutomationOutcome,
  ChatDeletionMutation,
  ChatMonitoringMutation,
  ChatMonitoringPageOptions,
  ChatParticipantIdentity,
  ChatParticipantIdentityMutation,
  ChatParticipantIdentitySet,
  ChatParticipantView,
  ChatSummary,
  ContextMessage,
  ContextWindowOptions,
  InboundEventSummary,
  IngestionResult,
  MessageRetentionBatchInput,
  MessageSearchOptions,
  MessageSearchResult,
  PageOptions,
} from "./archive-repository.js";
import { chatDisplayNameSql } from "./chat-display-name-sql.js";
import { trigramUsable } from "./keyword-match.js";
import {
  messageRevisionNotice,
  type ReplyPreview,
  type RevisionState,
} from "./message-revision.js";

type DbOrTrx = Kysely<Database> | Transaction<Database>;

const chatDisplayNameExpr = sql<
  string | null
>`${sql.raw(chatDisplayNameSql("c"))}`;

function selectChatSummary(db: DbOrTrx) {
  return db
    .selectFrom("chats as c")
    .select([
      "c.id",
      "c.provider_chat_id",
      "c.type",
      chatDisplayNameExpr.as("display_name"),
      "c.enabled",
      "c.version",
      sql<boolean>`EXISTS (SELECT 1 FROM memory_chats mc WHERE mc.chat_id = c.id AND mc.enabled)`.as(
        "memory_authorized",
      ),
      "c.updated_at",
      sql<string>`(c.next_message_index - 1)::text`.as("message_count"),
    ]);
}

function selectMessageBase(db: DbOrTrx) {
  return db
    .selectFrom("messages as m")
    .innerJoin("chats as c", "c.id", "m.chat_id")
    .select([
      "m.id",
      "m.provider_message_id",
      "m.sender_id",
      "m.sent_at",
      "m.body",
      "m.revision_state",
      "m.edited_at",
      "m.retracted_body",
      sql<ReplyPreview | null>`message_reply_preview(m.id, 0, m.message_index)`.as(
        "reply_to",
      ),
      "m.content_type",
      "m.is_from_me",
      sql<
        boolean | null
      >`(SELECT ie.source = 'reconcile' FROM inbound_events ie WHERE ie.id = m.source_event_id)`.as(
        "reconciled",
      ),
      sql<MessageAuthor | null>`bot_message_author(m.id)`.as("author"),
      "m.attachments",
      "m.link_preview_status",
      "m.link_previews",
      "m.link_preview_error_code",
      "m.link_preview_diagnostics",
      "m.link_preview_fetched_at",
      "m.content_redacted_at",
      "m.created_at",
    ]);
}

function chatSummary(row: {
  id: string;
  provider_chat_id: string;
  type: string;
  display_name: string | null;
  enabled: boolean;
  memory_authorized: boolean;
  message_count: string;
  version: number;
  updated_at: Date;
}): ChatSummary {
  return {
    id: row.id,
    providerChatId: row.provider_chat_id,
    type: row.type as ChatSummary["type"],
    displayName: row.display_name,
    enabled: row.enabled,
    memoryAuthorized: row.memory_authorized,
    messageCount: Number(row.message_count),
    version: row.version,
    updatedAt: row.updated_at.toISOString(),
  };
}

function linkPreviewBundle(row: {
  link_preview_status: string;
  link_previews: unknown;
  link_preview_error_code: string | null;
}): LinkPreviewBundle {
  const status = linkPreviewStatusSchema.safeParse(row.link_preview_status);
  const items = Array.isArray(row.link_previews)
    ? row.link_previews.flatMap((item) => {
        const parsed = linkPreviewItemSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return {
    status: status.success ? status.data : "failed",
    errorCode: row.link_preview_error_code,
    items,
  };
}

function messageAttachments(value: unknown): readonly MessageAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    if (typeof record.providerAttachmentId !== "string") return [];
    return [
      {
        providerAttachmentId: record.providerAttachmentId,
        mimeType: typeof record.mimeType === "string" ? record.mimeType : null,
        fileName: typeof record.fileName === "string" ? record.fileName : null,
        sizeBytes:
          typeof record.sizeBytes === "number" ? record.sizeBytes : null,
      },
    ];
  });
}

function archivedMessage(row: {
  retracted_body: string | null;
  revision_state: string;
  edited_at: Date | null;
  reply_to: ReplyPreview | null;
  id: string;
  provider_message_id: string;
  sender_id: string | null;
  sent_at: Date;
  body: string | null;
  content_type: string;
  is_from_me: boolean;
  reconciled: boolean | null;
  author: MessageAuthor | null;
  attachments: unknown;
  link_preview_status: string;
  link_previews: unknown;
  link_preview_error_code: string | null;
  link_preview_diagnostics: unknown;
  link_preview_fetched_at: Date | null;
  content_redacted_at: Date | null;
  created_at: Date;
}): ArchivedMessage {
  const revisionState = row.revision_state as RevisionState;
  return {
    retractedBody:
      !row.content_redacted_at &&
      ["retracted", "partial"].includes(revisionState)
        ? (row.retracted_body ?? null)
        : null,
    revisionState,
    editedAt: row.edited_at?.toISOString() ?? null,
    ...(row.reply_to ? { replyTo: row.reply_to } : {}),
    id: row.id,
    providerMessageId: row.provider_message_id,
    senderId: row.sender_id,
    sentAt: row.sent_at.toISOString(),
    body: row.body,
    contentType: row.content_type as ArchivedMessage["contentType"],
    isFromMe: row.is_from_me,
    ...(row.reconciled ? { reconciled: true } : {}),
    ...(row.author ? { author: row.author } : {}),
    attachments: messageAttachments(row.attachments),
    linkPreview: linkPreviewBundle(row),
    linkPreviewDiagnostics: Array.isArray(row.link_preview_diagnostics)
      ? (row.link_preview_diagnostics as LinkPreviewDiagnostic[])
      : [],
    linkPreviewFetchedAt: row.link_preview_fetched_at?.toISOString() ?? null,
    contentRedactedAt: row.content_redacted_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

function participantIdentity(row: {
  sender_id: string;
  real_name: string | null;
  nickname: string | null;
}): ChatParticipantIdentity {
  return {
    senderId: row.sender_id,
    realName: row.real_name,
    nickname: row.nickname,
  };
}

export class PostgresArchiveRepository implements ArchiveRepository {
  private readonly pool: Pool;
  private readonly db: Kysely<Database>;

  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    this.pool = createPostgresPool(databaseUrl, 10, queryTimeoutMs);
    this.db = createKysely(this.pool);
  }

  async ingestMessage(
    envelope: MessageEnvelope,
    archiveEnabled: boolean,
  ): Promise<IngestionResult> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        const claimed = await trx
          .insertInto("inbound_events")
          .values({
            id: randomUUID(),
            provider: envelope.provider,
            external_event_id: envelope.eventId,
            correlation_id: envelope.correlationId,
            event_type: envelope.metadata.eventType,
            status: "accepted",
            payload_hash: envelope.metadata.payloadHash,
            automation_outcome: "evaluation-pending",
            reply_wake_policy:
              !envelope.metadata.isReplay &&
              envelope.metadata.eventType === "new-message"
                ? "v1"
                : null,
          })
          .onConflict((oc) =>
            oc
              .columns(["provider", "external_event_id"])
              .doUpdateSet({
                correlation_id: (eb) => eb.ref("excluded.correlation_id"),
                received_at: sql`NOW()`,
                status: "accepted",
                payload_hash: (eb) => eb.ref("excluded.payload_hash"),
                automation_outcome: "evaluation-pending",
                error_code: null,
                error_summary: null,
              })
              .where("inbound_events.status", "=", "failed"),
          )
          .returning(["id", "automation_outcome"])
          .executeTakeFirst();

        if (claimed === undefined) {
          const existing = await this.readAutomationOutcome(
            trx,
            envelope.provider,
            envelope.eventId,
          );
          return {
            status: "duplicate",
            eventId: envelope.eventId,
            correlationId: envelope.correlationId,
            messageId: null,
            automationOutcome: existing,
          };
        }

        const chat = await trx
          .insertInto("chats")
          .values({
            id: randomUUID(),
            provider: envelope.provider,
            provider_chat_id: envelope.chat.providerChatId,
            type: envelope.chat.type,
            display_name: envelope.chat.displayName,
            enabled: archiveEnabled,
          })
          .onConflict((oc) =>
            oc.columns(["provider", "provider_chat_id"]).doUpdateSet({
              type: (eb) => eb.ref("excluded.type"),
              display_name: sql`COALESCE(EXCLUDED.display_name, chats.display_name)`,
              deleted_at: null,
              updated_at: sql`NOW()`,
            }),
          )
          .returning("id")
          .executeTakeFirstOrThrow();

        if (!archiveEnabled) {
          await trx
            .updateTable("inbound_events")
            .set({
              status: "ignored",
              automation_outcome: "chat-not-monitored",
            })
            .where("id", "=", claimed.id)
            .execute();
          return {
            status: "ignored",
            eventId: envelope.eventId,
            correlationId: envelope.correlationId,
            messageId: null,
            automationOutcome: "chat-not-monitored",
          };
        }

        const allocated = await trx
          .updateTable("chats")
          .set({ next_message_index: sql`next_message_index + 1` })
          .where("id", "=", chat.id)
          .returning(
            sql<string>`(next_message_index - 1)::text`.as("message_index"),
          )
          .executeTakeFirstOrThrow();

        const message = await trx
          .insertInto("messages")
          .values({
            id: randomUUID(),
            provider: envelope.provider,
            provider_message_id: envelope.message.providerMessageId,
            chat_id: chat.id,
            sender_id: envelope.message.senderId,
            sent_at: envelope.message.sentAt,
            body: envelope.message.text,
            content_type: envelope.message.contentType,
            is_from_me: envelope.message.isFromMe,
            content_hash: envelope.message.contentHash,
            attachments: sql`${JSON.stringify(envelope.message.attachments)}::jsonb`,
            source_event_id: claimed.id,
            link_preview_status: envelope.message.linkPreview.status,
            link_previews: sql`${JSON.stringify(envelope.message.linkPreview.items)}::jsonb`,
            link_preview_error_code: envelope.message.linkPreview.errorCode,
            message_index: allocated.message_index,
            reply_target_guid:
              envelope.message.replyReference?.targetGuid ?? null,
            reply_part: envelope.message.replyReference?.part ?? null,
          })
          .onConflict((oc) =>
            oc.columns(["provider", "provider_message_id"]).doNothing(),
          )
          .returning("id")
          .executeTakeFirst();

        const persistedMessageId = message?.id ?? null;
        if (
          persistedMessageId !== null &&
          !envelope.metadata.isReplay &&
          envelope.metadata.eventType === "new-message"
        ) {
          await sql`SELECT idle_record_activity(${chat.id}, ${allocated.message_index}, ${envelope.message.sentAt}, ${!envelope.message.isFromMe})`.execute(
            trx,
          );
        }

        const initialOutcome: AutomationOutcome =
          persistedMessageId === null ? "not-evaluated" : "evaluation-pending";
        await trx
          .updateTable("inbound_events")
          .set({ status: "completed", automation_outcome: initialOutcome })
          .where("id", "=", claimed.id)
          .execute();

        return {
          status: persistedMessageId === null ? "duplicate" : "archived",
          eventId: envelope.eventId,
          correlationId: envelope.correlationId,
          messageId: persistedMessageId,
          automationOutcome: initialOutcome,
        };
      });
    } catch (error) {
      await this.recordFailure(envelope, error);
      throw error;
    }
  }

  async saveMessageLinkPreview(input: {
    providerMessageId: string;
    linkPreview: LinkPreviewBundle;
    diagnostics: readonly LinkPreviewDiagnostic[];
    fetchedAt: Date;
  }): Promise<LinkPreviewBundle | null> {
    const updated = await this.db
      .updateTable("messages")
      .set({
        link_preview_status: input.linkPreview.status,
        link_previews: sql`${JSON.stringify(input.linkPreview.items)}::jsonb`,
        link_preview_error_code: input.linkPreview.errorCode,
        link_preview_diagnostics: sql`${JSON.stringify(input.diagnostics.slice(0, 5))}::jsonb`,
        link_preview_fetched_at: input.fetchedAt,
      })
      .where("provider", "=", "bluebubbles")
      .where("provider_message_id", "=", input.providerMessageId)
      .where("link_preview_status", "=", "pending")
      .where("revision_number", "=", "0")
      .where("content_redacted_at", "is", null)
      .returning([
        "link_preview_status",
        "link_previews",
        "link_preview_error_code",
      ])
      .executeTakeFirst();
    if (updated !== undefined) return linkPreviewBundle(updated);

    const existing = await this.db
      .selectFrom("messages")
      .select([
        "link_preview_status",
        "link_previews",
        "link_preview_error_code",
      ])
      .where("provider", "=", "bluebubbles")
      .where("provider_message_id", "=", input.providerMessageId)
      .executeTakeFirst();
    return existing === undefined ? null : linkPreviewBundle(existing);
  }

  async recordIgnoredEvent(
    event: IgnoredInboundEvent,
  ): Promise<IngestionResult> {
    const inserted = await this.db
      .insertInto("inbound_events")
      .values({
        id: randomUUID(),
        provider: event.provider,
        external_event_id: event.eventId,
        correlation_id: event.correlationId,
        event_type: event.eventType,
        status: "ignored",
        payload_hash: event.payloadHash,
        error_code: event.reason,
        automation_outcome: "unsupported-event",
      })
      .onConflict((oc) =>
        oc.columns(["provider", "external_event_id"]).doNothing(),
      )
      .returning(["id", "automation_outcome"])
      .executeTakeFirst();

    const automationOutcome =
      (inserted?.automation_outcome as AutomationOutcome | undefined) ??
      (await this.readAutomationOutcome(
        this.db,
        event.provider,
        event.eventId,
      ));
    return {
      status: inserted === undefined ? "duplicate" : "ignored",
      eventId: event.eventId,
      correlationId: event.correlationId,
      messageId: null,
      automationOutcome,
    };
  }

  async recordAutomationOutcome(
    provider: string,
    eventId: string,
    outcome: AutomationOutcome,
    replyWake?: InboundEventSummary["replyWake"],
  ): Promise<AutomationOutcome> {
    const updated = await this.db
      .updateTable("inbound_events")
      .set({
        automation_outcome: outcome,
        automation_payload: null,
        reply_wake_status: sql`CASE WHEN reply_wake_policy = 'v1' THEN COALESCE(reply_wake_status, ${replyWake?.status ?? null}) ELSE reply_wake_status END`,
        reply_wake_result: sql`CASE WHEN reply_wake_policy = 'v1' THEN ${replyWake?.decision ?? null} ELSE reply_wake_result END`,
      })
      .where("provider", "=", provider)
      .where("external_event_id", "=", eventId)
      .where("automation_outcome", "=", "evaluation-pending")
      .returning("automation_outcome")
      .executeTakeFirst();
    return (
      (updated?.automation_outcome as AutomationOutcome | undefined) ??
      (await this.readAutomationOutcome(this.db, provider, eventId))
    );
  }

  async listInboundEvents(
    options: PageOptions & { source?: InboundEventSummary["source"] },
  ): Promise<readonly InboundEventSummary[]> {
    let query = this.db
      .selectFrom("inbound_events")
      .select([
        "id",
        "provider",
        "external_event_id",
        "correlation_id",
        "event_type",
        "status",
        "automation_outcome",
        "source",
        "reply_wake_status",
        "reply_wake_result as reply_wake_decision",
        "received_at",
        sql<{
          status: string;
          reason: string | null;
          attempts: number;
        } | null>`(SELECT jsonb_build_object('status', j.status, 'reason', j.reason, 'attempts', j.attempts) FROM message_revision_jobs j WHERE j.event_key = inbound_events.external_event_id)`.as(
          "archive_update",
        ),
        sql<
          { id: string; workflowName: string; status: string }[] | null
        >`(SELECT jsonb_agg(jsonb_build_object('id', we.id, 'workflowName', w.name, 'status', we.status) ORDER BY we.created_at DESC, we.id DESC) FROM workflow_executions we INNER JOIN workflow_versions wv ON wv.id = we.workflow_version_id INNER JOIN workflows w ON w.id = wv.workflow_id WHERE we.provider = inbound_events.provider AND we.external_event_id = inbound_events.external_event_id)`.as(
          "executions",
        ),
      ])
      .orderBy("received_at", "desc")
      .orderBy("id", "desc")
      .limit(options.limit);

    if (options.cursor !== null) {
      query = query.where(
        sql<boolean>`(received_at, id) < (${options.cursor.timestamp.toISOString()}::timestamptz, ${options.cursor.id}::uuid)`,
      );
    }
    if (options.source !== undefined) {
      query = query.where("source", "=", options.source);
    }

    const rows = await query.execute();
    return rows.map((row) => ({
      ...(row.archive_update ? { archiveUpdate: row.archive_update } : {}),
      ...(row.reply_wake_status
        ? {
            replyWake: {
              status: row.reply_wake_status as ReplyWakeStatus,
              decision: row.reply_wake_decision as ReplyWakeDecision | null,
            },
          }
        : {}),
      id: row.id,
      provider: row.provider,
      eventId: row.external_event_id,
      correlationId: row.correlation_id,
      eventType: row.event_type,
      ingestionStatus: row.status as InboundEventSummary["ingestionStatus"],
      automationOutcome: row.automation_outcome as AutomationOutcome,
      source: row.source as InboundEventSummary["source"],
      ...(Array.isArray(row.executions) && row.executions.length > 0
        ? { executions: row.executions }
        : {}),
      receivedAt: row.received_at.toISOString(),
    }));
  }

  async countReconciledEvents(
    since: Date,
  ): Promise<{ reconciled: number; late: number }> {
    const row = await this.db
      .selectFrom("inbound_events")
      .select([
        sql<string>`count(*) FILTER (WHERE automation_outcome <> 'reconciled-late')`.as(
          "reconciled",
        ),
        sql<string>`count(*) FILTER (WHERE automation_outcome = 'reconciled-late')`.as(
          "late",
        ),
      ])
      .where("source", "=", "reconcile")
      .where("received_at", ">=", since)
      .executeTakeFirst();
    return {
      reconciled: Number(row?.reconciled ?? 0),
      late: Number(row?.late ?? 0),
    };
  }

  async listChats(options: PageOptions): Promise<readonly ChatSummary[]> {
    let query = selectChatSummary(this.db)
      .where("c.enabled", "=", true)
      .where("c.deleted_at", "is", null)
      .orderBy("c.updated_at", "desc")
      .orderBy("c.id", "desc")
      .limit(options.limit);

    if (options.cursor !== null) {
      query = query.where(
        sql<boolean>`(c.updated_at, c.id) < (${options.cursor.timestamp.toISOString()}::timestamptz, ${options.cursor.id}::uuid)`,
      );
    }

    return (await query.execute()).map(chatSummary);
  }

  async listChatMonitoring(
    options: ChatMonitoringPageOptions,
  ): Promise<readonly ChatSummary[]> {
    let query = selectChatSummary(this.db)
      .where("c.deleted_at", "is", null)
      .orderBy("c.enabled", "desc")
      .orderBy("c.updated_at", "desc")
      .orderBy("c.id", "desc")
      .limit(options.limit);

    if (options.cursor !== null) {
      query = query.where(
        sql<boolean>`(c.enabled, c.updated_at, c.id) < (${options.cursor.enabled}::boolean, ${options.cursor.timestamp.toISOString()}::timestamptz, ${options.cursor.id}::uuid)`,
      );
    }

    return (await query.execute()).map(chatSummary);
  }

  async getChatMonitoringState(
    providerChatId: string,
  ): Promise<boolean | null> {
    const row = await this.db
      .selectFrom("chats")
      .select("enabled")
      .where("provider", "=", "bluebubbles")
      .where("provider_chat_id", "=", providerChatId)
      .executeTakeFirst();
    return row?.enabled ?? null;
  }

  async setChatMonitoring(input: {
    chatId: string;
    enabled: boolean;
    expectedVersion: number;
  }): Promise<ChatMonitoringMutation> {
    const updated = await this.db
      .updateTable("chats")
      .set({
        enabled: input.enabled,
        version: sql`version + 1`,
        updated_at: sql`NOW()`,
      })
      .where("id", "=", input.chatId)
      .where("version", "=", input.expectedVersion)
      .where("deleted_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (updated === undefined) {
      const exists = await this.db
        .selectFrom("chats")
        .select("id")
        .where("id", "=", input.chatId)
        .where("deleted_at", "is", null)
        .executeTakeFirst();
      return { status: exists === undefined ? "not-found" : "conflict" };
    }
    const row = await selectChatSummary(this.db)
      .where("c.id", "=", input.chatId)
      .executeTakeFirst();
    return row === undefined
      ? { status: "not-found" }
      : { status: "ok", value: chatSummary(row) };
  }

  async deleteChat(input: {
    chatId: string;
    expectedVersion: number;
  }): Promise<ChatDeletionMutation> {
    const deleted = await this.db
      .updateTable("chats")
      .set({
        deleted_at: sql`NOW()`,
        version: sql`version + 1`,
        updated_at: sql`NOW()`,
      })
      .where("id", "=", input.chatId)
      .where("version", "=", input.expectedVersion)
      .where("enabled", "=", false)
      .where("deleted_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (deleted !== undefined) return { status: "deleted" };

    const existing = await this.db
      .selectFrom("chats")
      .select(["enabled", "deleted_at"])
      .where("id", "=", input.chatId)
      .executeTakeFirst();
    if (existing === undefined || existing.deleted_at !== null) {
      return { status: "not-found" };
    }
    return existing.enabled
      ? { status: "still-enabled" }
      : { status: "conflict" };
  }

  getChatParticipants(
    chatId: string,
  ): Promise<ChatParticipantIdentitySet | null> {
    return this.readChatParticipants(this.db, chatId);
  }

  async saveChatParticipantIdentities(input: {
    chatId: string;
    expectedVersion: number;
    identities: readonly ChatParticipantIdentity[];
  }): Promise<ChatParticipantIdentityMutation> {
    return this.db.transaction().execute(async (trx) => {
      const chat = await trx
        .selectFrom("chats")
        .select("participant_identity_version")
        .where("id", "=", input.chatId)
        .forUpdate()
        .executeTakeFirst();
      if (chat === undefined) return { status: "not-found" };
      if (chat.participant_identity_version !== input.expectedVersion) {
        return { status: "conflict" };
      }

      const submittedIds = input.identities.map((item) => item.senderId);
      const uniqueSubmittedIds = new Set(submittedIds);
      const discovered =
        submittedIds.length === 0
          ? new Set<string>()
          : new Set(
              (
                await trx
                  .selectFrom("messages")
                  .select("sender_id")
                  .distinct()
                  .where("chat_id", "=", input.chatId)
                  .where("is_from_me", "=", false)
                  .where("sender_id", "in", submittedIds)
                  .execute()
              ).flatMap((row) =>
                row.sender_id === null ? [] : [row.sender_id],
              ),
            );
      const invalidSenderIds = [
        ...new Set(
          submittedIds.filter(
            (senderId) =>
              !discovered.has(senderId) ||
              submittedIds.indexOf(senderId) !==
                submittedIds.lastIndexOf(senderId),
          ),
        ),
      ];
      if (
        invalidSenderIds.length > 0 ||
        uniqueSubmittedIds.size !== submittedIds.length
      ) {
        return { status: "invalid-sender", senderIds: invalidSenderIds };
      }

      await trx
        .deleteFrom("chat_participant_identities")
        .where("chat_id", "=", input.chatId)
        .execute();
      if (input.identities.length > 0) {
        await trx
          .insertInto("chat_participant_identities")
          .values(
            input.identities.map((identity) => ({
              id: randomUUID(),
              chat_id: input.chatId,
              sender_id: identity.senderId,
              real_name: identity.realName,
              nickname: identity.nickname,
            })),
          )
          .execute();
      }
      await trx
        .updateTable("chats")
        .set({
          participant_identity_version: sql`participant_identity_version + 1`,
        })
        .where("id", "=", input.chatId)
        .execute();
      const value = await this.readChatParticipants(trx, input.chatId);
      if (value === null) {
        throw new Error("The updated chat participant mapping disappeared.");
      }
      return { status: "ok", value };
    });
  }

  async listParticipantIdentities(
    providerChatId: string,
  ): Promise<readonly ChatParticipantIdentity[]> {
    const rows = await this.db
      .selectFrom("chat_participant_identities as i")
      .innerJoin("chats as c", "c.id", "i.chat_id")
      .select(["i.sender_id", "i.real_name", "i.nickname"])
      .where("c.provider", "=", "bluebubbles")
      .where("c.provider_chat_id", "=", providerChatId)
      .orderBy("i.sender_id")
      .execute();
    return rows.map(participantIdentity);
  }

  async listMessages(
    chatId: string,
    options: PageOptions,
  ): Promise<readonly ArchivedMessage[]> {
    let query = selectMessageBase(this.db)
      .where("m.chat_id", "=", chatId)
      .where("c.enabled", "=", true)
      .orderBy("m.sent_at", "desc")
      .orderBy("m.id", "desc")
      .limit(options.limit);

    if (options.cursor !== null) {
      query = query.where(
        sql<boolean>`(m.sent_at, m.id) < (${options.cursor.timestamp.toISOString()}::timestamptz, ${options.cursor.id}::uuid)`,
      );
    }

    return (await query.execute()).map(archivedMessage);
  }

  async searchMessages(
    options: MessageSearchOptions,
  ): Promise<readonly MessageSearchResult[]> {
    const keyword = options.keyword === "" ? null : options.keyword;
    const trigram = trigramUsable(keyword ? [keyword] : []);
    let query = selectMessageBase(this.db)
      .select([
        "c.id as chat_id",
        "c.provider_chat_id",
        chatDisplayNameExpr.as("chat_display_name"),
      ])
      .where("c.enabled", "=", true)
      .orderBy("m.sent_at", "desc")
      .orderBy("m.id", "desc")
      .limit(options.limit);

    if (options.chatId !== null)
      query = query.where("c.id", "=", options.chatId);
    if (keyword !== null) {
      // Trigram index for 3+ character keywords, recent-first scan otherwise (see keyword-match.ts).
      query = query.where(
        trigram
          ? sql<boolean>`(m.content_redacted_at IS NULL AND lower(m.body) LIKE '%'||replace(replace(replace(lower(${keyword}::text),'\\','\\\\'),'%','\\%'),'_','\\_')||'%' ESCAPE '\\')`
          : sql<boolean>`strpos(lower(coalesce(m.body,'')),lower(${keyword}::text))>0`,
      );
    }
    if (options.senderId !== null) {
      query = query.where("m.sender_id", "=", options.senderId);
    }
    if (options.sentFrom !== null) {
      query = query.where("m.sent_at", ">=", options.sentFrom);
    }
    if (options.sentTo !== null) {
      query = query.where("m.sent_at", "<=", options.sentTo);
    }
    if (options.cursor !== null) {
      query = query.where(
        sql<boolean>`(m.sent_at, m.id) < (${options.cursor.timestamp.toISOString()}::timestamptz, ${options.cursor.id}::uuid)`,
      );
    }

    return (await query.execute()).map((row) => ({
      ...archivedMessage(row),
      chatId: row.chat_id,
      providerChatId: row.provider_chat_id,
      chatDisplayName: row.chat_display_name,
    }));
  }

  async findMessage(messageId: string): Promise<ArchivedMessage | null> {
    const row = await selectMessageBase(this.db)
      .where("m.id", "=", messageId)
      .where("c.enabled", "=", true)
      .executeTakeFirst();
    return row === undefined ? null : archivedMessage(row);
  }

  async loadRecentMessages(
    providerChatId: string,
    options: ContextWindowOptions,
  ): Promise<readonly ContextMessage[]> {
    const rows = await this.db
      .selectFrom(
        this.db
          .selectFrom("messages as m")
          .innerJoin("chats as c", "c.id", "m.chat_id")
          .select([
            "m.message_index",
            "m.provider_message_id",
            "m.sender_id",
            "m.sent_at",
            "m.revision_state",
            "m.edited_at",
            sql<ReplyPreview | null>`message_reply_preview(m.id, 0, m.message_index)`.as(
              "reply_to",
            ),
            sql<string>`LEFT(COALESCE(m.body, ''), ${options.maxCharacters})`.as(
              "body",
            ),
            "m.is_from_me",
            sql<MessageAuthor | null>`bot_message_author(m.id)`.as("author"),
            "m.attachments",
            "m.link_preview_status",
            "m.link_previews",
            "m.link_preview_error_code",
          ])
          .where("c.provider", "=", "bluebubbles")
          .where("c.provider_chat_id", "=", providerChatId)
          .where("c.enabled", "=", true)
          .where("m.content_redacted_at", "is", null)
          .where(
            sql<boolean>`(m.revision_state IN ('retracted','partial','unresolved') OR (m.body IS NOT NULL AND m.body <> '') OR m.link_preview_status = 'available' OR m.attachments <> '[]'::jsonb)`,
          )
          .$if(!options.includeFromMe, (qb) =>
            qb.where("m.is_from_me", "=", false),
          )
          .where(
            sql<boolean>`m.message_index < (SELECT boundary.message_index FROM messages boundary WHERE boundary.provider = 'bluebubbles' AND boundary.provider_message_id = ${options.beforeProviderMessageId})`,
          )
          .orderBy("m.message_index", "desc")
          .limit(options.limit)
          .as("recent"),
      )
      .selectAll()
      .orderBy("message_index", "asc")
      .execute();

    const selected: ContextMessage[] = [];
    let characters = 0;
    for (const row of rows.reverse()) {
      const revisionState = row.revision_state as RevisionState;
      const linkPreview = linkPreviewBundle(row);
      const previewCharacters = linkPreview.items.reduce(
        (total, item) =>
          total +
          item.url.length +
          (item.title?.length ?? 0) +
          (item.summary?.length ?? 0) +
          (item.siteName?.length ?? 0),
        0,
      );
      const revisionCharacters = messageRevisionNotice({
        revisionState,
        editedAt: row.edited_at?.toISOString() ?? null,
      }).length;
      const itemChars =
        revisionCharacters +
        row.body.length +
        previewCharacters +
        JSON.stringify(row.reply_to ?? null).length;
      if (characters + itemChars > options.maxCharacters) continue;
      characters += itemChars;
      selected.push({
        revisionState,
        editedAt: row.edited_at?.toISOString() ?? null,
        ...(row.reply_to ? { replyTo: row.reply_to } : {}),
        providerMessageId: row.provider_message_id,
        senderId: row.sender_id,
        sentAt: row.sent_at.toISOString(),
        body: row.body,
        isFromMe: row.is_from_me,
        ...(row.author ? { author: row.author } : {}),
        attachments: messageAttachments(row.attachments),
        linkPreview,
      });
    }
    return selected.reverse();
  }

  async redactExpiredMessageContent(
    input: MessageRetentionBatchInput,
  ): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const lock = await sql<{
        acquired: boolean;
      }>`SELECT pg_try_advisory_xact_lock(hashtext('bubblepilot-message-content')) AS acquired`.execute(
        trx,
      );
      if (lock.rows[0]?.acquired !== true) return 0;

      const redacted = await sql<{ id: string }>`
        WITH candidates AS (
          SELECT m.id
          FROM messages m
          INNER JOIN inbound_events i ON i.id = m.source_event_id
          WHERE m.content_redacted_at IS NULL
            AND m.created_at < ${input.before}
            AND i.automation_outcome <> 'evaluation-pending'
            AND NOT EXISTS (
              SELECT 1
              FROM workflow_executions e
              WHERE e.source_message_id = m.id
                AND (
                  e.status IN ('created', 'running', 'retrying')
                  OR (
                    e.status IN ('failed', 'dead-lettered')
                    AND NOT EXISTS (
                      SELECT 1 FROM workflow_executions recovery
                      WHERE recovery.retry_of_execution_id = e.id
                    )
                  )
                )
            )
            AND NOT EXISTS (
              SELECT 1
              FROM data_export_jobs j
              WHERE j.chat_id = m.chat_id
                AND j.include_messages = TRUE
                AND j.status IN ('awaiting-confirmation', 'ready')
                AND j.expires_at > ${input.now}
                AND m.sent_at >= j.sent_from
                AND m.sent_at <= j.sent_to
                AND m.created_at <= j.snapshot_at
            )
          ORDER BY m.id
          LIMIT ${input.limit}
          FOR UPDATE OF m SKIP LOCKED
        )
        UPDATE messages m
        SET body = NULL,
            retracted_body = NULL,
            attachments = '[]'::jsonb,
            link_preview_status = 'redacted',
            link_previews = '[]'::jsonb,
            link_preview_error_code = NULL,
            content_redacted_at = ${input.now}
        FROM candidates c
        WHERE m.id = c.id
        RETURNING m.id
      `.execute(trx);

      const redactedCount = redacted.rows.length;
      if (redactedCount > 0) {
        const messageIds = redacted.rows.map((row) => row.id);
        await trx
          .updateTable("message_image_summaries")
          .set({
            status: "redacted",
            source_key: sql`'redacted:' || id::text`,
            summary: null,
            image_content_hash: null,
            strategy_fingerprint: null,
            result_origin: null,
            reused_from_id: null,
            reused_at: null,
            content_lease_token: null,
            provider_id: null,
            provider_name: null,
            model: null,
            error_code: "IMAGE_SUMMARY_REDACTED_BY_RETENTION",
            lease_owner: null,
            lease_expires_at: null,
            updated_at: sql`NOW()`,
          })
          .where("message_id", "in", messageIds)
          .execute();
        await trx
          .deleteFrom("image_summary_content_leases")
          .where("job_id", "in", (eb) =>
            eb
              .selectFrom("message_image_summaries")
              .select("id")
              .where("message_id", "in", messageIds),
          )
          .execute();
        await trx
          .insertInto("audit_events")
          .values({
            id: randomUUID(),
            actor_type: "system",
            actor_session_id: null,
            action: "message.content.retention",
            target_type: "message-content",
            target_id: null,
            outcome: "succeeded",
            correlation_id: input.correlationId,
            metadata: sql`${JSON.stringify({
              retentionDays: input.retentionDays,
              cutoffAt: input.before.toISOString(),
              redactedCount,
            })}::jsonb`,
          })
          .execute();
      }
      return redactedCount;
    });
  }

  async isReady(): Promise<boolean> {
    try {
      const row = await this.db
        .selectFrom("schema_migrations")
        .select("name")
        .where("name", "=", "0023_message_link_previews.sql")
        .executeTakeFirst();
      return row !== undefined;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }

  private async readAutomationOutcome(
    db: DbOrTrx,
    provider: string,
    eventId: string,
  ): Promise<AutomationOutcome> {
    const row = await db
      .selectFrom("inbound_events")
      .select("automation_outcome")
      .where("provider", "=", provider)
      .where("external_event_id", "=", eventId)
      .executeTakeFirst();
    if (row === undefined) {
      throw new Error("The inbound event does not exist.");
    }
    return row.automation_outcome as AutomationOutcome;
  }

  private async readChatParticipants(
    db: DbOrTrx,
    chatId: string,
  ): Promise<ChatParticipantIdentitySet | null> {
    const chat = await db
      .selectFrom("chats")
      .select("participant_identity_version")
      .where("id", "=", chatId)
      .executeTakeFirst();
    if (chat === undefined) return null;

    const rows = await db
      .selectFrom("messages as m")
      .leftJoin("chat_participant_identities as i", (join) =>
        join
          .onRef("i.chat_id", "=", "m.chat_id")
          .onRef("i.sender_id", "=", "m.sender_id"),
      )
      .select([
        "m.sender_id",
        "i.real_name",
        "i.nickname",
        sql<string>`COUNT(m.id)::text`.as("message_count"),
        sql<Date>`MAX(m.sent_at)`.as("last_seen_at"),
      ])
      .where("m.chat_id", "=", chatId)
      .where("m.is_from_me", "=", false)
      .where("m.sender_id", "is not", null)
      .where("m.sender_id", "<>", "")
      .groupBy(["m.sender_id", "i.real_name", "i.nickname"])
      .orderBy(sql`MAX(m.sent_at)`, "desc")
      .orderBy("m.sender_id", "asc")
      .execute();

    const participants: ChatParticipantView[] = rows.map((row) => ({
      ...participantIdentity({
        sender_id: row.sender_id!,
        real_name: row.real_name,
        nickname: row.nickname,
      }),
      messageCount: Number(row.message_count),
      lastSeenAt: row.last_seen_at.toISOString(),
    }));
    return {
      chatId,
      version: chat.participant_identity_version,
      participants,
    };
  }

  private async recordFailure(
    envelope: MessageEnvelope,
    error: unknown,
  ): Promise<void> {
    const summary =
      error instanceof Error
        ? error.message.slice(0, 500)
        : "Unknown ingestion error";
    try {
      await this.db
        .insertInto("inbound_events")
        .values({
          id: randomUUID(),
          provider: envelope.provider,
          external_event_id: envelope.eventId,
          correlation_id: envelope.correlationId,
          event_type: envelope.metadata.eventType,
          status: "failed",
          payload_hash: envelope.metadata.payloadHash,
          error_code: "INGESTION_FAILED",
          error_summary: summary,
          automation_outcome: "not-evaluated",
        })
        .onConflict((oc) =>
          oc.columns(["provider", "external_event_id"]).doUpdateSet({
            correlation_id: (eb) => eb.ref("excluded.correlation_id"),
            received_at: sql`NOW()`,
            status: "failed",
            automation_outcome: "not-evaluated",
            error_code: (eb) => eb.ref("excluded.error_code"),
            error_summary: (eb) => eb.ref("excluded.error_summary"),
          }),
        )
        .execute();
    } catch {
      // The original storage error is more useful to the caller than a best-effort failure record error.
    }
  }
}
