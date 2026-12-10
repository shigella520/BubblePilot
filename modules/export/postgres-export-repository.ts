import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import type { Pool } from "pg";

import { chatDisplayNameSql, type ReplyPreview, type RevisionState } from "../archive/index.js";
import {
  beforeKeysetCursor,
  createKysely,
  type Database,
} from "../shared/kysely.js";
import {
  areAllMigrationsApplied,
  createPostgresPool,
} from "../shared/postgres-pool.js";

import type { DataExportRepository } from "./export-repository.js";
import type {
  DataExportContent,
  DataExportExecution,
  DataExportJob,
  DataExportJobStatus,
  DataExportMessage,
  DataExportMutationResult,
  DataExportOwner,
  DataExportPreviewResult,
  DataExportReadResult,
  DataExportScope,
} from "./export-types.js";

type ExportJobRow = Selectable<Database["data_export_jobs"]>;

function jobStatus(row: ExportJobRow, now: Date): DataExportJobStatus {
  if (row.status === "revoked") return "revoked";
  return row.expires_at.getTime() <= now.getTime()
    ? "expired"
    : (row.status as DataExportJobStatus);
}

function jobView(row: ExportJobRow, now: Date): DataExportJob {
  const types: DataExportScope["types"] = [
    ...(row.include_messages ? (["messages"] as const) : []),
    ...(row.include_executions ? (["executions"] as const) : []),
  ];
  return {
    id: row.id,
    scope: {
      chatId: row.chat_id,
      sentFrom: row.sent_from.toISOString(),
      sentTo: row.sent_to.toISOString(),
      types,
    },
    snapshotAt: row.snapshot_at.toISOString(),
    messageCount: row.message_count,
    executionCount: row.execution_count,
    recordCount: row.message_count + row.execution_count,
    estimatedBytes: Number(row.estimated_bytes),
    status: jobStatus(row, now),
    expiresAt: row.expires_at.toISOString(),
    confirmedAt: row.confirmed_at?.toISOString() ?? null,
    downloadedAt: row.downloaded_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresDataExportRepository implements DataExportRepository {
  private readonly pool: Pool;
  private readonly db: Kysely<Database>;

  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    this.pool = createPostgresPool(databaseUrl, 5, queryTimeoutMs);
    this.db = createKysely(this.pool);
  }

  async createPreview(input: {
    id: string;
    owner: DataExportOwner;
    scope: DataExportScope;
    snapshotAt: Date;
    expiresAt: Date;
    maxRecords: number;
    maxEstimatedBytes: number;
  }): Promise<DataExportPreviewResult> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock_shared(hashtext('bubblepilot-message-content'))`.execute(
        trx,
      );
      const chat = await trx
        .selectFrom("chats")
        .select("id")
        .where("id", "=", input.scope.chatId)
        .where("enabled", "=", true)
        .executeTakeFirst();
      if (chat === undefined) {
        return { status: "scope-unavailable" };
      }

      const includeMessages = input.scope.types.includes("messages");
      const includeExecutions = input.scope.types.includes("executions");
      const messageStats = includeMessages
        ? await this.messageCount(trx, input.scope, input.snapshotAt)
        : { recordCount: 0, estimatedBytes: 0 };
      const executionStats = includeExecutions
        ? await this.executionCount(trx, input.scope, input.snapshotAt)
        : { recordCount: 0, estimatedBytes: 0 };
      const recordCount = messageStats.recordCount + executionStats.recordCount;
      const estimatedBytes =
        messageStats.estimatedBytes + executionStats.estimatedBytes;
      if (
        recordCount > input.maxRecords ||
        estimatedBytes > input.maxEstimatedBytes
      ) {
        return { status: "too-large", recordCount, estimatedBytes };
      }

      const row = await trx
        .insertInto("data_export_jobs")
        .values({
          id: input.id,
          actor_type: input.owner.actorType,
          actor_session_id: input.owner.actorSessionId,
          chat_id: input.scope.chatId,
          sent_from: input.scope.sentFrom,
          sent_to: input.scope.sentTo,
          include_messages: includeMessages,
          include_executions: includeExecutions,
          snapshot_at: input.snapshotAt,
          message_count: messageStats.recordCount,
          execution_count: executionStats.recordCount,
          estimated_bytes: estimatedBytes,
          status: "awaiting-confirmation",
          expires_at: input.expiresAt,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return { status: "ok", value: jobView(row, input.snapshotAt) };
    });
  }

  async listJobs(
    owner: DataExportOwner,
    now: Date,
    options: {
      limit: number;
      cursor: { timestamp: Date; id: string } | null;
    },
  ): Promise<readonly DataExportJob[]> {
    let query = this.db
      .selectFrom("data_export_jobs")
      .selectAll()
      .where("actor_type", "=", owner.actorType)
      .where(
        sql<boolean>`actor_session_id IS NOT DISTINCT FROM ${owner.actorSessionId}`,
      )
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(options.limit);

    if (options.cursor !== null) {
      query = query.where(
        beforeKeysetCursor("created_at", "id", options.cursor),
      );
    }

    const rows = await query.execute();
    return rows.map((row) => jobView(row, now));
  }

  async confirmJob(input: {
    id: string;
    owner: DataExportOwner;
    expectedRecordCount: number;
    expectedSnapshotAt: Date;
    now: Date;
    expiresAt: Date;
  }): Promise<DataExportMutationResult> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock_shared(hashtext('bubblepilot-message-content'))`.execute(
        trx,
      );
      const selected = await this.selectOwnedForUpdate(
        trx,
        input.id,
        input.owner,
      );
      if (selected === null) return { status: "not-found" };
      const view = jobView(selected, input.now);
      if (view.status === "expired") return { status: "expired" };
      if (view.status !== "awaiting-confirmation") {
        return {
          status: "conflict",
          reason: "The export is no longer awaiting confirmation.",
        };
      }
      if (
        view.recordCount !== input.expectedRecordCount ||
        selected.snapshot_at.getTime() !== input.expectedSnapshotAt.getTime()
      ) {
        return {
          status: "conflict",
          reason: "The export preview changed; create a new preview.",
        };
      }
      const row = await trx
        .updateTable("data_export_jobs")
        .set({
          status: "ready",
          confirmed_at: input.now,
          expires_at: input.expiresAt,
        })
        .where("id", "=", input.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return { status: "ok", value: jobView(row, input.now) };
    });
  }

  async revokeJob(input: {
    id: string;
    owner: DataExportOwner;
    now: Date;
  }): Promise<DataExportMutationResult> {
    return this.db.transaction().execute(async (trx) => {
      const selected = await this.selectOwnedForUpdate(
        trx,
        input.id,
        input.owner,
      );
      if (selected === null) return { status: "not-found" };
      const view = jobView(selected, input.now);
      if (view.status === "expired") return { status: "expired" };
      if (view.status === "revoked") return { status: "ok", value: view };
      const row = await trx
        .updateTable("data_export_jobs")
        .set({ status: "revoked", revoked_at: input.now })
        .where("id", "=", input.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return { status: "ok", value: jobView(row, input.now) };
    });
  }

  async readJob(input: {
    id: string;
    owner: DataExportOwner;
    now: Date;
  }): Promise<DataExportReadResult> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock_shared(hashtext('bubblepilot-message-content'))`.execute(
        trx,
      );
      const row = await this.selectOwnedForUpdate(trx, input.id, input.owner);
      if (row === null) return { status: "not-found" };
      const job = jobView(row, input.now);
      if (job.status === "expired") return { status: "expired" };
      if (job.status !== "ready") return { status: "not-ready" };

      const chat = await trx
        .selectFrom("chats")
        .select("id")
        .where("id", "=", job.scope.chatId)
        .where("enabled", "=", true)
        .executeTakeFirst();
      if (chat === undefined) return { status: "scope-unavailable" };

      const content = await this.readContent(trx, job);
      if (
        content.messages.length !== job.messageCount ||
        content.executions.length !== job.executionCount
      ) {
        return { status: "conflict" };
      }
      await trx
        .updateTable("data_export_jobs")
        .set({ downloaded_at: sql`COALESCE(downloaded_at, ${input.now})` })
        .where("id", "=", job.id)
        .execute();
      return {
        status: "ok",
        job: {
          ...job,
          downloadedAt: job.downloadedAt ?? input.now.toISOString(),
        },
        content,
      };
    });
  }

  async isReady(): Promise<boolean> {
    return areAllMigrationsApplied(this.pool);
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }

  private async messageCount(
    trx: Transaction<Database>,
    scope: DataExportScope,
    snapshotAt: Date,
  ): Promise<{ recordCount: number; estimatedBytes: number }> {
    const row = await trx
      .selectFrom("messages as m")
      .innerJoin("chats as c", "c.id", "m.chat_id")
      .select([
        sql<string>`COUNT(*)::bigint`.as("record_count"),
        sql<string>`COALESCE(SUM(
          OCTET_LENGTH(COALESCE(m.body, ''))
          + OCTET_LENGTH(m.attachments::text)
          + OCTET_LENGTH(m.link_previews::text) + 512
        ), 0)::bigint`.as("estimated_bytes"),
      ])
      .where("c.id", "=", scope.chatId)
      .where("c.enabled", "=", true)
      .where("m.sent_at", ">=", new Date(scope.sentFrom))
      .where("m.sent_at", "<=", new Date(scope.sentTo))
      .where("m.created_at", "<=", snapshotAt)
      .executeTakeFirst();
    return {
      recordCount: Number(row?.record_count ?? 0),
      estimatedBytes: Number(row?.estimated_bytes ?? 0),
    };
  }

  private async executionCount(
    trx: Transaction<Database>,
    scope: DataExportScope,
    snapshotAt: Date,
  ): Promise<{ recordCount: number; estimatedBytes: number }> {
    const row = await trx
      .selectFrom("workflow_executions as e")
      .innerJoin("messages as m", "m.id", "e.source_message_id")
      .innerJoin("chats as c", "c.id", "m.chat_id")
      .select([
        sql<string>`COUNT(*)::bigint`.as("record_count"),
        sql<string>`(COUNT(*) * 1024)::bigint`.as("estimated_bytes"),
      ])
      .where("c.id", "=", scope.chatId)
      .where("c.enabled", "=", true)
      .where("m.sent_at", ">=", new Date(scope.sentFrom))
      .where("m.sent_at", "<=", new Date(scope.sentTo))
      .where("m.created_at", "<=", snapshotAt)
      .where("e.created_at", "<=", snapshotAt)
      .executeTakeFirst();
    return {
      recordCount: Number(row?.record_count ?? 0),
      estimatedBytes: Number(row?.estimated_bytes ?? 0),
    };
  }

  private async selectOwnedForUpdate(
    trx: Transaction<Database>,
    id: string,
    owner: DataExportOwner,
  ): Promise<ExportJobRow | null> {
    const row = await trx
      .selectFrom("data_export_jobs")
      .selectAll()
      .where("id", "=", id)
      .where("actor_type", "=", owner.actorType)
      .where(
        sql<boolean>`actor_session_id IS NOT DISTINCT FROM ${owner.actorSessionId}`,
      )
      .forUpdate()
      .executeTakeFirst();
    return row ?? null;
  }

  private async readContent(
    trx: Transaction<Database>,
    job: DataExportJob,
  ): Promise<DataExportContent> {
    const messages: DataExportMessage[] = job.scope.types.includes("messages")
      ? (
          await trx
            .selectFrom("messages as m")
            .innerJoin("chats as c", "c.id", "m.chat_id")
            .select([
              "m.id",
              "m.provider_message_id",
              "m.chat_id",
              "c.provider_chat_id",
              sql<string | null>`${sql.raw(chatDisplayNameSql("c"))}`.as(
                "chat_display_name",
              ),
              "m.sender_id",
              "m.sent_at",
              "m.body",
              "m.content_type",
              "m.is_from_me",
              "m.attachments",
              "m.revision_state",
              "m.edited_at",
              sql<ReplyPreview | null>`message_reply_preview(m.id,0,m.message_index)`.as(
                "reply_to",
              ),
              "m.link_preview_status",
              "m.link_previews",
              "m.link_preview_error_code",
              "m.content_redacted_at",
              "m.created_at",
            ])
            .where("c.id", "=", job.scope.chatId)
            .where("c.enabled", "=", true)
            .where("m.sent_at", ">=", new Date(job.scope.sentFrom))
            .where("m.sent_at", "<=", new Date(job.scope.sentTo))
            .where("m.created_at", "<=", new Date(job.snapshotAt))
            .orderBy("m.sent_at", "asc")
            .orderBy("m.id", "asc")
            .execute()
        ).map((row) => ({
          revisionState: row.revision_state as RevisionState,
          editedAt: row.edited_at?.toISOString() ?? null,
          ...(row.reply_to ? { replyTo: row.reply_to } : {}),
          id: row.id,
          providerMessageId: row.provider_message_id,
          chatId: row.chat_id,
          providerChatId: row.provider_chat_id,
          chatDisplayName: row.chat_display_name,
          senderId: row.sender_id,
          sentAt: row.sent_at.toISOString(),
          body: row.body,
          contentType: row.content_type,
          isFromMe: row.is_from_me,
          attachments: Array.isArray(row.attachments) ? row.attachments : [],
          linkPreview: {
            status: row.link_preview_status,
            errorCode: row.link_preview_error_code,
            items: Array.isArray(row.link_previews) ? row.link_previews : [],
          },
          contentRedactedAt: row.content_redacted_at?.toISOString() ?? null,
          createdAt: row.created_at.toISOString(),
        }))
      : [];

    const executions: DataExportExecution[] = job.scope.types.includes(
      "executions",
    )
      ? (
          await trx
            .selectFrom("workflow_executions as e")
            .innerJoin("messages as m", "m.id", "e.source_message_id")
            .innerJoin("chats as c", "c.id", "m.chat_id")
            .innerJoin("bot_triggers as t", "t.id", "e.trigger_id")
            .innerJoin(
              "workflow_versions as v",
              "v.id",
              "e.workflow_version_id",
            )
            .innerJoin("workflows as w", "w.id", "v.workflow_id")
            .select([
              "e.id",
              "e.source_message_id",
              "e.trigger_id",
              "t.name as trigger_name",
              "w.id as workflow_id",
              "w.name as workflow_name",
              "v.version as workflow_version",
              "e.correlation_id",
              "e.status",
              "e.current_node_id",
              "e.error_code",
              "e.next_retry_at",
              "e.started_at",
              "e.completed_at",
              "e.created_at",
            ])
            .where("c.id", "=", job.scope.chatId)
            .where("c.enabled", "=", true)
            .where("m.sent_at", ">=", new Date(job.scope.sentFrom))
            .where("m.sent_at", "<=", new Date(job.scope.sentTo))
            .where("m.created_at", "<=", new Date(job.snapshotAt))
            .where("e.created_at", "<=", new Date(job.snapshotAt))
            .orderBy("e.created_at", "asc")
            .orderBy("e.id", "asc")
            .execute()
        ).map((row) => ({
          id: row.id,
          sourceMessageId: row.source_message_id!,
          triggerId: row.trigger_id,
          triggerName: row.trigger_name,
          workflowId: row.workflow_id,
          workflowName: row.workflow_name,
          workflowVersion: row.workflow_version,
          correlationId: row.correlation_id,
          status: row.status,
          currentNodeId: row.current_node_id,
          errorCode: row.error_code,
          nextRetryAt: row.next_retry_at?.toISOString() ?? null,
          startedAt: row.started_at?.toISOString() ?? null,
          completedAt: row.completed_at?.toISOString() ?? null,
          createdAt: row.created_at.toISOString(),
        }))
      : [];

    return { messages, executions };
  }
}
