import { randomUUID, createHash } from "node:crypto";
import type { Pool } from "pg";
import type { SettingsCipher } from "../shared/settings-cipher.js";
import type { ReplyGateway, DeliveryResult } from "../integrations/index.js";
import {
  claimOutboundDeliveryPart,
  expireOutboundPlanLeases,
  isOutboundDeliveryLeaseValid,
  PeriodicRecoveryLoop,
  persistOutboundDeliveryResult,
  recoverPendingOutboundParts,
  type OutboundDeliveryPartRow,
  type OutboundReplyPlanRow,
} from "../shared/outbound-reply-delivery.js";
import { GeneratedImageError, type GeneratedImageRef } from "./image-policy.js";
import type { GeneratedImageStore, ImageArtifact } from "./image-store.js";

export class GeneratedImageDelivery {
  private readonly loop: PeriodicRecoveryLoop;

  constructor(
    private readonly pool: Pool,
    readonly store: GeneratedImageStore,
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
    image: GeneratedImageRef;
  }) {
    const client = await this.pool.connect();
    const key = `${input.executionId}:${input.nodeId}`;
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [key],
      );
      const existing = (
        await client.query<OutboundReplyPlanRow>(
          "SELECT * FROM outbound_reply_plans WHERE execution_id=$1 AND node_id=$2",
          [input.executionId, input.nodeId],
        )
      ).rows[0];
      if (existing) {
        await client.query("COMMIT");
        return existing;
      }
      const asset = (
        await client.query<ImageArtifact>(
          "SELECT * FROM generated_image_artifacts WHERE id=$1 FOR UPDATE",
          [input.image.id],
        )
      ).rows[0];
      if (
        !asset ||
        asset.execution_id !== input.executionId ||
        input.image.executionId !== input.executionId ||
        asset.sha256 !== input.image.sha256 ||
        asset.provider_chat_id !== input.chatId ||
        asset.state !== "ready" ||
        asset.expires_at.getTime() <= Date.now()
      )
        throw new GeneratedImageError("GENERATED_IMAGE_UNAVAILABLE");
      const execution = await client.query(
        "SELECT id FROM workflow_executions WHERE id=$1 AND status='running' AND source_message_id IS NOT NULL",
        [input.executionId],
      );
      if (!execution.rowCount)
        throw new GeneratedImageError("IMAGE_EXECUTION_CLOSED");
      const textId = input.text.trim() ? randomUUID() : null,
        imageId = randomUUID(),
        planId = randomUUID();
      if (textId)
        await client.query(
          `INSERT INTO outbound_deliveries(id,execution_id,node_id,idempotency_key,provider,provider_chat_id,body_hash,provider_temp_guid,status,kind) VALUES($1,$2,$3,$4,'bluebubbles',$5,$6,$7,'pending','text')`,
          [
            textId,
            input.executionId,
            input.nodeId,
            key,
            input.chatId,
            createHash("sha256").update(input.text).digest("hex"),
            randomUUID(),
          ],
        );
      await client.query(
        `INSERT INTO outbound_deliveries(id,execution_id,node_id,idempotency_key,provider,provider_chat_id,body_hash,provider_temp_guid,status,kind,generated_image_id,file_hash,parent_delivery_id) VALUES($1,$2,$3,$4,'bluebubbles',$5,$6,$7,'pending','generated_image',$8,$6,$9)`,
        [
          imageId,
          input.executionId,
          input.nodeId,
          `${key}:generated-image`,
          input.chatId,
          asset.sha256,
          randomUUID(),
          asset.id,
          textId,
        ],
      );
      const plan = (
        await client.query<OutboundReplyPlanRow>(
          `INSERT INTO outbound_reply_plans(id,execution_id,node_id,artifact_id,media_kind,media_optional,encrypted_text,text_delivery_id,image_delivery_id)
           VALUES($1,$2,$3,$4,'generated_image',FALSE,$5,$6,$7) RETURNING *`,
          [
            planId,
            input.executionId,
            input.nodeId,
            asset.id,
            textId ? this.cipher.encrypt(input.text) : null,
            textId,
            imageId,
          ],
        )
      ).rows[0]!;
      await client.query(
        "UPDATE generated_image_artifacts SET state='bound' WHERE id=$1",
        [asset.id],
      );
      await client.query("COMMIT");
      return plan;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private result(part: OutboundDeliveryPartRow | undefined): DeliveryResult {
    if (part?.status === "confirmed")
      return {
        status: "confirmed",
        providerMessageId: part.provider_message_id,
      };
    if (part?.status === "failed")
      return {
        status: "failed",
        code: part.error_code ?? "IMAGE_SEND_FAILED",
        summary: part.error_summary ?? "Attachment reply failed.",
        retryable: !!part.retryable && !part.closed_at,
      };
    return {
      status: "unknown",
      code: "IMAGE_DELIVERY_NOT_SENDABLE",
      summary: "Delivery requires verification; do not resend.",
    };
  }

  async send(
    id: string,
    correlationId: string,
    retry = false,
  ): Promise<DeliveryResult> {
    const client = await this.pool.connect();
    let part: OutboundDeliveryPartRow | undefined;
    let plan: OutboundReplyPlanRow | undefined;
    try {
      await client.query("BEGIN");
      plan = (
        await client.query<OutboundReplyPlanRow>(
          "SELECT * FROM outbound_reply_plans WHERE (text_delivery_id=$1 OR image_delivery_id=$1) AND media_kind='generated_image'",
          [id],
        )
      ).rows[0];
      if (!plan?.artifact_id)
        throw new GeneratedImageError("IMAGE_PLAN_MISSING");
      const asset = (
        await client.query<ImageArtifact>(
          "SELECT * FROM generated_image_artifacts WHERE id=$1 FOR UPDATE",
          [plan.artifact_id],
        )
      ).rows[0];
      if (asset?.state === "bound" && asset.expires_at.getTime() > Date.now())
        part = await claimOutboundDeliveryPart(client, id, retry);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (!part)
      return this.result(
        (
          await this.pool.query<OutboundDeliveryPartRow>(
            "SELECT * FROM outbound_deliveries WHERE id=$1",
            [id],
          )
        ).rows[0],
      );
    const started = Date.now();
    let result: DeliveryResult;
    let dispatched = false;
    const checkLease = async () => {
      if (!(await isOutboundDeliveryLeaseValid(this.pool, id)))
        throw new GeneratedImageError("IMAGE_EXECUTION_CLOSED");
    };
    try {
      if (part.kind === "text") {
        if (!plan.encrypted_text)
          throw new GeneratedImageError("IMAGE_PLAN_MISSING");
        const text = this.cipher.decrypt(plan.encrypted_text);
        await checkLease();
        dispatched = true;
        result = await this.gateway.sendReply({
          providerChatId: part.provider_chat_id,
          providerTempGuid: part.provider_temp_guid,
          idempotencyKey: part.idempotency_key,
          correlationId,
          text,
          replyToProviderMessageId: null,
        });
      } else {
        const { bytes, row } = await this.store.read(
          plan.artifact_id,
          part.execution_id,
        );
        if (!this.gateway.sendAttachment)
          throw new GeneratedImageError("IMAGE_GATEWAY_UNAVAILABLE");
        await checkLease();
        dispatched = true;
        result = await this.gateway.sendAttachment({
          providerChatId: part.provider_chat_id,
          providerTempGuid: part.provider_temp_guid,
          idempotencyKey: part.idempotency_key,
          correlationId,
          filename: row.filename,
          mimeType: row.mime_type,
          bytes,
        });
      }
    } catch (error) {
      result = dispatched
        ? {
            status: "unknown",
            code: "IMAGE_DELIVERY_RESULT_UNKNOWN",
            summary: "The attachment reply receipt could not be confirmed.",
          }
        : {
            status: "failed",
            code:
              error instanceof GeneratedImageError
                ? error.code
                : "GENERATED_IMAGE_UNAVAILABLE",
            summary: "The attachment reply could not be prepared for sending.",
            retryable: false,
          };
    }
    return persistOutboundDeliveryResult(this.pool, {
      id,
      result,
      startedAt: started,
      leaseExpiredCode: "IMAGE_DELIVERY_LEASE_EXPIRED",
      leaseExpiredSummary:
        "The delivery lease expired; late result was isolated.",
    });
  }

  async deliver(
    input: Parameters<GeneratedImageDelivery["plan"]>[0],
    correlationId: string,
  ) {
    const plan = await this.plan(input);
    const text = plan.text_delivery_id
      ? await this.send(plan.text_delivery_id, correlationId, true)
      : null;
    const image =
      !text || text.status === "confirmed"
        ? await this.send(plan.image_delivery_id, correlationId, true)
        : null;
    return {
      planId: plan.id,
      textDeliveryId: plan.text_delivery_id,
      imageDeliveryId: plan.image_delivery_id,
      text,
      image,
    };
  }

  async recover() {
    await expireOutboundPlanLeases(
      this.pool,
      "generated_image",
      "IMAGE_SEND_INTERRUPTED",
      "Interrupted attachment reply requires verification.",
    );
    await this.store.cleanup();
    await recoverPendingOutboundParts(this.pool, "generated_image", (partId) =>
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
