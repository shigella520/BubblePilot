import { randomUUID, createHash } from "node:crypto";
import type { Pool } from "pg";
import type { SettingsCipher } from "../shared/settings-cipher.js";
import type { ReplyGateway, DeliveryResult } from "../integrations/index.js";
import {
  claimOutboundDeliveryPart,
  expireOutboundPlanLeases,
  PeriodicRecoveryLoop,
  persistOutboundDeliveryResult,
  recoverPendingOutboundParts,
  type OutboundDeliveryPartRow,
} from "../shared/outbound-reply-delivery.js";
import type { MemeService } from "./meme-service.js";
import type { SelectedMeme } from "./meme-types.js";

export class MemeDeliveryService {
  private idleSendGuard?: (executionId: string) => Promise<string | null>;
  private readonly loop: PeriodicRecoveryLoop;

  setIdleSendGuard(guard: (executionId: string) => Promise<string | null>) {
    this.idleSendGuard = guard;
  }

  constructor(
    private readonly pool: Pool,
    private readonly library: MemeService,
    private readonly gateway: ReplyGateway,
    private readonly cipher: SettingsCipher,
  ) {
    this.loop = new PeriodicRecoveryLoop(() => this.recover());
  }

  async plan(input: {
    executionId: string;
    nodeId: string;
    chatId: string;
    text: string;
    meme: SelectedMeme;
  }) {
    const client = await this.pool.connect();
    const key = `${input.executionId}:${input.nodeId}`;
    const textHash = createHash("sha256").update(input.text).digest("hex");
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [key],
      );
      const existing = await client.query<{
        text_delivery_id: string | null;
        image_delivery_id: string;
        media_kind: string;
      }>(
        "SELECT text_delivery_id,image_delivery_id,media_kind FROM outbound_reply_plans WHERE execution_id=$1 AND node_id=$2",
        [input.executionId, input.nodeId],
      );
      if (existing.rows[0]) {
        const plan = existing.rows[0];
        if (plan.media_kind !== "meme" || !plan.text_delivery_id) {
          throw new Error("MEME_PLAN_CONFLICT");
        }
        await client.query("COMMIT");
        return {
          textId: plan.text_delivery_id,
          memeId: plan.image_delivery_id,
        };
      }
      const existingDelivery = await client.query<OutboundDeliveryPartRow>(
        "SELECT * FROM outbound_deliveries WHERE idempotency_key=$1",
        [key],
      );
      if (existingDelivery.rows[0]) throw new Error("MEME_PLAN_CONFLICT");

      const textId = randomUUID(),
        memeId = randomUUID(),
        planId = randomUUID();
      await client.query(
        "INSERT INTO outbound_deliveries(id,execution_id,node_id,idempotency_key,provider,provider_chat_id,body_hash,provider_temp_guid,status,kind) VALUES($1,$2,$3,$4,'bluebubbles',$5,$6,$7,'pending','text')",
        [
          textId,
          input.executionId,
          input.nodeId,
          key,
          input.chatId,
          textHash,
          randomUUID(),
        ],
      );
      await client.query(
        "INSERT INTO outbound_deliveries(id,execution_id,node_id,idempotency_key,provider,provider_chat_id,body_hash,provider_temp_guid,status,kind,meme_id,meme_name,file_hash,parent_delivery_id) VALUES($1,$2,$3,$4,'bluebubbles',$5,$6,$7,'pending','meme',$8,$9,$6,$10)",
        [
          memeId,
          input.executionId,
          input.nodeId,
          `${key}:meme`,
          input.chatId,
          input.meme.hash,
          randomUUID(),
          input.meme.id,
          input.meme.name,
          textId,
        ],
      );
      await client.query(
        `INSERT INTO outbound_reply_plans(id,execution_id,node_id,artifact_id,media_kind,media_optional,encrypted_text,text_delivery_id,image_delivery_id)
         VALUES($1,$2,$3,NULL,'meme',TRUE,$4,$5,$6)`,
        [
          planId,
          input.executionId,
          input.nodeId,
          this.cipher.encrypt(input.text),
          textId,
          memeId,
        ],
      );
      await client.query("COMMIT");
      return { textId, memeId };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async send(
    id: string,
    correlationId: string,
    retry = false,
  ): Promise<DeliveryResult> {
    const source = (
      await this.pool.query<{ execution_id: string; idle: boolean }>(
        "SELECT d.execution_id,e.trigger_event IS NOT NULL AS idle FROM outbound_deliveries d JOIN workflow_executions e ON e.id=d.execution_id WHERE d.id=$1",
        [id],
      )
    ).rows[0];
    if (source?.idle) {
      const reason = this.idleSendGuard
        ? await this.idleSendGuard(source.execution_id)
        : "idle-guard-unavailable";
      if (reason) {
        await this.pool.query(
          "UPDATE outbound_deliveries SET status='failed',retryable=false,error_code=$2,error_summary='主动发送条件已失效',updated_at=now() WHERE id=$1 AND status IN ('pending','failed')",
          [id, reason],
        );
        return {
          status: "failed",
          code: reason,
          summary: "主动发送条件已失效",
          retryable: false,
        };
      }
    }
    const part = await claimOutboundDeliveryPart(this.pool, id, retry);
    if (!part) {
      const row = (
        await this.pool.query<OutboundDeliveryPartRow>(
          "SELECT * FROM outbound_deliveries WHERE id=$1",
          [id],
        )
      ).rows[0];
      if (row?.status === "confirmed")
        return { status: "confirmed", providerMessageId: null };
      return {
        status: "unknown",
        code: "MEME_DELIVERY_NOT_SENDABLE",
        summary: "Delivery is not eligible for sending.",
      };
    }
    const idleFailure = async (): Promise<DeliveryResult | null> => {
      if (!source?.idle) return null;
      const reason = this.idleSendGuard
        ? await this.idleSendGuard(source.execution_id)
        : "idle-guard-unavailable";
      return reason
        ? {
            status: "failed",
            code: reason,
            summary: "主动发送条件已失效",
            retryable: false,
          }
        : null;
    };
    const started = Date.now();
    let result: DeliveryResult;
    try {
      if (part.kind === "text") {
        const plan = (
          await this.pool.query<{ encrypted_text: string | null }>(
            "SELECT encrypted_text FROM outbound_reply_plans WHERE text_delivery_id=$1 AND media_kind='meme'",
            [id],
          )
        ).rows[0];
        if (!plan?.encrypted_text) throw new Error("MISSING_PLAN");
        result =
          (await idleFailure()) ??
          (await this.gateway.sendReply({
            providerChatId: part.provider_chat_id,
            text: this.cipher.decrypt(plan.encrypted_text),
            replyToProviderMessageId: null,
            idempotencyKey: part.idempotency_key,
            providerTempGuid: part.provider_temp_guid,
            correlationId,
          }));
      } else {
        const asset = part.meme_id
          ? await this.library.repository.get(part.meme_id)
          : null;
        if (!asset?.enabled || asset.hash !== part.file_hash)
          result = {
            status: "failed",
            code: "MEME_ASSET_UNAVAILABLE",
            summary: "The selected meme is disabled or deleted.",
            retryable: false,
          };
        else if (!this.gateway.sendAttachment)
          result = {
            status: "failed",
            code: "MEME_GATEWAY_UNAVAILABLE",
            summary: "Attachment gateway unavailable.",
            retryable: true,
          };
        else {
          let bytes: Buffer | null = null;
          try {
            bytes = await this.library.files.read(asset.storageKey);
          } catch {
            /* Clearly no request has been sent. */
          }
          result =
            (await idleFailure()) ??
            (bytes
              ? await this.gateway.sendAttachment({
                  providerChatId: part.provider_chat_id,
                  providerTempGuid: part.provider_temp_guid,
                  idempotencyKey: part.idempotency_key,
                  correlationId,
                  filename: `meme.${asset.mimeType.split("/")[1]}`,
                  mimeType: asset.mimeType,
                  bytes,
                })
              : {
                  status: "failed",
                  code: "MEME_FILE_MISSING",
                  summary: "The meme file is unavailable.",
                  retryable: true,
                });
        }
      }
    } catch {
      result = {
        status: "unknown",
        code: "MEME_DELIVERY_RESULT_UNKNOWN",
        summary: "The delivery could not be confirmed.",
      };
    }
    return persistOutboundDeliveryResult(this.pool, {
      id,
      result,
      startedAt: started,
      leaseExpiredCode: "MEME_DELIVERY_LEASE_EXPIRED",
      leaseExpiredSummary:
        "Delivery lease expired; late response was isolated.",
    });
  }

  async deliver(
    input: Parameters<MemeDeliveryService["plan"]>[0],
    correlationId: string,
  ) {
    const plan = await this.plan(input);
    const text = await this.send(plan.textId, correlationId, true);
    if (text.status !== "confirmed") return { text, image: null, ...plan };
    let image: DeliveryResult;
    try {
      image = await this.send(plan.memeId, correlationId);
    } catch {
      image = {
        status: "unknown",
        code: "MEME_DELIVERY_STATE_UNAVAILABLE",
        summary: "Text confirmed; image delivery state requires verification.",
      };
    }
    return { text, image, ...plan };
  }

  async thumbnail(id: string) {
    const row = (
      await this.pool.query<{ storage_key: string }>(
        "SELECT a.storage_key FROM outbound_deliveries d JOIN meme_assets a ON a.id=d.meme_id WHERE d.id=$1 AND d.kind='meme'",
        [id],
      )
    ).rows[0];
    if (!row) return null;
    try {
      return await this.library.files.read(row.storage_key, true);
    } catch {
      return null;
    }
  }

  async list(executionId?: string) {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT id,execution_id AS "executionId",node_id AS "nodeId",meme_id AS "memeId",meme_name AS "memeName",(SELECT p.status FROM outbound_deliveries p WHERE p.id=outbound_deliveries.parent_delivery_id) AS "textStatus",kind,status,error_code AS "errorCode",error_summary AS "errorSummary",duration_ms AS "durationMs",retryable,closed_at AS "closedAt",provider_message_id AS "providerMessageId" FROM outbound_deliveries WHERE kind='meme' AND ($1::uuid IS NULL OR execution_id=$1) AND ($1::uuid IS NOT NULL OR (closed_at IS NULL AND status IN ('failed','unknown') AND EXISTS(SELECT 1 FROM outbound_deliveries p WHERE p.id=outbound_deliveries.parent_delivery_id AND p.status='confirmed') AND EXISTS(SELECT 1 FROM workflow_executions e WHERE e.id=outbound_deliveries.execution_id AND (e.status<>'closed' OR e.startup_closure IS NOT NULL)))) ORDER BY created_at DESC LIMIT 100`,
      [executionId ?? null],
    );
    return result.rows;
  }

  async retry(id: string, correlationId: string) {
    const part = (
      await this.pool.query<OutboundDeliveryPartRow>(
        "SELECT * FROM outbound_deliveries WHERE id=$1 AND kind='meme' AND status='failed' AND retryable AND closed_at IS NULL",
        [id],
      )
    ).rows[0];
    if (!part) return null;
    return this.send(id, correlationId, true);
  }

  async close(id: string) {
    return (
      (
        await this.pool.query(
          "UPDATE outbound_deliveries SET closed_at=now(),updated_at=now() WHERE id=$1 AND kind='meme' AND status IN ('failed','unknown') AND closed_at IS NULL",
          [id],
        )
      ).rowCount === 1
    );
  }

  async recover() {
    await expireOutboundPlanLeases(
      this.pool,
      "meme",
      "MEME_SEND_INTERRUPTED",
      "Interrupted delivery requires manual confirmation.",
    );
    await recoverPendingOutboundParts(this.pool, "meme", (partId) =>
      this.send(partId, randomUUID()),
    );
  }

  start() {
    this.loop.start();
  }

  async stop() {
    await this.loop.stop();
  }
}
