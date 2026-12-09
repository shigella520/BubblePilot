import type { BotIdentity } from "../identity/index.js";
import type {
  ChatParticipantIdentity,
  ContextMessage,
} from "../archive/index.js";
import {
  backgroundMetadata,
  triggerType,
  type ScheduledTaskEvent,
  type WorkflowEvent,
} from "./workflow-event.js";
import type { WorkflowNode } from "./workflow-definition.js";
import { WorkflowExecutionError } from "./workflow-errors.js";
import type {
  ConversationContextSnapshot,
  HistoryCoverage,
} from "./conversation-context-service.js";
import { modelTimestamp } from "./context-time.js";

export interface NodeExecutionContext {
  idleDecisionAccepted?: boolean;
  beforeIdleSend?: () => Promise<string | null>;
  commitScheduledSend?: (deliveryId: string) => Promise<string | null>;
  afterScheduledSend?: (knownFailed: boolean) => Promise<void>;
  botIdentity?: BotIdentity | null | undefined;
  executionId: string;
  workflowId: string;
  correlationId: string;
  timeZone: string;
  envelope: WorkflowEvent;
  variables: Record<string, string>;
  history: ContextMessage[];
  historyCoverage?: HistoryCoverage | undefined;
  contextIncompleteReasons?: string[] | undefined;
  participantIdentities: Record<string, ChatParticipantIdentity>;
  outputs: Record<string, Record<string, unknown>>;
  contextSnapshot: ConversationContextSnapshot | null;
}

export interface NodeHandlerResult {
  status: "succeeded" | "skipped";
  nextNodeId: string | null;
  completionStatus?: "succeeded" | "skipped";
  outputSummary: Readonly<Record<string, unknown>>;
  /**
   * Values available to downstream data references. These stay in memory and
   * are deliberately kept separate from the redacted execution summary.
   */
  outputs?: Readonly<Record<string, unknown>>;
}

export interface NodeRetryPolicy {
  maxAttempts: number;
  initialDelayMs: number;
}

export interface NodeHandler {
  readonly type: WorkflowNode["type"];
  readonly version: number;
  execute(
    node: WorkflowNode,
    context: NodeExecutionContext,
  ): Promise<NodeHandlerResult>;
  retryPolicy(node: WorkflowNode): NodeRetryPolicy;
  failureTarget(node: WorkflowNode): string | null;
}

export abstract class BaseNodeHandler implements NodeHandler {
  abstract readonly type: WorkflowNode["type"];
  readonly version = 1;

  abstract execute(
    node: WorkflowNode,
    context: NodeExecutionContext,
  ): Promise<NodeHandlerResult>;

  retryPolicy(node: WorkflowNode): NodeRetryPolicy {
    void node;
    return { maxAttempts: 1, initialDelayMs: 0 };
  }

  failureTarget(node: WorkflowNode): string | null {
    void node;
    return null;
  }

  protected assertType<T extends WorkflowNode["type"]>(
    node: WorkflowNode,
    type: T,
  ): asserts node is Extract<WorkflowNode, { type: T }> {
    if (node.type !== type) {
      throw new WorkflowExecutionError(
        "NODE_TYPE_MISMATCH",
        `Node '${node.id}' was sent to the wrong handler.`,
        false,
      );
    }
  }
}

/**
 * Prompt-only view of a scheduled envelope. The stored event keeps UTC
 * instants; the model sees the same instants in the task timezone so a
 * literal date reads as the local calendar day.
 */
export function scheduledTaskProjection(
  scheduled: ScheduledTaskEvent["scheduled"],
) {
  const local = (value: string) => modelTimestamp(value, scheduled.timeZone);
  return {
    ...scheduled,
    scheduledAt: local(scheduled.scheduledAt),
    triggeredAt: local(scheduled.triggeredAt),
  };
}

export function generatorBinding(config: { pluginId: string; server: string }) {
  return { pluginId: config.pluginId, server: config.server };
}

export function messageField(
  envelope: WorkflowEvent,
  field:
    | "event.type"
    | "message.text"
    | "message.senderId"
    | "message.contentType"
    | "message.linkPreviewStatus"
    | "chat.providerChatId",
): string | null {
  if (
    field !== "event.type" &&
    field !== "chat.providerChatId" &&
    !envelope.message
  )
    return null;
  switch (field) {
    case "event.type":
      return triggerType(envelope);
    case "message.text":
      return envelope.message?.text ?? null;
    case "message.senderId":
      return envelope.message?.senderId ?? null;
    case "message.contentType":
      return envelope.message?.contentType ?? null;
    case "message.linkPreviewStatus":
      return envelope.message?.linkPreview.status ?? null;
    case "chat.providerChatId":
      return envelope.chat.providerChatId;
  }
}

export function templateValues(
  context: NodeExecutionContext,
): Record<string, string> {
  return {
    "event.type": triggerType(context.envelope),
    "message.text": context.envelope.message?.text ?? "",
    "message.senderId": context.envelope.message?.senderId ?? "",
    "message.providerMessageId":
      context.envelope.message?.providerMessageId ?? "",
    "message.contentType": context.envelope.message?.contentType ?? "",
    "message.linkPreviewStatus":
      context.envelope.message?.linkPreview.status ?? "",
    "message.linkPreviewUrl":
      context.envelope.message?.linkPreview.items[0]?.url ?? "",
    "message.linkPreviewTitle":
      context.envelope.message?.linkPreview.items[0]?.title ?? "",
    "message.linkPreviewSummary":
      context.envelope.message?.linkPreview.items[0]?.summary ?? "",
    "chat.providerChatId": context.envelope.chat.providerChatId,
    ...Object.fromEntries(
      Object.entries(context.variables).map(([key, value]) => [
        `variables.${key}`,
        value,
      ]),
    ),
  };
}

export function renderTemplate(
  template: string,
  context: NodeExecutionContext,
): string {
  const values = templateValues(context);
  return template.replace(
    /\{\{\s*([a-zA-Z][a-zA-Z0-9._]*)\s*\}\}/gu,
    (_match, key: string) => values[key] ?? "",
  );
}

export function resolveContextPath(
  path: string,
  context: NodeExecutionContext,
): unknown {
  switch (path) {
    case "context.event.type":
      return triggerType(context.envelope);
    case "context.event.provider":
      return context.envelope.provider;
    case "context.event.message.text":
      return context.envelope.message?.text;
    case "context.event.message.senderId":
      return context.envelope.message?.senderId;
    case "context.event.message.providerMessageId":
      return context.envelope.message?.providerMessageId;
    case "context.event.message.sentAt":
      return modelTimestamp(
        context.envelope.message?.sentAt ??
          (context.envelope.message === null
            ? backgroundMetadata(context.envelope).triggeredAt
            : ""),
        context.timeZone,
      );
    case "context.event.message.contentType":
      return context.envelope.message?.contentType;
    case "context.event.message.isFromMe":
      return context.envelope.message?.isFromMe;
    case "context.event.message.attachments":
      return context.envelope.message?.attachments;
    case "context.event.message.attachmentCount":
      return context.envelope.message?.attachments.length;
    case "context.event.message.linkPreview":
      return context.envelope.message?.linkPreview;
    case "context.event.message.linkPreview.status":
      return context.envelope.message?.linkPreview.status;
    case "context.event.message.linkPreview.items":
      return context.envelope.message?.linkPreview.items;
    case "context.event.message.linkPreview.count":
      return context.envelope.message?.linkPreview.items.length;
    case "context.event.message.linkPreview.primary":
      return context.envelope.message?.linkPreview.items[0] ?? null;
    case "context.event.message.linkPreview.primary.url":
      return context.envelope.message?.linkPreview.items[0]?.url ?? null;
    case "context.event.message.linkPreview.primary.title":
      return context.envelope.message?.linkPreview.items[0]?.title ?? null;
    case "context.event.message.linkPreview.primary.summary":
      return context.envelope.message?.linkPreview.items[0]?.summary ?? null;
    case "context.event.message.linkPreview.primary.siteName":
      return context.envelope.message?.linkPreview.items[0]?.siteName ?? null;
    case "context.event.chat.providerChatId":
      return context.envelope.chat.providerChatId;
    case "context.event.chat.type":
      return context.envelope.chat.type;
    case "context.event.chat.displayName":
      return context.envelope.chat.displayName;
    case "context.history.messages":
      return context.history.map((message) => ({
        ...message,
        sentAt: modelTimestamp(message.sentAt, context.timeZone),
      }));
    case "context.history.count":
      return context.history.length;
    case "context.history.participants":
      return Object.values(context.participantIdentities);
  }
  if (path.startsWith("context.variables."))
    return context.variables[path.slice("context.variables.".length)];
  if (path.startsWith("context.outputs.")) {
    const [, , blockId, port] = path.split(".");
    return blockId && port ? context.outputs[blockId]?.[port] : undefined;
  }
  return undefined;
}

export function resolveInput(
  node: WorkflowNode,
  inputName: string,
  context: NodeExecutionContext,
): unknown {
  const reference = node.inputs?.[inputName];
  if (reference === undefined) return undefined;
  if (reference.kind === "literal") return reference.value;
  if (reference.kind === "path")
    return resolveContextPath(reference.path, context);
  return context.outputs[reference.blockId]?.[reference.port];
}

export function contextText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return JSON.stringify(value);
}

export function renderContextTemplate(
  template: string,
  context: NodeExecutionContext,
): string {
  return template.replace(
    /\{\{\s*([a-zA-Z][a-zA-Z0-9_.-]*)\s*\}\}/gu,
    (_match, path: string) => contextText(resolveContextPath(path, context)),
  );
}

export function setVariable(
  context: NodeExecutionContext,
  name: string,
  value: string,
): void {
  const nextVariables = { ...context.variables, [name]: value };
  if (Object.keys(nextVariables).length > 64) {
    throw new WorkflowExecutionError(
      "WORKFLOW_VARIABLE_LIMIT_EXCEEDED",
      "The workflow execution contains too many variables.",
      false,
    );
  }
  const totalCharacters = Object.values(nextVariables).reduce(
    (total, candidate) => total + candidate.length,
    0,
  );
  if (totalCharacters > 32_000) {
    throw new WorkflowExecutionError(
      "WORKFLOW_CONTEXT_TOO_LARGE",
      "The workflow variable context exceeds its character limit.",
      false,
    );
  }
  context.variables[name] = value;
}
