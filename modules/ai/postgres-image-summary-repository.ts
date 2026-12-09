import { randomUUID } from "node:crypto";

import { sql, type Kysely, type Transaction } from "kysely";
import type { Pool } from "pg";

import {
  linkPreviewItemSchema,
  type LinkPreviewItem,
  type MessageAttachment,
} from "../ingestion/index.js";
import { sha256 } from "../shared/canonical-json.js";
import { createKysely, type Database } from "../shared/kysely.js";
import { createPostgresPool } from "../shared/postgres-pool.js";

import type { ImageSummaryRepository } from "./image-summary-repository.js";
import type {
  ImageSummaryCompletion,
  ImageSummaryContentInput,
  ImageSummaryJob,
  ImageSummarySource,
  ImageSummaryStatus,
  MessageImageSummary,
} from "./image-summary-types.js";

interface SummaryRow {
  id: string;
  chat_id: string;
  content_lease_token: string | null;
  lease_expires_at: Date;
  result_origin: "model" | "cache" | null;
  reused_at: Date | null;
  provider_attempt_count: string;
  message_id: string;
  provider_message_id: string;
  source_type: "attachment" | "link-preview";
  source_key: string;
  attachment_ref: string;
  image_content_hash: string | null;
  summary: string | null;
  status: ImageSummaryStatus;
  provider_name: string | null;
  model: string | null;
  contract_version: string;
  attempt_count: number;
  error_code: string | null;
  duration_ms: number | null;
  generated_at: Date | null;
  attachments: unknown;
  link_previews: unknown;
}

function attachments(value: unknown): readonly MessageAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== "object") return [];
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

function linkPreviews(value: unknown): readonly LinkPreviewItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = linkPreviewItemSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

function sourceFor(row: {
  source_type: string;
  source_key: string;
  attachment_ref: string;
  attachments: unknown;
  link_previews: unknown;
}): ImageSummarySource | null {
  if (row.source_type === "attachment") {
    const attachment = attachments(row.attachments).find(
      (item) => item.providerAttachmentId === row.source_key,
    );
    return attachment === undefined
      ? null
      : {
          sourceType: "attachment",
          sourceKey: row.source_key,
          attachmentRef: row.attachment_ref,
          attachment,
        };
  }
  const preview = linkPreviews(row.link_previews).find(
    (item) => item.imageUrl === row.source_key,
  );
  return preview === undefined
    ? null
    : {
        sourceType: "link-preview",
        sourceKey: row.source_key,
        attachmentRef: row.attachment_ref,
        preview,
      };
}

function summaryView(row: {
  id: string;
  result_origin: string | null;
  reused_at: Date | null;
  provider_attempt_count: string;
  attachment_ref: string;
  source_type: string;
  source_key: string;
  image_content_hash: string | null;
  summary: string | null;
  status: string;
  provider_name: string | null;
  model: string | null;
  contract_version: string;
  attempt_count: number;
  error_code: string | null;
  duration_ms: number | null;
  generated_at: Date | null;
}): MessageImageSummary {
  const status = row.status as ImageSummaryStatus;
  return {
    operationId: row.id,
    resultOrigin:
      status === "succeeded"
        ? ((row.result_origin ?? "legacy") as NonNullable<
            MessageImageSummary["resultOrigin"]
          >)
        : null,
    reusedAt: row.reused_at?.toISOString() ?? null,
    providerAttemptCount: Number(row.provider_attempt_count ?? 0),
    attachmentRef: row.attachment_ref,
    sourceType: row.source_type as MessageImageSummary["sourceType"],
    sourceKeyHash: sha256(row.source_key),
    imageContentHash: row.image_content_hash,
    status,
    summary: row.summary,
    providerName: row.provider_name,
    model: row.model,
    contractVersion: row.contract_version,
    attemptCount: row.attempt_count,
    errorCode: row.error_code,
    durationMs: row.duration_ms,
    generatedAt: row.generated_at?.toISOString() ?? null,
  };
}

function selectSummaries(db: Kysely<Database>) {
  return db
    .selectFrom("message_image_summaries as summary")
    .innerJoin("messages as message", "message.id", "summary.message_id")
    .select([
      "summary.id",
      "summary.message_id",
      "message.provider_message_id",
      "summary.source_type",
      "summary.source_key",
      "summary.attachment_ref",
      "summary.image_content_hash",
      "summary.summary",
      "summary.status",
      "summary.provider_name",
      "summary.model",
      "summary.contract_version",
      "summary.attempt_count",
      "summary.error_code",
      "summary.duration_ms",
      "summary.generated_at",
      "summary.result_origin",
      "summary.reused_at",
      sql<string>`(SELECT count(*) FROM ai_provider_attempts a WHERE a.background_operation_id = summary.id AND a.purpose = 'image-summary')::text`.as(
        "provider_attempt_count",
      ),
      "message.attachments",
      "message.link_previews",
    ]);
}

export class PostgresImageSummaryRepository implements ImageSummaryRepository {
  private readonly pool: Pool;
  private readonly db: Kysely<Database>;

  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    this.pool = createPostgresPool(databaseUrl, 4, queryTimeoutMs);
    this.db = createKysely(this.pool);
  }

  async enqueue(
    messageId: string,
    source: ImageSummarySource,
  ): Promise<boolean> {
    const result = await sql`
      INSERT INTO message_image_summaries (
        id, message_id, source_type, source_key, attachment_ref, status
      ) SELECT ${randomUUID()}, ${messageId}, ${source.sourceType}, ${source.sourceKey}, ${source.attachmentRef}, 'pending'
      FROM messages m
      WHERE m.id = ${messageId} AND m.revision_number = 0 AND m.content_redacted_at IS NULL
      ON CONFLICT (message_id, source_type, source_key) DO NOTHING
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0) === 1;
  }

  async claimNext(input: {
    leaseOwner: string;
    leaseMs: number;
    maxAttempts: number;
  }): Promise<ImageSummaryJob | null> {
    // Separate autocommit cleanup avoids locking leases before message rows.
    await this.db
      .deleteFrom("image_summary_content_leases")
      .where("expires_at", "<=", sql<Date>`clock_timestamp()`)
      .execute();

    await this.db.transaction().execute(async (trx) => {
      await sql`
        WITH expired AS MATERIALIZED (
          SELECT s.id FROM message_image_summaries s JOIN messages m ON m.id = s.message_id
          WHERE s.status = 'processing' AND s.lease_expires_at <= clock_timestamp()
          ORDER BY m.id, s.id LIMIT 100 FOR UPDATE OF m SKIP LOCKED
        ) UPDATE message_image_summaries s
        SET status = CASE WHEN attempt_count >= ${input.maxAttempts} THEN 'failed' ELSE 'pending' END,
            error_code = 'IMAGE_SUMMARY_LEASE_EXPIRED', lease_owner = NULL, content_lease_token = NULL,
            lease_expires_at = NULL, next_attempt_at = clock_timestamp(), updated_at = clock_timestamp()
        FROM expired
        WHERE s.id = expired.id AND s.status = 'processing' AND s.lease_expires_at <= clock_timestamp()
      `.execute(trx);
    });

    return this.db.transaction().execute(async (trx) => {
      const claimed = await sql<SummaryRow>`
        WITH candidate AS (
          SELECT s.id FROM message_image_summaries s JOIN messages m ON m.id = s.message_id
          WHERE s.status = 'pending' AND s.next_attempt_at <= clock_timestamp()
            AND s.attempt_count < ${input.maxAttempts}
          ORDER BY s.next_attempt_at, s.created_at, s.id
          LIMIT 1 FOR UPDATE OF m SKIP LOCKED
        ), claimed AS (
          UPDATE message_image_summaries summary
          SET status = 'processing', attempt_count = attempt_count + 1,
              lease_owner = ${input.leaseOwner},
              lease_expires_at = NOW() + (${input.leaseMs} * INTERVAL '1 millisecond'),
              updated_at = NOW()
          FROM candidate WHERE summary.id = candidate.id
          RETURNING summary.*
        )
        SELECT claimed.id, claimed.message_id, message.provider_message_id,
               claimed.source_type, claimed.source_key, claimed.attachment_ref,
               claimed.image_content_hash, claimed.summary, claimed.status,
               claimed.provider_name, claimed.model, claimed.contract_version,
               claimed.attempt_count, claimed.error_code, claimed.duration_ms,
               claimed.generated_at, message.attachments, message.link_previews
        FROM claimed
        INNER JOIN messages message ON message.id = claimed.message_id
      `.execute(trx);
      const row = claimed.rows[0];
      if (row === undefined) return null;
      const source = sourceFor(row);
      if (source === null) {
        await trx
          .updateTable("message_image_summaries")
          .set({
            status: sql`CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id = ${row.message_id} AND content_redacted_at IS NOT NULL) THEN 'redacted' ELSE 'unavailable' END`,
            error_code: "IMAGE_SUMMARY_SOURCE_UNAVAILABLE",
            lease_owner: null,
            lease_expires_at: null,
            updated_at: sql`NOW()`,
          })
          .where("id", "=", row.id)
          .where("lease_owner", "=", input.leaseOwner)
          .execute();
        return null;
      }
      return {
        id: row.id,
        messageId: row.message_id,
        providerMessageId: row.provider_message_id,
        attemptCount: row.attempt_count,
        ...source,
      };
    });
  }

  /** All writes lock messages before summaries, matching revision/retention. */
  private async withLockedJob<T>(
    input: { jobId: string; leaseOwner: string },
    unavailable: T,
    action: (trx: Transaction<Database>, row: SummaryRow) => Promise<T>,
    additionalMessageIds: readonly string[] = [],
  ): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT id FROM messages
        WHERE id IN (SELECT message_id FROM message_image_summaries WHERE id = ${input.jobId})
           OR id = ANY(${additionalMessageIds}::uuid[])
        ORDER BY id FOR UPDATE`.execute(trx);
      const found = await sql<SummaryRow>`
        SELECT s.*, m.chat_id, m.attachments, m.link_previews
        FROM message_image_summaries s
        JOIN messages m ON m.id = s.message_id
        WHERE s.id = ${input.jobId} AND s.status = 'processing' AND s.lease_owner = ${input.leaseOwner}
          AND s.lease_expires_at > clock_timestamp() AND m.revision_number = 0
          AND m.revision_state = 'active' AND m.content_redacted_at IS NULL
        FOR UPDATE OF s
      `.execute(trx);
      const row = found.rows[0];
      return row && sourceFor(row) !== null ? action(trx, row) : unavailable;
    });
  }

  private async ownsContent(
    trx: Transaction<Database>,
    row: SummaryRow,
    input: ImageSummaryContentInput & { contentLeaseToken: string },
  ): Promise<boolean> {
    if (row.content_lease_token !== input.contentLeaseToken) return false;
    const found = await trx
      .selectFrom("image_summary_content_leases")
      .select("job_id")
      .where("chat_id", "=", row.chat_id)
      .where("image_content_hash", "=", input.imageContentHash)
      .where("strategy_fingerprint", "=", input.strategyFingerprint)
      .where("job_id", "=", input.jobId)
      .where("token", "=", input.contentLeaseToken)
      .where("expires_at", ">", sql<Date>`clock_timestamp()`)
      .forUpdate()
      .executeTakeFirst();
    return found !== undefined;
  }

  async reuse(
    input: ImageSummaryContentInput & {
      durationMs: number;
      contentLeaseToken?: string;
    },
  ): Promise<boolean> {
    const source = (
      await sql<{ id: string; message_id: string }>`
        SELECT s.id, s.message_id FROM message_image_summaries s
        JOIN messages m ON m.id = s.message_id
        JOIN message_image_summaries target ON target.id = ${input.jobId}
        JOIN messages target_message ON target_message.id = target.message_id
        WHERE m.chat_id = target_message.chat_id AND s.id <> target.id
          AND s.image_content_hash = ${input.imageContentHash}
          AND s.strategy_fingerprint = ${input.strategyFingerprint}
          AND s.status = 'succeeded' AND length(s.summary) > 0
          AND m.revision_number = 0 AND m.revision_state = 'active' AND m.content_redacted_at IS NULL
        ORDER BY s.generated_at DESC, s.id LIMIT 1
      `.execute(this.db)
    ).rows[0];
    if (!source) return false;
    return this.withLockedJob(
      input,
      false,
      async (trx, row) => {
        if (
          input.contentLeaseToken !== undefined &&
          !(await this.ownsContent(trx, row, {
            ...input,
            contentLeaseToken: input.contentLeaseToken,
          }))
        ) {
          return false;
        }
        // Source and target messages are locked in UUID order before either summary.
        const result = await sql`
          UPDATE message_image_summaries target
          SET status = 'succeeded', image_content_hash = source.image_content_hash,
              strategy_fingerprint = source.strategy_fingerprint, summary = source.summary,
              provider_id = source.provider_id, provider_name = source.provider_name, model = source.model,
              contract_version = source.contract_version, generated_at = source.generated_at,
              result_origin = 'cache', reused_from_id = source.id, reused_at = clock_timestamp(),
              duration_ms = ${input.durationMs}, error_code = NULL, lease_owner = NULL, lease_expires_at = NULL,
              content_lease_token = NULL, updated_at = clock_timestamp()
          FROM message_image_summaries source JOIN messages m ON m.id = source.message_id
          WHERE target.id = ${input.jobId} AND source.id = ${source.id} AND m.chat_id = ${row.chat_id}
            AND source.status = 'succeeded' AND length(source.summary) > 0
            AND source.image_content_hash = ${input.imageContentHash}
            AND source.strategy_fingerprint = ${input.strategyFingerprint}
            AND m.revision_number = 0 AND m.revision_state = 'active' AND m.content_redacted_at IS NULL
            AND target.lease_expires_at > clock_timestamp()
        `.execute(trx);
        return Number(result.numAffectedRows ?? 0) === 1;
      },
      [source.message_id],
    );
  }

  async acquireContentLease(
    input: ImageSummaryContentInput,
  ): Promise<
    | { status: "acquired"; token: string }
    | { status: "waiting" }
    | { status: "invalid" }
  > {
    return this.withLockedJob<
      | { status: "acquired"; token: string }
      | { status: "waiting" }
      | { status: "invalid" }
    >(input, { status: "invalid" }, async (trx, row) => {
      const token = randomUUID();
      const acquired = await trx
        .insertInto("image_summary_content_leases")
        .values({
          chat_id: row.chat_id,
          image_content_hash: input.imageContentHash,
          strategy_fingerprint: input.strategyFingerprint,
          job_id: input.jobId,
          token,
          expires_at: row.lease_expires_at,
        })
        .onConflict((oc) =>
          oc
            .columns(["chat_id", "image_content_hash", "strategy_fingerprint"])
            .doUpdateSet({
              job_id: (eb) => eb.ref("excluded.job_id"),
              token: (eb) => eb.ref("excluded.token"),
              expires_at: (eb) => eb.ref("excluded.expires_at"),
            })
            .where(
              "image_summary_content_leases.expires_at",
              "<=",
              sql<Date>`clock_timestamp()`,
            ),
        )
        .returning("token")
        .executeTakeFirst();
      await trx
        .updateTable("message_image_summaries")
        .set({
          image_content_hash: input.imageContentHash,
          content_lease_token: acquired !== undefined ? token : null,
          updated_at: sql`clock_timestamp()`,
        })
        .where("id", "=", input.jobId)
        .execute();
      return acquired !== undefined
        ? { status: "acquired", token }
        : { status: "waiting" };
    });
  }

  async releaseContentLease(input: {
    jobId: string;
    token: string;
  }): Promise<void> {
    await this.db
      .deleteFrom("image_summary_content_leases")
      .where("job_id", "=", input.jobId)
      .where("token", "=", input.token)
      .execute();
  }

  canGenerate(
    input: ImageSummaryContentInput & { contentLeaseToken: string },
  ): Promise<boolean> {
    return this.withLockedJob(input, false, (trx, row) =>
      this.ownsContent(trx, row, input),
    );
  }

  deferForContent(input: {
    jobId: string;
    leaseOwner: string;
  }): Promise<boolean> {
    return this.withLockedJob(input, false, async (trx) => {
      const result = await trx
        .updateTable("message_image_summaries")
        .set({
          status: "pending",
          attempt_count: sql`GREATEST(0, attempt_count - 1)`,
          content_wait_count: sql`content_wait_count + 1`,
          next_attempt_at: sql`clock_timestamp() + interval '5 seconds'`,
          lease_owner: null,
          lease_expires_at: null,
          content_lease_token: null,
          error_code: null,
          updated_at: sql`clock_timestamp()`,
        })
        .where("id", "=", input.jobId)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n;
    });
  }

  complete(input: ImageSummaryCompletion): Promise<boolean> {
    return this.withLockedJob(input, false, async (trx, row) => {
      if (!(await this.ownsContent(trx, row, input))) return false;
      const result = await trx
        .updateTable("message_image_summaries")
        .set({
          status: "succeeded",
          image_content_hash: input.imageContentHash,
          summary: input.summary,
          provider_id: input.providerId,
          provider_name: input.providerName,
          model: input.model,
          duration_ms: input.durationMs,
          strategy_fingerprint: input.strategyFingerprint,
          result_origin: "model",
          reused_from_id: null,
          reused_at: null,
          error_code: null,
          lease_owner: null,
          lease_expires_at: null,
          content_lease_token: null,
          generated_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where("id", "=", input.jobId)
        .where("lease_owner", "=", input.leaseOwner)
        .where("lease_expires_at", ">", sql<Date>`clock_timestamp()`)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n;
    });
  }

  renewLease(input: {
    jobId: string;
    leaseOwner: string;
    leaseMs: number;
  }): Promise<boolean> {
    return this.withLockedJob(input, false, async (trx, row) => {
      if (row.content_lease_token !== null) {
        const renewed = await trx
          .updateTable("image_summary_content_leases")
          .set({
            expires_at: sql`clock_timestamp() + (${input.leaseMs} * interval '1 millisecond')`,
          })
          .where("job_id", "=", input.jobId)
          .where("token", "=", row.content_lease_token)
          .where("expires_at", ">", sql<Date>`clock_timestamp()`)
          .executeTakeFirst();
        if (renewed.numUpdatedRows !== 1n) return false;
      }
      await trx
        .updateTable("message_image_summaries")
        .set({
          lease_expires_at: sql`clock_timestamp() + (${input.leaseMs} * interval '1 millisecond')`,
          updated_at: sql`clock_timestamp()`,
        })
        .where("id", "=", input.jobId)
        .execute();
      return true;
    });
  }

  fail(input: {
    jobId: string;
    leaseOwner: string;
    status: "pending" | "failed" | "unavailable";
    errorCode: string;
    durationMs: number;
    nextAttemptAt: Date;
  }): Promise<boolean> {
    return this.withLockedJob(input, false, async (trx) => {
      const result = await trx
        .updateTable("message_image_summaries")
        .set({
          status: input.status,
          error_code: input.errorCode,
          duration_ms: input.durationMs,
          next_attempt_at: input.nextAttemptAt,
          lease_owner: null,
          lease_expires_at: null,
          content_lease_token: null,
          updated_at: sql`clock_timestamp()`,
        })
        .where("id", "=", input.jobId)
        .where("lease_owner", "=", input.leaseOwner)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n;
    });
  }

  async listForMessageIds(
    messageIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly MessageImageSummary[]>> {
    if (messageIds.length === 0) return new Map();
    const rows = await selectSummaries(this.db)
      .where("summary.message_id", "in", messageIds)
      .orderBy("summary.message_id", "asc")
      .orderBy("summary.created_at", "asc")
      .orderBy("summary.id", "asc")
      .execute();
    const grouped = new Map<string, MessageImageSummary[]>();
    for (const row of rows) {
      const current = grouped.get(row.message_id) ?? [];
      current.push(summaryView(row));
      grouped.set(row.message_id, current);
    }
    return grouped;
  }

  async listForProviderMessageIds(
    providerMessageIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly MessageImageSummary[]>> {
    if (providerMessageIds.length === 0) return new Map();
    const rows = await selectSummaries(this.db)
      .where("message.provider_message_id", "in", providerMessageIds)
      .orderBy("message.provider_message_id", "asc")
      .orderBy("summary.created_at", "asc")
      .orderBy("summary.id", "asc")
      .execute();
    const grouped = new Map<string, MessageImageSummary[]>();
    for (const row of rows) {
      const current = grouped.get(row.provider_message_id) ?? [];
      current.push(summaryView(row));
      grouped.set(row.provider_message_id, current);
    }
    return grouped;
  }

  async isReady(): Promise<boolean> {
    const row = await this.db
      .selectFrom("schema_migrations")
      .select("name")
      .where("name", "=", "0076_image_summary_reuse.sql")
      .executeTakeFirst();
    return row !== undefined;
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }
}
