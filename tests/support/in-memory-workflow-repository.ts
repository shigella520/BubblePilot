import { randomUUID } from "node:crypto";

import type { MessageEnvelope } from "../../modules/ingestion/message-envelope.js";
import type { TriggerConditions } from "../../modules/workflow/trigger-matcher.js";
import type {
  WorkflowDefinition,
  WorkflowNode,
} from "../../modules/workflow/workflow-definition.js";
import type {
  ExecutionDetail,
  ExecutionCloseResult,
  ExecutionRecoveryClaim,
  ManualRetryOptions,
  MessageExecutionLink,
  NodeExecutionRecord,
  OutboundDeliveryRecord,
  TriggerBinding,
  TriggerRecord,
  WorkflowExecutionRecord,
  WorkflowRecord,
  WorkflowRepository,
  WorkflowExecutionStatus,
  WorkflowRuntimeSummary,
  WorkflowVersionRecord,
} from "../../modules/workflow/workflow-repository.js";
import type { ConversationContextTrigger } from "../../modules/workflow/conversation-context-service.js";
import type {
  MessageMatchSource,
  ReplyWakeChoice,
  ReplyWakeSnapshot,
} from "../../modules/ingestion/reply-wakeup.js";

interface StoredWorkflow extends WorkflowRecord {
  /** Live revision used by matching, idle and scheduled work. */
  current: WorkflowVersionRecord;
  /** Pending edit of a published workflow; promoted only by publishing it. */
  draft?: WorkflowVersionRecord;
}

interface StoredExecution extends WorkflowExecutionRecord {
  definitionSnapshot: WorkflowDefinition;
  sourceProviderMessageId: string;
  sourceEnvelope: MessageEnvelope;
  nodes: NodeExecutionRecord[];
  deliveries: OutboundDeliveryRecord[];
}

export class InMemoryWorkflowRepository implements WorkflowRepository {
  readonly workflows = new Map<string, StoredWorkflow>();
  readonly deletedWorkflowIds = new Set<string>();
  readonly triggers = new Map<string, TriggerRecord>();
  readonly deletedTriggerIds = new Set<string>();
  readonly executions = new Map<string, StoredExecution>();
  readonly deliveries = new Map<string, OutboundDeliveryRecord>();
  readonly replyWakeSnapshots = new Map<string, ReplyWakeSnapshot>();

  async createWorkflow(
    name: string,
    definition: WorkflowDefinition,
  ): Promise<WorkflowVersionRecord> {
    const now = new Date().toISOString();
    const workflowId = randomUUID();
    const version: WorkflowVersionRecord = {
      id: workflowId,
      workflowId,
      workflowName: name,
      version: 1,
      status: "validated",
      definition: structuredClone(definition),
      createdAt: now,
      publishedAt: null,
    };
    this.workflows.set(workflowId, {
      id: workflowId,
      name,
      status: "draft",
      publishedVersion: null,
      createdAt: now,
      updatedAt: now,
      current: version,
    });
    return structuredClone(version);
  }

  async createWorkflowVersion(
    workflowId: string,
    definition: WorkflowDefinition,
    name?: string,
  ): Promise<WorkflowVersionRecord | null> {
    const workflow = this.workflows.get(workflowId);
    if (workflow === undefined || this.deletedWorkflowIds.has(workflowId)) {
      return null;
    }
    const now = new Date().toISOString();
    if (name !== undefined) {
      workflow.name = name;
    }
    workflow.updatedAt = now;
    const nextVersion =
      Math.max(workflow.current.version, workflow.draft?.version ?? 0) + 1;
    const edited: WorkflowVersionRecord = {
      id: workflowId,
      workflowId,
      workflowName: workflow.name,
      version: nextVersion,
      status: "validated",
      definition: structuredClone(definition),
      createdAt:
        workflow.current.publishedAt === null ? workflow.createdAt : now,
      publishedAt: null,
    };
    if (workflow.current.publishedAt === null) workflow.current = edited;
    else workflow.draft = edited;
    return structuredClone(edited);
  }

  async publishWorkflowVersion(
    workflowId: string,
    versionNumber: number,
  ): Promise<WorkflowVersionRecord | null> {
    const workflow = this.workflows.get(workflowId);
    if (
      workflow === undefined ||
      this.deletedWorkflowIds.has(workflowId) ||
      (workflow.current.version !== versionNumber &&
        workflow.draft?.version !== versionNumber)
    ) {
      return null;
    }
    const now = new Date().toISOString();
    if (workflow.draft?.version === versionNumber) {
      workflow.current = { ...workflow.draft, createdAt: workflow.createdAt };
      workflow.current.publishedAt = now;
      delete workflow.draft;
    }
    workflow.current.status = "published";
    workflow.current.publishedAt ??= now;
    workflow.status = "active";
    workflow.publishedVersion = workflow.current.version;
    workflow.updatedAt = now;
    const triggerNode = workflow.current.definition.nodes.find(
      (node) => node.type === "message-trigger",
    );
    for (const trigger of this.triggers.values()) {
      if (
        trigger.workflowId === workflowId &&
        !this.deletedTriggerIds.has(trigger.id)
      ) {
        trigger.workflowVersionId = workflowId;
        trigger.workflowVersion = workflow.current.version;
        if (triggerNode?.type === "message-trigger") {
          trigger.messageEnabled = triggerNode.config.enabled;
          trigger.idleEnabled = Boolean(triggerNode.config.idle?.enabled);
          trigger.scheduledEnabled = Boolean(
            triggerNode.config.scheduled?.enabled,
          );
        }
        trigger.updatedAt = now;
      }
    }
    return structuredClone(workflow.current);
  }

  setWorkflowEnabled(
    workflowId: string,
    enabled: boolean,
  ): Promise<WorkflowRecord | null> {
    const workflow = this.workflows.get(workflowId);
    if (this.deletedWorkflowIds.has(workflowId)) return Promise.resolve(null);
    if (workflow === undefined || workflow.current.publishedAt === null) {
      return Promise.resolve(null);
    }
    workflow.status = enabled ? "active" : "inactive";
    workflow.updatedAt = new Date().toISOString();
    return Promise.resolve({
      id: workflow.id,
      name: workflow.name,
      status: workflow.status,
      publishedVersion: workflow.current.version,
      createdAt: workflow.createdAt,
      updatedAt: workflow.updatedAt,
    });
  }

  async deleteWorkflow(
    workflowId: string,
  ): Promise<"deleted" | "not-found" | "referenced"> {
    const workflow = this.workflows.get(workflowId);
    if (workflow === undefined || this.deletedWorkflowIds.has(workflowId))
      return "not-found";
    this.deletedWorkflowIds.add(workflowId);
    workflow.status = "inactive";
    workflow.publishedVersion = null;
    workflow.current.publishedAt = null;
    for (const trigger of this.triggers.values()) {
      if (trigger.workflowId === workflowId) {
        trigger.enabled = false;
        this.deletedTriggerIds.add(trigger.id);
      }
    }
    return "deleted";
  }

  getWorkflowVersion(
    workflowId: string,
    versionNumber: number,
  ): Promise<WorkflowVersionRecord | null> {
    const workflow = this.workflows.get(workflowId);
    if (workflow === undefined || this.deletedWorkflowIds.has(workflowId)) {
      return Promise.resolve(null);
    }
    const version = [workflow.draft, workflow.current].find(
      (item) => item?.version === versionNumber,
    );
    return Promise.resolve(version ? structuredClone(version) : null);
  }

  listWorkflowVersions(
    workflowId: string,
  ): Promise<readonly WorkflowVersionRecord[]> {
    const workflow = this.workflows.get(workflowId);
    if (workflow === undefined || this.deletedWorkflowIds.has(workflowId)) {
      return Promise.resolve([]);
    }
    return Promise.resolve(
      structuredClone(
        workflow.draft
          ? [workflow.draft, workflow.current]
          : [workflow.current],
      ),
    );
  }

  listWorkflows(): Promise<readonly WorkflowRecord[]> {
    return Promise.resolve(
      [...this.workflows.values()]
        .filter((workflow) => !this.deletedWorkflowIds.has(workflow.id))
        .map((workflow) => ({
          id: workflow.id,
          name: workflow.name,
          status: workflow.status,
          publishedVersion: workflow.publishedVersion,
          createdAt: workflow.createdAt,
          updatedAt: workflow.updatedAt,
        })),
    );
  }

  async createTrigger(input: {
    name: string;
    workflowId: string;
    workflowVersion: number;
    conditions: TriggerConditions;
    includeFromMe: boolean;
    enabled: boolean;
    messageEnabled?: boolean;
    idleEnabled?: boolean;
    scheduledEnabled?: boolean;
  }): Promise<TriggerRecord | null> {
    const workflow = this.workflows.get(input.workflowId);
    if (
      workflow === undefined ||
      this.deletedWorkflowIds.has(input.workflowId) ||
      workflow.status !== "active" ||
      workflow.current.publishedAt === null ||
      workflow.current.version !== input.workflowVersion
    ) {
      return null;
    }
    const now = new Date().toISOString();
    const trigger: TriggerRecord = {
      id: randomUUID(),
      name: input.name,
      workflowId: input.workflowId,
      workflowVersionId: input.workflowId,
      workflowVersion: workflow.current.version,
      conditions: input.conditions,
      includeFromMe: input.includeFromMe,
      enabled: input.enabled,
      messageEnabled: input.messageEnabled ?? true,
      idleEnabled: input.idleEnabled ?? false,
      scheduledEnabled: input.scheduledEnabled ?? false,
      createdAt: now,
      updatedAt: now,
    };
    this.triggers.set(trigger.id, trigger);
    return trigger;
  }

  async updateTriggerEnabled(
    triggerId: string,
    enabled: boolean,
  ): Promise<TriggerRecord | null> {
    const trigger = this.triggers.get(triggerId);
    if (trigger === undefined || this.deletedTriggerIds.has(triggerId)) {
      return null;
    }
    const workflow = this.workflows.get(trigger.workflowId);
    if (
      enabled &&
      (workflow === undefined ||
        this.deletedWorkflowIds.has(trigger.workflowId) ||
        workflow.status !== "active" ||
        workflow.current.publishedAt === null)
    ) {
      return null;
    }
    trigger.enabled = enabled;
    trigger.updatedAt = new Date().toISOString();
    return trigger;
  }

  async updateTrigger(
    triggerId: string,
    input: {
      name: string;
      conditions: TriggerConditions;
      includeFromMe: boolean;
      messageEnabled?: boolean;
      idleEnabled?: boolean;
      scheduledEnabled?: boolean;
    },
  ): Promise<TriggerRecord | null> {
    const trigger = this.triggers.get(triggerId);
    if (trigger === undefined || this.deletedTriggerIds.has(triggerId))
      return null;
    trigger.name = input.name;
    trigger.conditions = input.conditions;
    trigger.includeFromMe = input.includeFromMe;
    if (input.messageEnabled !== undefined)
      trigger.messageEnabled = input.messageEnabled;
    if (input.idleEnabled !== undefined)
      trigger.idleEnabled = input.idleEnabled;
    if (input.scheduledEnabled !== undefined)
      trigger.scheduledEnabled = input.scheduledEnabled;
    trigger.updatedAt = new Date().toISOString();
    return trigger;
  }

  async deleteTrigger(
    triggerId: string,
  ): Promise<"deleted" | "not-found" | "referenced"> {
    if (!this.triggers.has(triggerId) || this.deletedTriggerIds.has(triggerId))
      return "not-found";
    this.deletedTriggerIds.add(triggerId);
    const trigger = this.triggers.get(triggerId);
    if (trigger) {
      trigger.enabled = false;
      trigger.updatedAt = new Date().toISOString();
    }
    return "deleted";
  }

  listTriggers(): Promise<readonly TriggerRecord[]> {
    return Promise.resolve(
      [...this.triggers.values()]
        .filter((trigger) => !this.deletedTriggerIds.has(trigger.id))
        .map((trigger) => structuredClone(trigger)),
    );
  }

  listActiveTriggerBindings(): Promise<readonly TriggerBinding[]> {
    const bindings: TriggerBinding[] = [];
    for (const trigger of this.triggers.values()) {
      if (this.deletedTriggerIds.has(trigger.id)) continue;
      const workflow = this.workflows.get(trigger.workflowId);
      if (
        trigger.enabled &&
        workflow !== undefined &&
        !this.deletedWorkflowIds.has(workflow.id) &&
        workflow.status === "active" &&
        workflow.current.publishedAt !== null
      ) {
        bindings.push({
          ...structuredClone(trigger),
          workflowVersionId: workflow.id,
          workflowVersion: workflow.current.version,
          definition: structuredClone(workflow.current.definition),
        });
      }
    }
    return Promise.resolve(bindings);
  }

  async resolveReplyWake(
    envelope: MessageEnvelope,
  ): Promise<ReplyWakeSnapshot> {
    const previous = this.replyWakeSnapshots.get(envelope.eventId);
    if (previous) return previous;
    const target = envelope.message.replyReference?.targetGuid;
    const matches = [...this.deliveries.values()].filter(
      (delivery) =>
        delivery.providerChatId === envelope.chat.providerChatId &&
        delivery.status === "confirmed" &&
        delivery.providerMessageId === target,
    );
    const workflowId =
      matches.length === 1
        ? (this.executions.get(matches[0]!.executionId)?.workflowId ?? null)
        : null;
    const result: ReplyWakeSnapshot = envelope.message.isFromMe
      ? { status: "from-me", workflowId: null }
      : !target
        ? { status: "no-reference", workflowId: null }
        : matches.length > 1
          ? { status: "ambiguous", workflowId: null }
          : workflowId
            ? { status: "resolved", workflowId }
            : { status: "unmatched", workflowId: null };
    this.replyWakeSnapshots.set(envelope.eventId, result);
    return result;
  }

  async freezeReplyWakeChoice(
    envelope: MessageEnvelope,
    choice: ReplyWakeChoice,
  ): Promise<ReplyWakeChoice | null> {
    const snapshot = this.replyWakeSnapshots.get(envelope.eventId);
    if (!snapshot || snapshot.status !== "resolved") return null;
    if (snapshot.decision)
      return {
        decision: snapshot.decision,
        triggerId: snapshot.triggerId ?? null,
        workflowRevision: snapshot.workflowRevision ?? null,
      };
    Object.assign(snapshot, choice);
    return choice;
  }

  async createExecution(input: {
    envelope: MessageEnvelope;
    trigger: TriggerBinding;
    contextTrigger?: ConversationContextTrigger;
    messageMatchSource?: MessageMatchSource;
  }): Promise<{ execution: WorkflowExecutionRecord; created: boolean }> {
    const existing = [...this.executions.values()].find(
      (execution) =>
        execution.provider === input.envelope.provider &&
        execution.externalEventId === input.envelope.eventId &&
        execution.triggerId === input.trigger.id &&
        execution.workflowId === input.trigger.workflowId &&
        execution.workflowVersion === input.trigger.workflowVersion,
    );
    if (existing !== undefined) {
      return { execution: this.executionRecord(existing), created: false };
    }
    const execution: StoredExecution = {
      messageMatchSource: input.messageMatchSource ?? null,
      id: randomUUID(),
      provider: input.envelope.provider,
      externalEventId: input.envelope.eventId,
      providerChatId: input.envelope.chat.providerChatId,
      chatDisplayName: input.envelope.chat.displayName,
      triggerId: input.trigger.id,
      triggerName: input.trigger.name,
      workflowId: input.trigger.workflowId,
      workflowName:
        this.workflows.get(input.trigger.workflowId)?.name ?? "unknown",
      workflowVersionId: input.trigger.workflowId,
      workflowVersion: input.trigger.workflowVersion,
      definitionSnapshot: structuredClone(input.trigger.definition),
      retryOfExecutionId: null,
      recoveryAttempt: 0,
      correlationId: input.envelope.correlationId,
      status: "created",
      currentNodeId: null,
      errorCode: null,
      errorSummary: null,
      nextRetryAt: null,
      startedAt: null,
      completedAt: null,
      createdAt: new Date().toISOString(),
      cachedPromptTokens: null,
      cacheEligiblePromptTokens: 0,
      cacheHitRate: null,
      contextSnapshot:
        input.contextTrigger === undefined
          ? null
          : { ...input.contextTrigger.contextSnapshot },
      sourceProviderMessageId: input.envelope.message.providerMessageId,
      sourceEnvelope: structuredClone(input.envelope),
      nodes: [],
      deliveries: [],
    };
    this.executions.set(execution.id, execution);
    return { execution: this.executionRecord(execution), created: true };
  }

  createManualRetry(
    executionId: string,
    correlationId: string,
    staleRetryBefore: Date,
    options?: ManualRetryOptions,
  ): Promise<ExecutionRecoveryClaim> {
    const allowDuplicateDelivery = options?.allowDuplicateDelivery === true;
    const useLatestDefinition = options?.useLatestDefinition === true;
    const source = this.executions.get(executionId);
    if (source === undefined) {
      return Promise.resolve({ status: "not-found" });
    }
    const staleRetry =
      source.status === "retrying" &&
      source.nextRetryAt !== null &&
      Date.parse(source.nextRetryAt) <= staleRetryBefore.getTime();
    if (source.status === "retrying" && !staleRetry) {
      return Promise.resolve({
        status: "conflict",
        reason: "execution-retry-still-active",
      });
    }
    const allowedStatuses = allowDuplicateDelivery
      ? ["succeeded", "skipped", "failed", "dead-lettered", "closed"]
      : ["failed", "dead-lettered"];
    if (!allowedStatuses.includes(source.status) && !staleRetry) {
      return Promise.resolve({
        status: "conflict",
        reason: "execution-not-recoverable",
      });
    }
    const priorRetries = [...this.executions.values()].filter(
      (execution) => execution.retryOfExecutionId === source.id,
    );
    if (
      priorRetries.some((execution) =>
        ["created", "running", "retrying"].includes(execution.status),
      )
    ) {
      return Promise.resolve({
        status: "conflict",
        reason: "recovery-already-running",
      });
    }
    if (priorRetries.length > 0 && !allowDuplicateDelivery) {
      return Promise.resolve({
        status: "conflict",
        reason: "recovery-already-created",
      });
    }
    if (
      source.deliveries.some((delivery) =>
        ["sending", "unknown"].includes(delivery.status),
      )
    ) {
      return Promise.resolve({
        status: "conflict",
        reason: "outbound-result-unknown",
      });
    }
    if (
      !allowDuplicateDelivery &&
      source.deliveries.some((delivery) => delivery.status === "confirmed")
    ) {
      return Promise.resolve({
        status: "conflict",
        reason: "outbound-already-confirmed",
      });
    }
    const trigger = this.triggers.get(source.triggerId);
    const workflow = this.workflows.get(source.workflowId);
    if (trigger === undefined || workflow === undefined) {
      return Promise.resolve({
        status: "conflict",
        reason: "source-message-unavailable",
      });
    }
    const targetVersion = useLatestDefinition
      ? workflow.current.version
      : source.workflowVersion;
    const targetDefinition = useLatestDefinition
      ? structuredClone(workflow.current.definition)
      : structuredClone(source.definitionSnapshot);
    const maxPriorAttempt = priorRetries.reduce(
      (max, item) => Math.max(max, item.recoveryAttempt),
      source.recoveryAttempt,
    );
    if (staleRetry) {
      source.status = "failed";
      source.currentNodeId = null;
      source.nextRetryAt = null;
      source.errorCode = "STALE_RETRY_RECOVERED";
      source.errorSummary =
        "The expired retry was superseded by a manual recovery execution.";
      source.completedAt = new Date().toISOString();
    }
    const now = new Date().toISOString();
    const recovery: StoredExecution = {
      messageMatchSource: source.messageMatchSource ?? null,
      id: randomUUID(),
      provider: source.provider,
      externalEventId: `${source.externalEventId}:manual-retry:${randomUUID()}`,
      providerChatId: source.providerChatId,
      chatDisplayName: source.chatDisplayName,
      triggerId: source.triggerId,
      triggerName: source.triggerName,
      workflowId: source.workflowId,
      workflowName: source.workflowName,
      workflowVersionId: source.workflowId,
      workflowVersion: targetVersion,
      definitionSnapshot: targetDefinition,
      retryOfExecutionId: source.id,
      recoveryAttempt: maxPriorAttempt + 1,
      correlationId,
      status: "created",
      currentNodeId: null,
      errorCode: null,
      errorSummary: null,
      nextRetryAt: null,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      cachedPromptTokens: null,
      cacheEligiblePromptTokens: 0,
      cacheHitRate: null,
      contextSnapshot: source.contextSnapshot,
      sourceProviderMessageId: source.sourceProviderMessageId,
      sourceEnvelope: {
        ...structuredClone(source.sourceEnvelope),
        correlationId,
        metadata: {
          ...source.sourceEnvelope.metadata,
          isReplay: true,
        },
      },
      nodes: [],
      deliveries: [],
    };
    this.executions.set(recovery.id, recovery);
    return Promise.resolve({
      status: "created",
      execution: this.executionRecord(recovery),
      trigger: {
        ...structuredClone(trigger),
        workflowVersionId: source.workflowId,
        workflowVersion: targetVersion,
        definition: structuredClone(targetDefinition),
      },
      envelope: structuredClone(recovery.sourceEnvelope),
    });
  }

  async closeRecoveryQueue(): Promise<{ closedCount: number }> {
    let closedCount = 0;
    for (const execution of [...this.executions.values()]) {
      if ((await this.closeExecution(execution.id)).status === "ok")
        closedCount++;
    }
    return { closedCount };
  }

  closeExecution(executionId: string): Promise<ExecutionCloseResult> {
    const execution = this.executions.get(executionId);
    if (execution === undefined) {
      return Promise.resolve({ status: "not-found" });
    }
    if (
      execution.status !== "failed" &&
      execution.status !== "dead-lettered" &&
      execution.status !== "retrying"
    ) {
      return Promise.resolve({
        status: "conflict",
        reason: "execution-not-closeable",
      });
    }
    execution.status = "closed";
    execution.currentNodeId = null;
    execution.nextRetryAt = null;
    execution.completedAt ??= new Date().toISOString();
    return Promise.resolve({
      status: "ok",
      execution: this.executionRecord(execution),
    });
  }

  async markExecutionRunning(
    executionId: string,
    nodeId: string,
  ): Promise<void> {
    const execution = this.requiredExecution(executionId);
    execution.status = "running";
    execution.currentNodeId = nodeId;
    execution.startedAt ??= new Date().toISOString();
    execution.nextRetryAt = null;
  }

  async markExecutionRetrying(
    executionId: string,
    nodeId: string,
    nextRetryAt: Date,
    errorCode: string,
  ): Promise<void> {
    const execution = this.requiredExecution(executionId);
    execution.status = "retrying";
    execution.currentNodeId = nodeId;
    execution.nextRetryAt = nextRetryAt.toISOString();
    execution.errorCode = errorCode;
  }

  resumeExecutionRetry(
    executionId: string,
    nodeId: string,
    expectedNextRetryAt: Date,
  ): Promise<boolean> {
    const execution = this.requiredExecution(executionId);
    if (
      execution.status !== "retrying" ||
      execution.currentNodeId !== nodeId ||
      execution.nextRetryAt !== expectedNextRetryAt.toISOString()
    ) {
      return Promise.resolve(false);
    }
    execution.status = "running";
    execution.startedAt ??= new Date().toISOString();
    execution.nextRetryAt = null;
    return Promise.resolve(true);
  }

  async finishExecution(
    executionId: string,
    status: "succeeded" | "skipped" | "failed" | "dead-lettered",
    error?: { code: string; summary: string },
  ): Promise<void> {
    const execution = this.requiredExecution(executionId);
    execution.status = status;
    execution.currentNodeId = null;
    execution.nextRetryAt = null;
    execution.errorCode = error?.code ?? null;
    execution.errorSummary = error?.summary ?? null;
    execution.completedAt = new Date().toISOString();
  }

  async startNodeExecution(input: {
    executionId: string;
    node: WorkflowNode;
    attempt: number;
    inputSummary: Readonly<Record<string, unknown>>;
  }): Promise<string> {
    const record: NodeExecutionRecord = {
      id: randomUUID(),
      nodeId: input.node.id,
      nodeType: input.node.type,
      nodeVersion: input.node.version,
      attempt: input.attempt,
      status: "running",
      inputSummary: input.inputSummary,
      outputSummary: {},
      errorCode: null,
      errorSummary: null,
      retryable: null,
      startedAt: new Date().toISOString(),
      completedAt: null,
      durationMs: null,
    };
    this.requiredExecution(input.executionId).nodes.push(record);
    return record.id;
  }

  async finishNodeExecution(input: {
    nodeExecutionId: string;
    status: "succeeded" | "skipped" | "failed";
    outputSummary?: Readonly<Record<string, unknown>>;
    error?: { code: string; summary: string; retryable: boolean };
  }): Promise<void> {
    const record = [...this.executions.values()]
      .flatMap((execution) => execution.nodes)
      .find((node) => node.id === input.nodeExecutionId);
    if (record === undefined) {
      throw new Error("Node execution not found.");
    }
    record.status = input.status;
    record.outputSummary = input.outputSummary ?? {};
    record.errorCode = input.error?.code ?? null;
    record.errorSummary = input.error?.summary ?? null;
    record.retryable = input.error?.retryable ?? null;
    record.completedAt = new Date().toISOString();
    record.durationMs = Math.max(
      0,
      Date.parse(record.completedAt) - Date.parse(record.startedAt),
    );
  }

  async claimDelivery(input: {
    executionId: string;
    nodeId: string;
    idempotencyKey: string;
    providerChatId: string;
    replyToProviderMessageId: string | null;
    bodyHash: string;
  }): Promise<{ delivery: OutboundDeliveryRecord; created: boolean }> {
    const existing = this.deliveries.get(input.idempotencyKey);
    if (existing !== undefined) {
      return { delivery: existing, created: false };
    }
    const now = new Date().toISOString();
    const delivery: OutboundDeliveryRecord = {
      id: randomUUID(),
      executionId: input.executionId,
      nodeId: input.nodeId,
      idempotencyKey: input.idempotencyKey,
      providerChatId: input.providerChatId,
      replyToProviderMessageId: input.replyToProviderMessageId,
      providerTempGuid: randomUUID(),
      providerMessageId: null,
      status: "pending",
      attemptCount: 0,
      errorCode: null,
      errorSummary: null,
      retryable: null,
      createdAt: now,
      updatedAt: now,
      confirmedAt: null,
    };
    this.deliveries.set(input.idempotencyKey, delivery);
    this.requiredExecution(input.executionId).deliveries.push(delivery);
    return { delivery, created: true };
  }

  async markDeliverySending(deliveryId: string): Promise<void> {
    const delivery = this.requiredDelivery(deliveryId);
    delivery.status = "sending";
    delivery.attemptCount += 1;
    delivery.updatedAt = new Date().toISOString();
  }

  async confirmDelivery(
    deliveryId: string,
    providerMessageId: string | null,
  ): Promise<void> {
    const delivery = this.requiredDelivery(deliveryId);
    delivery.status = "confirmed";
    delivery.providerMessageId = providerMessageId;
    delivery.errorCode = null;
    delivery.errorSummary = null;
    delivery.retryable = null;
    delivery.updatedAt = new Date().toISOString();
    delivery.confirmedAt = delivery.updatedAt;
  }

  async failDelivery(
    deliveryId: string,
    status: "failed" | "unknown",
    error: { code: string; summary: string; retryable: boolean },
  ): Promise<void> {
    const delivery = this.requiredDelivery(deliveryId);
    delivery.status = status;
    delivery.errorCode = error.code;
    delivery.errorSummary = error.summary;
    delivery.retryable = error.retryable;
    delivery.updatedAt = new Date().toISOString();
  }

  listExecutions(options: {
    limit: number;
    statuses?: readonly WorkflowExecutionStatus[];
    attention?: "unknown-outbound";
    cursor: { timestamp: Date; id: string } | null;
  }): Promise<readonly WorkflowExecutionRecord[]> {
    const statuses = options.statuses ?? [];
    const cursorTimestamp = options.cursor?.timestamp.toISOString();
    return Promise.resolve(
      [...this.executions.values()]
        .filter(
          (execution) =>
            (statuses.length === 0 || statuses.includes(execution.status)) &&
            (options.attention === undefined ||
              (execution.status !== "closed" &&
                [...this.deliveries.values()].some(
                  (delivery) =>
                    delivery.executionId === execution.id &&
                    delivery.status === "unknown",
                ))) &&
            (cursorTimestamp === undefined ||
              execution.createdAt < cursorTimestamp ||
              (execution.createdAt === cursorTimestamp &&
                execution.id < (options.cursor?.id ?? ""))),
        )
        .sort(
          (left, right) =>
            right.createdAt.localeCompare(left.createdAt) ||
            right.id.localeCompare(left.id),
        )
        .slice(0, options.limit)
        .map((execution) => this.executionRecord(execution)),
    );
  }

  listExecutionsForMessages(
    providerMessageIds: readonly string[],
  ): Promise<readonly MessageExecutionLink[]> {
    const requested = new Set(providerMessageIds);
    return Promise.resolve(
      [...this.executions.values()]
        .filter((item) => requested.has(item.sourceProviderMessageId))
        .map((item) => ({
          providerMessageId: item.sourceProviderMessageId,
          execution: this.executionRecord(item),
        })),
    );
  }

  getExecution(executionId: string): Promise<ExecutionDetail | null> {
    const execution = this.executions.get(executionId);
    return Promise.resolve(
      execution === undefined
        ? null
        : {
            ...this.executionRecord(execution),
            nodes: structuredClone(execution.nodes),
            deliveries: structuredClone(execution.deliveries),
          },
    );
  }

  getRuntimeSummary(
    staleRetryBefore: Date,
    last24hSince: Date = new Date(Date.now() - 24 * 60 * 60 * 1_000),
  ): Promise<WorkflowRuntimeSummary> {
    const executions = [...this.executions.values()];
    const count = (status: WorkflowExecutionStatus) =>
      executions.filter((execution) => execution.status === status).length;
    const deadLetters = executions
      .filter((execution) => execution.status === "dead-lettered")
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    return Promise.resolve({
      executions: {
        created: count("created"),
        running: count("running"),
        retrying: count("retrying"),
        failed: count("failed"),
        deadLettered: deadLetters.length,
        closed: count("closed"),
        staleRetrying: executions.filter(
          (execution) =>
            execution.status === "retrying" &&
            execution.nextRetryAt !== null &&
            Date.parse(execution.nextRetryAt) <= staleRetryBefore.getTime(),
        ).length,
        last24h: executions.filter(
          (execution) =>
            Date.parse(execution.createdAt) >= last24hSince.getTime(),
        ).length,
      },
      outbound: {
        sending: [...this.deliveries.values()].filter(
          (delivery) => delivery.status === "sending",
        ).length,
        unknown: [...this.deliveries.values()].filter(
          (delivery) =>
            delivery.status === "unknown" &&
            this.executions.get(delivery.executionId)?.status !== "closed",
        ).length,
      },
      oldestDeadLetterAt: deadLetters[0]?.createdAt ?? null,
    });
  }

  isReady(): Promise<boolean> {
    return Promise.resolve(true);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  private requiredExecution(executionId: string): StoredExecution {
    const execution = this.executions.get(executionId);
    if (execution === undefined) {
      throw new Error("Workflow execution not found.");
    }
    return execution;
  }

  private requiredDelivery(deliveryId: string): OutboundDeliveryRecord {
    const delivery = [...this.deliveries.values()].find(
      (candidate) => candidate.id === deliveryId,
    );
    if (delivery === undefined) {
      throw new Error("Outbound delivery not found.");
    }
    return delivery;
  }

  private executionRecord(execution: StoredExecution): WorkflowExecutionRecord {
    return {
      messageMatchSource: execution.messageMatchSource ?? null,
      id: execution.id,
      provider: execution.provider,
      externalEventId: execution.externalEventId,
      providerChatId: execution.sourceEnvelope.chat.providerChatId,
      chatDisplayName: execution.sourceEnvelope.chat.displayName,
      triggerId: execution.triggerId,
      triggerName: execution.triggerName,
      workflowId: execution.workflowId,
      workflowName: execution.workflowName,
      workflowVersionId: execution.workflowVersionId,
      workflowVersion: execution.workflowVersion,
      retryOfExecutionId: execution.retryOfExecutionId,
      recoveryAttempt: execution.recoveryAttempt,
      correlationId: execution.correlationId,
      status: execution.status,
      currentNodeId: execution.currentNodeId,
      errorCode: execution.errorCode,
      errorSummary: execution.errorSummary,
      nextRetryAt: execution.nextRetryAt,
      startedAt: execution.startedAt,
      completedAt: execution.completedAt,
      createdAt: execution.createdAt,
      cachedPromptTokens: execution.cachedPromptTokens,
      cacheEligiblePromptTokens: execution.cacheEligiblePromptTokens,
      cacheHitRate: execution.cacheHitRate,
      contextSnapshot: execution.contextSnapshot,
    };
  }
}
