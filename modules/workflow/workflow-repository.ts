import type { ExecutionTiming } from "./execution-timing.js";
import type {
  BackgroundWorkflowEvent,
  WorkflowEvent,
} from "./workflow-event.js";
import type { BotIdentity } from "../identity/index.js";
import type { MessageEnvelope } from "../ingestion/index.js";
import type { ConversationContextTrigger } from "./conversation-context-service.js";
import type { TriggerConditions } from "./trigger-matcher.js";
import type {
  MessageMatchSource,
  ReplyWakeChoice,
  ReplyWakeSnapshot,
} from "../ingestion/index.js";
import type {
  WorkflowDefinition,
  WorkflowNode,
} from "./workflow-definition.js";

export type WorkflowVersionStatus =
  "draft" | "validated" | "published" | "superseded" | "invalid";

export type WorkflowExecutionStatus =
  | "created"
  | "running"
  | "retrying"
  | "succeeded"
  | "skipped"
  | "failed"
  | "dead-lettered"
  | "closed";

export interface WorkflowVersionRecord {
  id: string;
  workflowId: string;
  workflowName: string;
  version: number;
  status: WorkflowVersionStatus;
  definition: WorkflowDefinition;
  createdAt: string;
  publishedAt: string | null;
}

export interface WorkflowRecord {
  id: string;
  name: string;
  status: "draft" | "active" | "inactive";
  publishedVersion: number | null;
  botNickname?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TriggerRecord {
  id: string;
  name: string;
  workflowId: string;
  workflowVersionId: string;
  workflowVersion: number;
  conditions: TriggerConditions;
  includeFromMe: boolean;
  enabled: boolean;
  messageEnabled: boolean;
  idleEnabled: boolean;
  scheduledEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TriggerBinding extends TriggerRecord {
  definition: WorkflowDefinition;
}

export interface StartupExecutionClosure {
  runId: string;
  reasonCode: string;
  reason: string;
  previousStatus: string;
  closedAt: string;
}

export interface WorkflowExecutionRecord {
  /** Distinct model snapshots, ordered by their first recorded attempt (list only). */
  calledModels?: readonly string[];
  sourceMessageId?: string | null;
  timing?: ExecutionTiming;
  messageMatchSource?: MessageMatchSource | null;
  /** Triggered by a message that message reconciliation added. */
  reconciled?: boolean;
  startupClosure?: StartupExecutionClosure | null;
  triggerEvent?: BackgroundWorkflowEvent | null;
  botIdentity?: BotIdentity | null;
  id: string;
  provider: string;
  externalEventId: string;
  providerChatId: string | null;
  chatDisplayName: string | null;
  triggerId: string;
  triggerName: string;
  workflowId: string;
  workflowName: string;
  workflowVersionId: string;
  workflowVersion: number;
  retryOfExecutionId: string | null;
  recoveryAttempt: number;
  correlationId: string;
  status: WorkflowExecutionStatus;
  currentNodeId: string | null;
  errorCode: string | null;
  errorSummary: string | null;
  nextRetryAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  /** Node, tool and route details were removed by the retention policy. */
  detailsPurgedAt?: string | null;
  cachedPromptTokens: number | null;
  cacheEligiblePromptTokens: number;
  cacheHitRate: number | null;
  contextSnapshot: Readonly<Record<string, unknown>> | null;
}

export interface MessageExecutionLink {
  providerMessageId: string;
  execution: WorkflowExecutionRecord;
}

export interface NodeExecutionRecord {
  id: string;
  nodeId: string;
  nodeType: string;
  nodeVersion: number;
  attempt: number;
  status: "running" | "succeeded" | "skipped" | "failed";
  inputSummary: Readonly<Record<string, unknown>>;
  outputSummary: Readonly<Record<string, unknown>>;
  errorCode: string | null;
  errorSummary: string | null;
  retryable: boolean | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
}

export type OutboundDeliveryStatus =
  "pending" | "sending" | "confirmed" | "failed" | "unknown";

export interface OutboundDeliveryRecord {
  kind?: "text" | "meme" | "generated_image";
  closedAt?: string | null;
  id: string;
  executionId: string;
  nodeId: string;
  idempotencyKey: string;
  providerChatId: string;
  replyToProviderMessageId: string | null;
  providerTempGuid: string;
  providerMessageId: string | null;
  status: OutboundDeliveryStatus;
  attemptCount: number;
  errorCode: string | null;
  errorSummary: string | null;
  retryable: boolean | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
}

export interface ExecutionDetail extends WorkflowExecutionRecord {
  nodes: readonly NodeExecutionRecord[];
  deliveries: readonly OutboundDeliveryRecord[];
}

export interface WorkflowRuntimeSummary {
  executions: {
    created: number;
    running: number;
    retrying: number;
    failed: number;
    deadLettered: number;
    closed: number;
    staleRetrying: number;
    last24h: number;
  };
  outbound: {
    sending: number;
    unknown: number;
  };
  oldestDeadLetterAt: string | null;
}

export type ExecutionRecoveryConflictReason =
  | "execution-not-recoverable"
  | "execution-retry-still-active"
  | "recovery-already-created"
  | "recovery-already-running"
  | "workflow-unavailable"
  | "source-message-unavailable"
  | "outbound-result-unknown"
  | "outbound-already-confirmed";

export interface ManualRetryOptions {
  /** Explicitly permit re-running finished executions or ones with prior deliveries/retries. */
  allowDuplicateDelivery?: boolean;
  /** Use the workflow's current published definition/revision instead of the original snapshot. */
  useLatestDefinition?: boolean;
}

export type ExecutionRecoveryClaim =
  | {
      status: "created";
      execution: WorkflowExecutionRecord;
      trigger: TriggerBinding;
      envelope: MessageEnvelope;
    }
  | { status: "not-found" }
  | { status: "conflict"; reason: ExecutionRecoveryConflictReason };

export type ExecutionCloseResult =
  | { status: "ok"; execution: WorkflowExecutionRecord }
  | { status: "not-found" }
  | { status: "conflict"; reason: "execution-not-closeable" };

export interface WorkflowRepository {
  createWorkflow(
    name: string,
    definition: WorkflowDefinition,
  ): Promise<WorkflowVersionRecord>;
  createWorkflowVersion(
    workflowId: string,
    definition: WorkflowDefinition,
    name?: string,
  ): Promise<WorkflowVersionRecord | null>;
  getWorkflowVersion(
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersionRecord | null>;
  listWorkflowVersions(
    workflowId: string,
  ): Promise<readonly WorkflowVersionRecord[]>;
  publishWorkflowVersion(
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersionRecord | null>;
  setWorkflowEnabled(
    workflowId: string,
    enabled: boolean,
  ): Promise<WorkflowRecord | null>;
  deleteWorkflow(
    workflowId: string,
  ): Promise<"deleted" | "not-found" | "referenced">;
  listWorkflows(): Promise<readonly WorkflowRecord[]>;
  createTrigger(input: {
    name: string;
    workflowId: string;
    workflowVersion: number;
    conditions: TriggerConditions;
    includeFromMe: boolean;
    enabled: boolean;
    messageEnabled?: boolean;
    idleEnabled?: boolean;
    scheduledEnabled?: boolean;
  }): Promise<TriggerRecord | null>;
  updateTriggerEnabled(
    triggerId: string,
    enabled: boolean,
  ): Promise<TriggerRecord | null>;
  updateTrigger(
    triggerId: string,
    input: {
      name: string;
      conditions: TriggerConditions;
      includeFromMe: boolean;
      messageEnabled?: boolean;
      idleEnabled?: boolean;
      scheduledEnabled?: boolean;
    },
  ): Promise<TriggerRecord | null>;
  deleteTrigger(
    triggerId: string,
  ): Promise<"deleted" | "not-found" | "referenced">;
  listTriggers(): Promise<readonly TriggerRecord[]>;
  listActiveTriggerBindings(): Promise<readonly TriggerBinding[]>;
  resolveReplyWake(envelope: MessageEnvelope): Promise<ReplyWakeSnapshot>;
  freezeReplyWakeChoice(
    envelope: MessageEnvelope,
    choice: ReplyWakeChoice,
  ): Promise<ReplyWakeChoice | null>;
  createExecution(input: {
    envelope: WorkflowEvent;
    trigger: TriggerBinding;
    contextTrigger?: ConversationContextTrigger;
    messageMatchSource?: MessageMatchSource;
  }): Promise<{ execution: WorkflowExecutionRecord; created: boolean }>;
  createManualRetry(
    executionId: string,
    correlationId: string,
    staleRetryBefore: Date,
    options?: ManualRetryOptions,
  ): Promise<ExecutionRecoveryClaim>;
  closeExecution(executionId: string): Promise<ExecutionCloseResult>;
  closeRecoveryQueue(): Promise<{ closedCount: number }>;
  markExecutionRunning(executionId: string, nodeId: string): Promise<void>;
  recordContextSnapshot?(
    executionId: string,
    snapshot: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  markExecutionRetrying(
    executionId: string,
    nodeId: string,
    nextRetryAt: Date,
    errorCode: string,
  ): Promise<void>;
  resumeExecutionRetry(
    executionId: string,
    nodeId: string,
    expectedNextRetryAt: Date,
  ): Promise<boolean>;
  finishExecution(
    executionId: string,
    status: "succeeded" | "skipped" | "failed" | "dead-lettered",
    error?: { code: string; summary: string },
  ): Promise<void>;
  startNodeExecution(input: {
    executionId: string;
    node: WorkflowNode;
    attempt: number;
    inputSummary: Readonly<Record<string, unknown>>;
  }): Promise<string>;
  finishNodeExecution(input: {
    nodeExecutionId: string;
    status: "succeeded" | "skipped" | "failed";
    outputSummary?: Readonly<Record<string, unknown>>;
    error?: { code: string; summary: string; retryable: boolean };
  }): Promise<void>;
  claimDelivery(input: {
    executionId: string;
    nodeId: string;
    idempotencyKey: string;
    providerChatId: string;
    replyToProviderMessageId: string | null;
    bodyHash: string;
  }): Promise<{ delivery: OutboundDeliveryRecord; created: boolean }>;
  markDeliverySending(deliveryId: string): Promise<void>;
  confirmDelivery(
    deliveryId: string,
    providerMessageId: string | null,
  ): Promise<void>;
  failDelivery(
    deliveryId: string,
    status: "failed" | "unknown",
    error: { code: string; summary: string; retryable: boolean },
  ): Promise<void>;
  listExecutions(options: {
    limit: number;
    statuses?: readonly WorkflowExecutionStatus[];
    attention?: "unknown-outbound";
    cursor: { timestamp: Date; id: string } | null;
  }): Promise<readonly WorkflowExecutionRecord[]>;
  listExecutionsForMessages(
    providerMessageIds: readonly string[],
  ): Promise<readonly MessageExecutionLink[]>;
  getExecution(executionId: string): Promise<ExecutionDetail | null>;
  getRuntimeSummary(
    staleRetryBefore: Date,
    last24hSince?: Date,
  ): Promise<WorkflowRuntimeSummary>;
  isReady(): Promise<boolean>;
  close(): Promise<void>;
}
