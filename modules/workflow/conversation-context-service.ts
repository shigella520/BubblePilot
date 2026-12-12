import {
  attachmentContextMessage,
  attachmentMetadataCharacters,
} from "../attachments/index.js";
import {
  conversationMessageContent,
  historyAttachmentProjection,
} from "./conversation-prompt.js";
import type { ReplyPreview, RevisionState } from "../archive/index.js";
import type { Pool, PoolClient } from "pg";
import type { MessageAuthor } from "../identity/index.js";
import type { ImageSummaryRepository } from "../ai/index.js";
import type {
  ContextMessage,
  ContextVoiceTranscript,
} from "../archive/index.js";
import type {
  MessageVoiceTranscript,
  TranscriptRepository,
} from "../speech/index.js";
import type { MessageAttachment } from "../ingestion/index.js";
import {
  linkPreviewItemSchema,
  linkPreviewStatusSchema,
  type LinkPreviewBundle,
} from "../ingestion/index.js";
import { createPostgresPool } from "../shared/postgres-pool.js";
import type { ContextRuntimeSettings } from "./context-settings-types.js";
import {
  readExecutionHistoryBoundary,
  withExecutionHistory,
  type ExecutionHistoryBoundary,
} from "./execution-history-filter.js";
interface MessageRow {
  revision_state: RevisionState;
  edited_at: Date | null;
  reply_to: ReplyPreview | null;
  message_index: string;
  provider_message_id: string;
  sender_id: string | null;
  sent_at: Date;
  body: string;
  is_from_me: boolean;
  author?: MessageAuthor;
  attachments: unknown;
  link_preview_status: string;
  link_previews: unknown;
  link_preview_error_code: string | null;
}

export interface IndexedContextMessage extends ContextMessage {
  messageIndex: string;
}

export interface HistoryMessageRange {
  count: number;
  firstMessageIndex: string;
  lastMessageIndex: string;
  earliestSentAt: string;
  latestSentAt: string;
}
export interface HistoryCoverage {
  retained: HistoryMessageRange | null;
  omitted: HistoryMessageRange | null;
  windowEvicted: HistoryMessageRange | null;
}
export function messageRange(
  messages: readonly IndexedContextMessage[],
): HistoryMessageRange | null {
  const first = messages[0],
    last = messages.at(-1);
  if (!first || !last) return null;
  const times = messages.map((m) => Date.parse(m.sentAt));
  return {
    count: messages.length,
    firstMessageIndex: first.messageIndex,
    lastMessageIndex: last.messageIndex,
    earliestSentAt: new Date(Math.min(...times)).toISOString(),
    latestSentAt: new Date(Math.max(...times)).toISOString(),
  };
}
export function historyCoverage(
  candidates: readonly IndexedContextMessage[],
  retained: readonly ContextMessage[],
  windowEvicted: HistoryMessageRange | null = null,
): HistoryCoverage {
  const ids = new Set(retained.map((m) => m.providerMessageId));
  return {
    retained: messageRange(
      candidates.filter((m) => ids.has(m.providerMessageId)),
    ),
    omitted: messageRange(
      candidates.filter((m) => !ids.has(m.providerMessageId)),
    ),
    windowEvicted,
  };
}
export function retainedWindowCount(
  count: number,
  base: number,
  buffer: number,
): number {
  return count < base + buffer
    ? count
    : count - Math.floor((count - base) / buffer) * buffer;
}
export interface ConversationContextSnapshot {
  contract: "raw-context-v1" | "raw-context-v2";
  chatId: string;
  triggerMessageIndex: string;
  afterMessageIndex: string;
  settings: ContextRuntimeSettings;
  settingsVersion: number;
  compatibilityInitialized: boolean;
  /** Frozen membership, metadata only. Content is still checked at read time. */
  messageIds?: string[];
  historyUpperIndex?: string;
  historyBeforeSentAt?: string;
}
export interface ConversationContextTrigger {
  triggerMessageIndex: string;
  contextSnapshot: ConversationContextSnapshot;
}
export interface ConversationContextLoadInput {
  timeZone?: string;
  executionId: string | null;
  provider: string;
  providerChatId: string;
  beforeProviderMessageId: string;
  backgroundExecutionId?: string;
  settings: ContextRuntimeSettings;
  settingsVersion: number;
  contextSnapshot?: ConversationContextSnapshot | null;
  /**
   * Out-of-order grace: before the first history freeze of a message
   * execution, wait until the trigger has been archived this long.
   */
  orderingDelayMs?: number;
}
export interface ConversationContextResult {
  messages: readonly ContextMessage[];
  contextSnapshot: ConversationContextSnapshot;
  contextCharacters: number;
  temporaryOverflowCharacters: number;
  truncatedMessageCount: number;
  contextIncomplete: boolean;
  historyCoverage: HistoryCoverage;
  contextIncompleteReasons: string[];
  /** Milliseconds actually waited for late-archived earlier messages. */
  orderingWaitMs: number;
}
function linkPreview(row: MessageRow): LinkPreviewBundle {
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

function attachments(value: unknown): readonly MessageAttachment[] {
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

function contextMessage(row: MessageRow): IndexedContextMessage {
  return {
    revisionState: row.revision_state,
    editedAt: row.edited_at?.toISOString() ?? null,
    ...(row.reply_to ? { replyTo: row.reply_to } : {}),
    messageIndex: row.message_index,
    providerMessageId: row.provider_message_id,
    senderId: row.sender_id,
    sentAt: row.sent_at.toISOString(),
    body: row.body,
    isFromMe: row.is_from_me,
    ...(row.author ? { author: row.author } : {}),
    attachments: attachments(row.attachments),
    linkPreview: linkPreview(row),
  };
}

export function contextMessageCharacters(
  message: ContextMessage,
  timeZone = "UTC",
): number {
  return (
    conversationMessageContent(
      message,
      timeZone,
      "chat_history",
      historyAttachmentProjection(message, new Set()),
    ).length + attachmentMetadataCharacters(attachmentContextMessage(message))
  );
}

/**
 * Apply the context-extraction character budget without splitting messages.
 * The returned value is the newest contiguous suffix that fits. If the
 * newest message is itself larger than the budget it is retained so callers
 * can surface `contextIncomplete` instead of silently dropping current data.
 */
export function fitContextMessages(
  messages: readonly ContextMessage[],
  characterLimit: number,
  timeZone = "UTC",
): readonly ContextMessage[] {
  const selected: ContextMessage[] = [];
  let characters = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined) continue;
    const size = contextMessageCharacters(message, timeZone);
    if (characters + size > characterLimit) {
      if (selected.length === 0) selected.unshift(message);
      break;
    }
    selected.unshift(message);
    characters += size;
  }
  return selected;
}

/** Projects stored transcripts onto a history message; absent when none exist. */
export function withVoiceTranscripts(
  stored: readonly MessageVoiceTranscript[] | undefined,
): { voiceTranscripts?: ContextVoiceTranscript[] } {
  if (!stored?.length) return {};
  return {
    voiceTranscripts: stored.map((t) => ({
      attachmentIndex: t.attachmentIndex,
      status: t.status,
      text: t.text,
      textKind: t.textKind,
    })),
  };
}

export class ConversationContextService {
  private readonly pool: Pool;
  constructor(
    databaseUrl: string,
    queryTimeoutMs?: number,
    private readonly imageSummaries?: Pick<
      ImageSummaryRepository,
      "listForProviderMessageIds"
    >,
    private readonly voiceTranscripts?: Pick<
      TranscriptRepository,
      "listForProviderMessageIds"
    >,
  ) {
    this.pool = createPostgresPool(databaseUrl, 5, queryTimeoutMs);
  }
  close() {
    return this.pool.end();
  }
  private eligible() {
    return `c.enabled AND c.deleted_at IS NULL AND ($3::boolean OR NOT m.is_from_me)
 AND m.content_redacted_at IS NULL
 AND (m.revision_state IN ('retracted','partial','unresolved') OR (m.body IS NOT NULL AND m.body<>'') OR m.link_preview_status='available' OR m.attachments<>'[]'::jsonb)`;
  }
  async snapshotForMessage(input: {
    provider: string;
    providerChatId: string;
    providerMessageId: string;
    settings: ContextRuntimeSettings;
    settingsVersion: number;
    compatibilityInitialized?: boolean;
  }): Promise<ConversationContextTrigger> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const chat = (
        await db.query<{ id: string }>(
          `SELECT id FROM chats WHERE provider=$1 AND provider_chat_id=$2 AND enabled AND deleted_at IS NULL FOR NO KEY UPDATE`,
          [input.provider, input.providerChatId],
        )
      ).rows[0];
      if (!chat) throw new Error("Context chat unavailable.");
      const boundary = (
        await db.query<{ message_index: string }>(
          `SELECT message_index::text FROM messages WHERE chat_id=$1 AND provider_message_id=$2`,
          [chat.id, input.providerMessageId],
        )
      ).rows[0];
      if (!boundary) throw new Error("Context trigger unavailable.");
      const trigger = boundary.message_index;
      const saved = (
        await db.query<{ snapshot: ConversationContextSnapshot }>(
          `SELECT snapshot FROM conversation_context_windows WHERE chat_id=$1 AND trigger_message_index=$2`,
          [chat.id, trigger],
        )
      ).rows[0];
      if (saved) {
        await db.query("COMMIT");
        return {
          triggerMessageIndex: trigger,
          contextSnapshot: saved.snapshot,
        };
      }
      const previous = (
        await db.query<{ snapshot: ConversationContextSnapshot }>(
          `SELECT snapshot FROM conversation_context_windows WHERE chat_id=$1 AND trigger_message_index<$2 ORDER BY trigger_message_index DESC LIMIT 1`,
          [chat.id, trigger],
        )
      ).rows[0]?.snapshot;
      const settings = {
        includeFromMe: input.settings.includeFromMe,
        baseMessageWindow: input.settings.baseMessageWindow,
        redundancyMessageWindow: input.settings.redundancyMessageWindow,
        characterLimit: input.settings.characterLimit,
      };
      const same =
        !input.compatibilityInitialized &&
        previous &&
        previous.settings.baseMessageWindow === settings.baseMessageWindow &&
        previous.settings.redundancyMessageWindow ===
          settings.redundancyMessageWindow &&
        previous.settings.includeFromMe === settings.includeFromMe;
      const after = same ? previous.afterMessageIndex : "0";
      const values = [chat.id, trigger, settings.includeFromMe, after];
      // A fresh window keeps min(count, base) rows, and OFFSET past the end
      // returns no row, so OFFSET base alone gives the same answer without
      // counting the whole history. A continued window starts from the
      // previous boundary, so its count stays small.
      const keep = same
        ? retainedWindowCount(
            Number(
              (
                await db.query<{ count: string }>(
                  `SELECT count(*)::text FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.chat_id=$1 AND m.message_index<$2 AND m.message_index>$4 AND ${this.eligible()}`,
                  values,
                )
              ).rows[0]?.count ?? 0,
            ),
            settings.baseMessageWindow,
            settings.redundancyMessageWindow,
          )
        : settings.baseMessageWindow;
      // Find the last omitted actual row, rather than treating index gaps as messages.
      // Backward scan of (chat_id, message_index) from the trigger, stopping at keep+1.
      const omitted = (
        await db.query<{ message_index: string }>(
          `SELECT m.message_index::text FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.chat_id=$1 AND m.message_index<$2 AND m.message_index>$4 AND ${this.eligible()} ORDER BY m.message_index DESC OFFSET $5 LIMIT 1`,
          [...values, keep],
        )
      ).rows[0];
      const snapshot: ConversationContextSnapshot = {
        contract: "raw-context-v1",
        chatId: chat.id,
        triggerMessageIndex: trigger,
        afterMessageIndex: omitted?.message_index ?? after,
        settings,
        settingsVersion: input.settingsVersion,
        compatibilityInitialized: input.compatibilityInitialized ?? false,
      };
      await db.query(
        `INSERT INTO conversation_context_windows(chat_id,trigger_message_index,snapshot) VALUES($1,$2,$3::jsonb)`,
        [chat.id, trigger, JSON.stringify(snapshot)],
      );
      await db.query("COMMIT");
      return { triggerMessageIndex: trigger, contextSnapshot: snapshot };
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    } finally {
      db.release();
    }
  }
  private async snapshotForBackground(
    input: ConversationContextLoadInput,
  ): Promise<ConversationContextSnapshot> {
    const row = (
      await this.pool.query<{
        chat_id: string;
        upper_index: string;
        snapshot: ConversationContextSnapshot | null;
      }>(
        `SELECT e.target_chat_id AS chat_id,COALESCE(e.trigger_event->'idle'->>'upperMessageIndex',e.trigger_event->'scheduled'->>'upperMessageIndex') AS upper_index,
        (SELECT snapshot FROM conversation_context_windows w WHERE w.chat_id=e.target_chat_id
         AND w.trigger_message_index<(COALESCE(e.trigger_event->'idle'->>'upperMessageIndex',e.trigger_event->'scheduled'->>'upperMessageIndex'))::bigint
         ORDER BY trigger_message_index DESC LIMIT 1) AS snapshot
       FROM workflow_executions e JOIN chats c ON c.id=e.target_chat_id
       WHERE e.id=$1 AND c.enabled AND c.deleted_at IS NULL AND e.trigger_event->>'schemaVersion' IN ('chat-idle-v1','scheduled-task-v2')`,
        [input.backgroundExecutionId],
      )
    ).rows[0];
    if (!row) throw new Error("Background context unavailable.");
    const snapshot = row.snapshot;
    const settings = snapshot?.settings ?? input.settings;
    const lower =
      snapshot?.afterMessageIndex ??
      (
        await this.pool.query<{ lower: string }>(
          `SELECT COALESCE(min(message_index)-1,0)::text AS lower FROM
       (SELECT message_index FROM messages
        WHERE chat_id=$1 AND message_index<$2
          AND ($3::boolean OR NOT is_from_me)
          AND content_redacted_at IS NULL
        ORDER BY message_index DESC LIMIT $4) m`,
          [
            row.chat_id,
            row.upper_index,
            settings.includeFromMe,
            settings.baseMessageWindow,
          ],
        )
      ).rows[0]?.lower ??
      "0";
    return {
      contract: "raw-context-v1",
      chatId: row.chat_id,
      triggerMessageIndex: row.upper_index,
      afterMessageIndex: lower,
      settings,
      settingsVersion: snapshot?.settingsVersion ?? input.settingsVersion,
      compatibilityInitialized: !snapshot,
    };
  }
  /**
   * Webhooks are delivered asynchronously, so a message sent just before the
   * trigger may be archived just after it. Only a message execution whose
   * history is not frozen yet waits, and only for the remainder of the grace
   * period measured from the trigger's archive time (database clock). Retries,
   * recovered runs, idle and scheduled runs never wait.
   */
  private async awaitOrderingGrace(
    input: ConversationContextLoadInput,
  ): Promise<number> {
    const delay = Math.min(Math.max(input.orderingDelayMs ?? 0, 0), 5_000);
    if (delay === 0 || !input.executionId || input.backgroundExecutionId)
      return 0;
    const remaining = (
      await this.pool.query<{ wait_ms: number }>(
        `SELECT GREATEST(0, $2::int - (EXTRACT(EPOCH FROM (clock_timestamp() - m.created_at)) * 1000)::int) AS wait_ms
         FROM workflow_executions e JOIN messages m ON m.id=e.source_message_id
         WHERE e.id=$1 AND e.history_boundary IS NOT NULL AND NOT (e.history_boundary ? 'upperIndex')`,
        [input.executionId, delay],
      )
    ).rows[0]?.wait_ms;
    const wait = Math.min(remaining ?? 0, delay);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    return wait;
  }

  async load(
    input: ConversationContextLoadInput,
  ): Promise<ConversationContextResult> {
    // Store the fallback before reading evidence so subsequent retries keep its boundary.
    let snapshot =
      input.contextSnapshot?.contract === "raw-context-v1" ||
      input.contextSnapshot?.contract === "raw-context-v2"
        ? input.contextSnapshot
        : input.backgroundExecutionId
          ? await this.snapshotForBackground(input)
          : (
              await this.snapshotForMessage({
                provider: input.provider,
                providerChatId: input.providerChatId,
                providerMessageId: input.beforeProviderMessageId,
                settings: input.settings,
                settingsVersion: input.settingsVersion,
                compatibilityInitialized: true,
              })
            ).contextSnapshot;
    const orderingWaitMs = await this.awaitOrderingGrace(input);
    const db = await this.pool.connect();
    // Read once per load; queries over many rows inline it instead of calling
    // execution_history_allows() per row. Only read after the freeze below.
    let history: ExecutionHistoryBoundary | undefined;
    const historyBoundary = async () =>
      (history ??= await readExecutionHistoryBoundary(db, input.executionId));
    try {
      // Freeze once at the first read, not when the webhook creates its trigger.
      // The short transaction also persists window membership before returning it.
      await db.query("BEGIN");
      if (input.executionId) {
        const boundary = input.backgroundExecutionId
          ? { upperIndex: snapshot.triggerMessageIndex }
          : (
              await db.query<{
                boundary: {
                  upperIndex?: string;
                  beforeSentAt?: string;
                  window?: ConversationContextSnapshot;
                } | null;
              }>("SELECT freeze_execution_history($1) AS boundary", [
                input.executionId,
              ])
            ).rows[0]?.boundary;
        if (boundary?.upperIndex) {
          await db.query(
            "SELECT id FROM workflow_executions WHERE id=$1 FOR UPDATE",
            [input.executionId],
          );
          const saved = (
            await db.query<{ window: ConversationContextSnapshot | null }>(
              "SELECT history_boundary->'window' AS window FROM workflow_executions WHERE id=$1",
              [input.executionId],
            )
          ).rows[0]?.window;
          if (saved) snapshot = saved;
          else {
            // Preserve the existing buffered-window budget, but choose its members
            // chronologically from the entire frozen range, including late arrivals.
            const values = [
              snapshot.chatId,
              snapshot.triggerMessageIndex,
              snapshot.settings.includeFromMe,
              snapshot.afterMessageIndex,
            ];
            const boundaryFilter = await historyBoundary();
            const counted = withExecutionHistory(values, boundaryFilter);
            const count = Number(
              (
                await db.query<{ n: string }>(
                  `SELECT count(*)::text AS n FROM messages m JOIN chats c ON c.id=m.chat_id
               WHERE m.chat_id=$1 AND m.message_index>$4 AND ${counted.sql}
               AND $2::bigint IS NOT NULL AND ${this.eligible()}`,
                  counted.values,
                )
              ).rows[0]?.n ?? 0,
            );
            const keep = retainedWindowCount(
              count,
              snapshot.settings.baseMessageWindow,
              snapshot.settings.redundancyMessageWindow,
            );
            const chosen = withExecutionHistory(
              [...values, keep],
              boundaryFilter,
            );
            const members = await db.query<{ id: string }>(
              `SELECT m.id FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.chat_id=$1
               AND ${chosen.sql} AND $2::bigint IS NOT NULL AND $4::bigint IS NOT NULL
               AND ${this.eligible()} ORDER BY m.sent_at DESC,m.message_index DESC LIMIT $5`,
              chosen.values,
            );
            snapshot = {
              ...snapshot,
              contract: "raw-context-v2",
              messageIds: members.rows.map((r) => r.id),
              historyUpperIndex: boundary.upperIndex,
              ...(boundary.beforeSentAt !== undefined
                ? { historyBeforeSentAt: boundary.beforeSentAt }
                : {}),
            };
            await db.query(
              "UPDATE workflow_executions SET history_boundary=jsonb_set(COALESCE(history_boundary,'{}'::jsonb),'{window}',$2::jsonb) WHERE id=$1",
              [input.executionId, JSON.stringify(snapshot)],
            );
          }
        }
      }
      const authorized = input.backgroundExecutionId
        ? await db.query(
            `SELECT 1 FROM workflow_executions e JOIN chats c ON c.id=e.target_chat_id WHERE e.id=$1 AND c.id=$2 AND c.enabled AND c.deleted_at IS NULL AND COALESCE(e.trigger_event->'idle'->>'upperMessageIndex',e.trigger_event->'scheduled'->>'upperMessageIndex')=$3`,
            [
              input.backgroundExecutionId,
              snapshot.chatId,
              snapshot.triggerMessageIndex,
            ],
          )
        : await db.query(
            `SELECT 1 FROM chats c JOIN messages m ON m.chat_id=c.id WHERE c.id=$1 AND c.provider=$2 AND c.provider_chat_id=$3 AND c.enabled AND c.deleted_at IS NULL AND m.provider_message_id=$4 AND m.message_index=$5`,
            [
              snapshot.chatId,
              input.provider,
              input.providerChatId,
              input.beforeProviderMessageId,
              snapshot.triggerMessageIndex,
            ],
          );
      if (!authorized.rowCount)
        throw new Error("Context authorization or trigger unavailable.");
      const values = [
        snapshot.chatId,
        snapshot.triggerMessageIndex,
        snapshot.settings.includeFromMe,
        snapshot.afterMessageIndex,
      ];
      const windowRows =
        snapshot.contract === "raw-context-v2"
          ? withExecutionHistory(
              [
                snapshot.chatId,
                snapshot.triggerMessageIndex,
                snapshot.settings.includeFromMe,
                snapshot.messageIds,
                input.executionId,
                snapshot.historyUpperIndex,
              ],
              await historyBoundary(),
            )
          : null;
      const rows = windowRows
        ? await db.query<MessageRow>(
            `SELECT m.revision_state,m.edited_at,execution_reply_preview(m.id,$5,0,$6,NOT chat_history_authorized(m.chat_id)) AS reply_to,
         m.message_index::text,m.provider_message_id,m.sender_id,m.sent_at,COALESCE(m.body,'') AS body,
         m.is_from_me,bot_message_author(m.id) AS author,m.attachments,m.link_preview_status,m.link_previews,m.link_preview_error_code
         FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.chat_id=$1 AND m.id=ANY($4::uuid[])
         AND $2::bigint IS NOT NULL AND ${windowRows.sql} AND ${this.eligible()}
         ORDER BY m.sent_at,m.message_index`,
            windowRows.values,
          )
        : await db.query<MessageRow>(
            `SELECT m.revision_state,m.edited_at,message_reply_preview(m.id,CASE WHEN chat_history_authorized(m.chat_id) THEN 0 ELSE $4 END,LEAST(m.message_index,$2)) AS reply_to,m.message_index::text,m.provider_message_id,m.sender_id,m.sent_at,COALESCE(m.body,'') AS body,m.is_from_me,bot_message_author(m.id) AS author,m.attachments,m.link_preview_status,m.link_previews,m.link_preview_error_code FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.chat_id=$1 AND m.message_index<$2 AND m.message_index>$4 AND ${this.eligible()} ORDER BY m.message_index`,
            values,
          );
      const windowEvicted =
        snapshot.contract === "raw-context-v2"
          ? await this.sentTimeEvictedRange(
              db,
              snapshot,
              await historyBoundary(),
            )
          : await this.evictedRange(db, values);
      await db.query("COMMIT");
      const raw = rows.rows.map(contextMessage);
      const images = await this.imageSummaries?.listForProviderMessageIds(
        raw.map((m) => m.providerMessageId),
      );
      const voices = await this.voiceTranscripts?.listForProviderMessageIds(
        raw.map((m) => m.providerMessageId),
      );
      const candidates = raw.map((m) => ({
        ...m,
        imageSummaries: images?.get(m.providerMessageId) ?? [],
        ...withVoiceTranscripts(voices?.get(m.providerMessageId)),
      }));
      const messages = fitContextMessages(
        candidates,
        snapshot.settings.characterLimit,
        input.timeZone,
      );
      const characters = messages.reduce(
        (n, m) => n + contextMessageCharacters(m, input.timeZone),
        0,
      );
      const reasons = [
        ...(windowEvicted ? ["window-evicted"] : []),
        ...(messages.length < candidates.length ? ["history-trimmed"] : []),
        ...(characters > snapshot.settings.characterLimit
          ? ["character-overflow"]
          : []),
      ];
      return {
        messages,
        contextSnapshot: snapshot,
        contextCharacters: characters,
        temporaryOverflowCharacters: Math.max(
          0,
          characters - snapshot.settings.characterLimit,
        ),
        truncatedMessageCount: candidates.length - messages.length,
        contextIncomplete: reasons.length > 0,
        historyCoverage: historyCoverage(candidates, messages, windowEvicted),
        contextIncompleteReasons: reasons,
        orderingWaitMs,
      };
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    } finally {
      db.release();
    }
  }
  private async sentTimeEvictedRange(
    db: PoolClient,
    snapshot: ConversationContextSnapshot,
    boundary: ExecutionHistoryBoundary,
  ): Promise<HistoryMessageRange | null> {
    // With a frozen boundary the predicate includes message_index<upperIndex,
    // so this is a bounded (chat_id, message_index) range scan.
    const evicted = withExecutionHistory(
      [
        snapshot.chatId,
        snapshot.triggerMessageIndex,
        snapshot.settings.includeFromMe,
        snapshot.messageIds,
      ],
      boundary,
    );
    const row = (
      await db.query<{
        count: string;
        first: string | null;
        last: string | null;
        earliest: Date | null;
        latest: Date | null;
      }>(
        `SELECT count(*)::text AS count,min(m.message_index)::text AS first,max(m.message_index)::text AS last,
       min(m.sent_at) AS earliest,max(m.sent_at) AS latest FROM messages m JOIN chats c ON c.id=m.chat_id
       WHERE m.chat_id=$1 AND $2::bigint IS NOT NULL AND ${this.eligible()}
       AND ${evicted.sql} AND NOT(m.id=ANY($4::uuid[]))`,
        evicted.values,
      )
    ).rows[0];
    return row?.first && row.last && row.earliest && row.latest
      ? {
          count: Number(row.count),
          firstMessageIndex: row.first,
          lastMessageIndex: row.last,
          earliestSentAt: row.earliest.toISOString(),
          latestSentAt: row.latest.toISOString(),
        }
      : null;
  }

  private async evictedRange(
    db: PoolClient,
    values: unknown[],
  ): Promise<HistoryMessageRange | null> {
    const row = (
      await db.query<{
        count: string;
        first: string | null;
        last: string | null;
        earliest: Date | null;
        latest: Date | null;
      }>(
        `SELECT count(*)::text,min(m.message_index)::text AS first,max(m.message_index)::text AS last,min(m.sent_at) AS earliest,max(m.sent_at) AS latest FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.chat_id=$1 AND m.message_index<$2 AND m.message_index<=$4 AND ${this.eligible()}`,
        values,
      )
    ).rows[0];
    return row?.first && row.last && row.earliest && row.latest
      ? {
          count: Number(row.count),
          firstMessageIndex: row.first,
          lastMessageIndex: row.last,
          earliestSentAt: row.earliest.toISOString(),
          latestSentAt: row.latest.toISOString(),
        }
      : null;
  }
}
