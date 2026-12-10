import { z } from "zod";
import { maxReplyCharacters } from "../ai/index.js";
import type { GeneratedImageDelivery } from "../generated-images/index.js";
import type { ReplyGateway } from "../integrations/index.js";
import type { MemeDeliveryService } from "../memes/index.js";
import { sha256 } from "../shared/canonical-json.js";
import { waitForReplyOrder } from "./execution-lane.js";
import {
  BaseNodeHandler,
  contextText,
  renderContextTemplate,
  resolveInput,
  type NodeExecutionContext,
  type NodeHandlerResult,
  type NodeRetryPolicy,
} from "./node-handler-base.js";
import type { WorkflowNode } from "./workflow-definition.js";
import { WorkflowExecutionError } from "./workflow-errors.js";
import { isScheduledTaskEvent } from "./workflow-event.js";
import type { WorkflowRepository } from "./workflow-repository.js";

function renderReplyTemplate(
  template: string,
  context: NodeExecutionContext,
): string {
  const rendered = renderContextTemplate(template, context);
  if (rendered.length === 0 || rendered.length > maxReplyCharacters) {
    throw new WorkflowExecutionError(
      "INVALID_REPLY_OUTPUT",
      `The rendered reply is empty or exceeds the ${maxReplyCharacters} character safety limit.`,
      false,
    );
  }
  return rendered;
}

export class ReplyNodeHandler extends BaseNodeHandler {
  readonly type = "reply" as const;

  constructor(
    private readonly repository: WorkflowRepository,
    private readonly gateway: ReplyGateway,
    private readonly memeDelivery?: MemeDeliveryService,
    private readonly imageDelivery?: GeneratedImageDelivery,
  ) {
    super();
  }

  override retryPolicy(node: WorkflowNode): NodeRetryPolicy {
    this.assertType(node, this.type);
    return node.config.retry;
  }

  override failureTarget(node: WorkflowNode): string | null {
    this.assertType(node, this.type);
    return node.onFailure ?? null;
  }

  async execute(
    node: WorkflowNode,
    context: NodeExecutionContext,
  ): Promise<NodeHandlerResult> {
    this.assertType(node, this.type);
    // Keep replies in arrival order within the chat lane: wait (at most
    // 30 s, once per execution) for earlier requests to finish first.
    const replyOrderWaitMs = await waitForReplyOrder();
    const result = await this.deliver(node, context);
    return replyOrderWaitMs > 0
      ? {
          ...result,
          outputSummary: { ...result.outputSummary, replyOrderWaitMs },
        }
      : result;
  }

  private async deliver(
    node: WorkflowNode,
    context: NodeExecutionContext,
  ): Promise<NodeHandlerResult> {
    this.assertType(node, this.type);
    if (context.envelope.message === null) {
      const reason = context.beforeIdleSend
        ? await context.beforeIdleSend()
        : "idle-guard-unavailable";
      if (reason)
        return {
          status: "skipped",
          nextNodeId: null,
          completionStatus: "skipped",
          outputSummary: { reason },
        };
    }
    const generated = resolveInput(node, "generatedImage", context);
    if (generated !== undefined && generated !== null) {
      if (
        !this.imageDelivery ||
        node.config.replyToSourceMessage ||
        resolveInput(node, "meme", context)
      )
        throw new WorkflowExecutionError(
          "REPLY_MEDIA_CONFLICT",
          "回复附件与表情或引用回复配置冲突。",
          false,
        );
      const image = z
        .object({
          id: z.string().uuid(),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          executionId: z.string().uuid(),
        })
        .strict()
        .parse(generated);
      const input = resolveInput(node, "text", context);
      const text = renderContextTemplate(
        input === undefined ? node.config.text : contextText(input),
        context,
      );
      if (text.length > maxReplyCharacters)
        throw new WorkflowExecutionError(
          "REPLY_TOO_LONG",
          "Reply exceeds the safety limit.",
          false,
        );
      const sent = await this.imageDelivery.deliver(
        {
          executionId: context.executionId,
          nodeId: node.id,
          chatId: context.envelope.chat.providerChatId,
          text,
          image,
        },
        context.correlationId,
      );
      const failed =
        sent.text && sent.text.status !== "confirmed" ? sent.text : sent.image;
      const summary = {
        planId: sent.planId,
        textDeliveryId: sent.textDeliveryId,
        imageDeliveryId: sent.imageDeliveryId,
        textStatus: sent.text?.status ?? null,
        imageStatus: sent.image?.status ?? null,
        generatedImage: image,
      };
      if (!failed || failed.status !== "confirmed")
        throw new WorkflowExecutionError(
          failed?.code ?? "IMAGE_DELIVERY_NOT_SENT",
          failed?.summary ?? "图片尚未发送。",
          failed?.status === "failed" && failed.retryable,
          failed?.status === "unknown",
          undefined,
          summary,
        );
      return {
        status: "succeeded",
        nextNodeId: node.onSuccess,
        outputSummary: summary,
        outputs: { delivery: summary },
      };
    }
    const inputText = resolveInput(node, "text", context);
    const text = renderReplyTemplate(
      inputText === undefined ? node.config.text : contextText(inputText),
      context,
    );
    // Shared message workflows may wire memes; scheduled reminders stay text-only
    // and must pass the scheduled-send fence below.
    const selected = isScheduledTaskEvent(context.envelope)
      ? null
      : resolveInput(node, "meme", context);
    if (selected !== undefined && selected !== null) {
      const meme = z
        .object({
          id: z.string().uuid(),
          name: z.string(),
          hash: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .parse(selected);
      if (!this.memeDelivery || node.config.replyToSourceMessage)
        throw new WorkflowExecutionError(
          "MEME_SEND_UNAVAILABLE",
          "Meme reply is unavailable.",
          false,
        );
      const sent = await this.memeDelivery.deliver(
        {
          executionId: context.executionId,
          nodeId: node.id,
          chatId: context.envelope.chat.providerChatId,
          text,
          meme,
        },
        context.correlationId,
      );
      if (sent.text.status !== "confirmed")
        throw new WorkflowExecutionError(
          sent.text.code,
          sent.text.summary,
          sent.text.status === "failed" && sent.text.retryable,
          sent.text.status === "unknown",
        );
      const summary = {
        deliveryId: sent.textId,
        deliveryStatus: "confirmed",
        memeDeliveryId: sent.memeId,
        memeDeliveryStatus: sent.image?.status,
        selectedMeme: meme,
      };
      return {
        status: "succeeded",
        nextNodeId: node.onSuccess,
        outputSummary: summary,
        outputs: { delivery: summary },
      };
    }
    const idempotencyKey = `${context.executionId}:${node.id}`;
    const claimed = await this.repository.claimDelivery({
      executionId: context.executionId,
      nodeId: node.id,
      idempotencyKey,
      providerChatId: context.envelope.chat.providerChatId,
      replyToProviderMessageId: node.config.replyToSourceMessage
        ? (context.envelope.message?.providerMessageId ?? null)
        : null,
      bodyHash: sha256(text),
    });

    if (claimed.delivery.status === "confirmed") {
      const summary = {
        deliveryId: claimed.delivery.id,
        deliveryStatus: "confirmed",
        deduplicated: true,
      };
      return {
        status: "succeeded",
        nextNodeId: node.onSuccess,
        outputSummary: summary,
        outputs: { delivery: summary },
      };
    }
    if (
      !claimed.created &&
      ["pending", "sending", "unknown"].includes(claimed.delivery.status)
    ) {
      throw new WorkflowExecutionError(
        "REPLY_RESULT_UNKNOWN",
        "The reply may already have been sent and requires manual confirmation.",
        false,
        true,
      );
    }
    if (
      claimed.delivery.status === "failed" &&
      claimed.delivery.retryable === false
    ) {
      throw new WorkflowExecutionError(
        claimed.delivery.errorCode ?? "REPLY_REJECTED",
        claimed.delivery.errorSummary ?? "The reply was rejected.",
        false,
      );
    }

    if (context.envelope.message === null) {
      const reason = context.beforeIdleSend
        ? await context.beforeIdleSend()
        : "idle-guard-unavailable";
      if (reason) {
        await this.repository.failDelivery(claimed.delivery.id, "failed", {
          code: reason,
          summary: "主动发送条件已失效",
          retryable: false,
        });
        return {
          status: "skipped",
          nextNodeId: null,
          completionStatus: "skipped",
          outputSummary: { reason },
        };
      }
    }
    if (isScheduledTaskEvent(context.envelope)) {
      const reason = context.commitScheduledSend
        ? await context.commitScheduledSend(claimed.delivery.id)
        : "task-send-guard-unavailable";
      if (reason) {
        await this.repository.failDelivery(claimed.delivery.id, "failed", {
          code: reason,
          summary: "定时任务发送条件失效",
          retryable: false,
        });
        return {
          status: "skipped",
          nextNodeId: null,
          completionStatus: "skipped",
          outputSummary: { reason },
        };
      }
    } else await this.repository.markDeliverySending(claimed.delivery.id);
    const result = await this.gateway.sendReply({
      providerChatId: context.envelope.chat.providerChatId,
      text,
      replyToProviderMessageId: node.config.replyToSourceMessage
        ? (context.envelope.message?.providerMessageId ?? null)
        : null,
      idempotencyKey,
      providerTempGuid: claimed.delivery.providerTempGuid,
      correlationId: context.correlationId,
    });

    await context.afterScheduledSend?.(result.status === "failed");
    if (result.status === "confirmed") {
      await this.repository.confirmDelivery(
        claimed.delivery.id,
        result.providerMessageId,
      );
      const summary = {
        deliveryId: claimed.delivery.id,
        deliveryStatus: "confirmed",
      };
      return {
        status: "succeeded",
        nextNodeId: node.onSuccess,
        outputSummary: summary,
        outputs: { delivery: summary },
      };
    }
    if (result.status === "unknown") {
      await this.repository.failDelivery(claimed.delivery.id, "unknown", {
        code: result.code,
        summary: result.summary,
        retryable: false,
      });
      throw new WorkflowExecutionError(
        result.code,
        result.summary,
        false,
        true,
      );
    }

    await this.repository.failDelivery(claimed.delivery.id, "failed", result);
    throw new WorkflowExecutionError(
      result.code,
      result.summary,
      result.retryable,
    );
  }
}
