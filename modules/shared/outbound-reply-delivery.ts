import type { Pool, PoolClient } from "pg";

export type OutboundReplyMediaKind = "meme" | "generated_image";

export type OutboundPartResult =
  | { status: "confirmed"; providerMessageId: string | null }
  | { status: "failed"; code: string; summary: string; retryable: boolean }
  | { status: "unknown"; code: string; summary: string };

export interface OutboundDeliveryPartRow {
  id: string;
  execution_id: string;
  kind: "text" | "meme" | "generated_image";
  status: "pending" | "sending" | "confirmed" | "failed" | "unknown";
  provider_message_id: string | null;
  provider_chat_id: string;
  provider_temp_guid: string;
  idempotency_key: string;
  meme_id: string | null;
  file_hash: string | null;
  parent_delivery_id: string | null;
  error_code: string | null;
  error_summary: string | null;
  retryable: boolean | null;
  closed_at: Date | null;
}

export interface OutboundReplyPlanRow {
  id: string;
  execution_id: string;
  node_id: string;
  artifact_id: string | null;
  media_kind: OutboundReplyMediaKind;
  media_optional: boolean;
  encrypted_text: string | null;
  text_delivery_id: string | null;
  image_delivery_id: string;
}

type Queryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;

/**
 * Shared lease, persistence, and recovery primitives for composite outbound
 * replies backed by `outbound_reply_plans` + `outbound_deliveries`.
 */
export async function claimOutboundDeliveryPart(
  db: Queryable,
  id: string,
  retry: boolean,
): Promise<OutboundDeliveryPartRow | undefined> {
  return (
    await db.query<OutboundDeliveryPartRow>(
      `UPDATE outbound_deliveries d
       SET status='sending',
           attempt_count=attempt_count+1,
           send_lease_until=now()+interval '5 minutes',
           updated_at=now()
       WHERE id=$1
         AND closed_at IS NULL
         AND EXISTS(
           SELECT 1 FROM workflow_executions e
           WHERE e.id=d.execution_id AND e.status<>'closed'
         )
         AND (status='pending' OR ($2 AND status='failed' AND retryable))
         AND (
           parent_delivery_id IS NULL
           OR EXISTS(
             SELECT 1 FROM outbound_deliveries parent
             WHERE parent.id=d.parent_delivery_id AND parent.status='confirmed'
           )
         )
       RETURNING *`,
      [id, retry],
    )
  ).rows[0];
}

export async function isOutboundDeliveryLeaseValid(
  pool: Pool,
  id: string,
): Promise<boolean> {
  const valid = await pool.query(
    `SELECT d.id
     FROM outbound_deliveries d
     JOIN workflow_executions e ON e.id=d.execution_id
     WHERE d.id=$1
       AND d.status='sending'
       AND d.closed_at IS NULL
       AND d.send_lease_until>now()
       AND e.status<>'closed'`,
    [id],
  );
  return valid.rowCount === 1;
}

export const DUPLICATE_RECEIPT_GUID_CODE = "BLUEBUBBLES_DUPLICATE_RECEIPT_GUID";
export const DUPLICATE_RECEIPT_GUID_SUMMARY =
  "Gateway returned a duplicate provider_message_id already assigned to another delivery; receipt GUID discarded to protect attribution.";

export async function persistOutboundDeliveryResult(
  pool: Pool,
  input: {
    id: string;
    result: OutboundPartResult;
    startedAt: number;
    leaseExpiredCode: string;
    leaseExpiredSummary: string;
  },
): Promise<OutboundPartResult> {
  const { id, result, startedAt, leaseExpiredCode, leaseExpiredSummary } =
    input;
  const durationMs = Date.now() - startedAt;
  if (result.status === "confirmed" && result.providerMessageId !== null) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const locked = (
        await db.query<{ provider: string; provider_chat_id: string }>(
          `SELECT provider, provider_chat_id
           FROM outbound_deliveries
           WHERE id=$1
             AND status='sending'
             AND closed_at IS NULL
             AND send_lease_until>now()
           FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!locked) {
        await db.query("COMMIT");
        return {
          status: "unknown",
          code: leaseExpiredCode,
          summary: leaseExpiredSummary,
        };
      }
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        [
          `outbound-receipt:${locked.provider}:${locked.provider_chat_id}`,
          result.providerMessageId,
        ],
      );
      const duplicate = await db.query(
        `SELECT 1 FROM outbound_deliveries
         WHERE id<>$1
           AND provider=$2
           AND provider_chat_id=$3
           AND provider_message_id=$4
         LIMIT 1`,
        [
          id,
          locked.provider,
          locked.provider_chat_id,
          result.providerMessageId,
        ],
      );
      const duplicateFound = (duplicate.rowCount ?? 0) > 0;
      await db.query(
        `UPDATE outbound_deliveries
         SET status='confirmed',
             provider_message_id=$2,
             error_code=$3,
             error_summary=$4,
             retryable=false,
             duration_ms=$5,
             confirmed_at=now(),
             updated_at=now(),
             send_lease_until=NULL
         WHERE id=$1`,
        [
          id,
          duplicateFound ? null : result.providerMessageId,
          duplicateFound ? DUPLICATE_RECEIPT_GUID_CODE : null,
          duplicateFound ? DUPLICATE_RECEIPT_GUID_SUMMARY : null,
          durationMs,
        ],
      );
      await db.query("COMMIT");
      return duplicateFound
        ? { status: "confirmed", providerMessageId: null }
        : result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }
  // Never let a response arriving after recovery or manual closure overwrite evidence.
  const persisted = await pool.query(
    `UPDATE outbound_deliveries
     SET status=$2,
         provider_message_id=$3,
         error_code=$4,
         error_summary=$5,
         retryable=$6,
         duration_ms=$7,
         confirmed_at=CASE WHEN $2='confirmed' THEN now() ELSE NULL END,
         updated_at=now(),
         send_lease_until=NULL
     WHERE id=$1
       AND status='sending'
       AND closed_at IS NULL
       AND send_lease_until>now()`,
    [
      id,
      result.status,
      result.status === "confirmed" ? result.providerMessageId : null,
      result.status === "confirmed" ? null : result.code,
      result.status === "confirmed" ? null : result.summary,
      result.status === "failed" ? result.retryable : false,
      durationMs,
    ],
  );
  return persisted.rowCount === 1
    ? result
    : {
        status: "unknown",
        code: leaseExpiredCode,
        summary: leaseExpiredSummary,
      };
}

export async function expireOutboundPlanLeases(
  pool: Pool,
  mediaKind: OutboundReplyMediaKind,
  errorCode: string,
  errorSummary: string,
): Promise<void> {
  await pool.query(
    `UPDATE outbound_deliveries
     SET status='unknown',
         retryable=false,
         error_code=$2,
         error_summary=$3,
         updated_at=now(),
         send_lease_until=NULL
     WHERE status='sending'
       AND send_lease_until<now()
       AND id IN (
         SELECT image_delivery_id FROM outbound_reply_plans WHERE media_kind=$1
         UNION
         SELECT text_delivery_id FROM outbound_reply_plans
         WHERE media_kind=$1 AND text_delivery_id IS NOT NULL
       )`,
    [mediaKind, errorCode, errorSummary],
  );
}

export async function recoverPendingOutboundParts(
  pool: Pool,
  mediaKind: OutboundReplyMediaKind,
  sendPart: (id: string) => Promise<unknown>,
  limit = 10,
): Promise<void> {
  // Recover parent-less (text or attachment-only) parts first so dependent
  // child parts whose parent just confirmed can complete in the same tick.
  const roots = await pool.query<{ id: string }>(
    `SELECT d.id
     FROM outbound_deliveries d
     JOIN outbound_reply_plans p
       ON d.id=p.image_delivery_id OR d.id=p.text_delivery_id
     JOIN workflow_executions e ON e.id=d.execution_id
     WHERE p.media_kind=$1
       AND d.parent_delivery_id IS NULL
       AND d.status='pending'
       AND d.closed_at IS NULL
       AND e.status<>'closed'
       AND d.created_at<now()-interval '30 seconds'
     ORDER BY d.created_at
     LIMIT $2`,
    [mediaKind, limit],
  );
  for (const row of roots.rows) await sendPart(row.id);

  const children = await pool.query<{ id: string }>(
    `SELECT d.id
     FROM outbound_deliveries d
     JOIN outbound_reply_plans p ON d.id=p.image_delivery_id
     JOIN outbound_deliveries parent ON parent.id=d.parent_delivery_id
     JOIN workflow_executions e ON e.id=d.execution_id
     WHERE p.media_kind=$1
       AND d.status='pending'
       AND d.closed_at IS NULL
       AND parent.status='confirmed'
       AND e.status<>'closed'
       AND d.created_at<now()-interval '30 seconds'
     ORDER BY d.created_at
     LIMIT $2`,
    [mediaKind, limit],
  );
  for (const row of children.rows) await sendPart(row.id);
}

export class PeriodicRecoveryLoop {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private stopped = true;

  constructor(
    private readonly runTick: () => Promise<void>,
    private readonly intervalMs = 10_000,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const tick = () => {
      if (this.stopped) return;
      this.active = this.runTick()
        .catch(() => undefined)
        .finally(() => {
          this.active = undefined;
          if (!this.stopped) this.timer = setTimeout(tick, this.intervalMs);
        });
    };
    tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.active;
  }
}
