import type { InteractionPolicyService } from "../capabilities/index.js";
import {
  isScheduledTaskEvent,
  triggerType,
  type BackgroundWorkflowEvent,
  type WorkflowEvent,
} from "./workflow-event.js";
import type { MessageEnvelope } from "../ingestion/index.js";
import type {
  ContextMessage,
  ContextVoiceTranscript,
} from "../archive/index.js";
import {
  BoundedExecutionGate,
  WorkflowCapacityError,
  type WorkflowGateStatus,
} from "./execution-gate.js";
import { matchTrigger } from "./trigger-matcher.js";
import type {
  NodeHandler,
  NodeRegistry,
  NodeRetryPolicy,
} from "./node-registry.js";
import { WorkflowExecutionError } from "./workflow-errors.js";
import type {
  ExecutionCloseResult,
  ExecutionRecoveryClaim,
  ManualRetryOptions,
  TriggerBinding,
  WorkflowExecutionRecord,
  WorkflowRepository,
} from "./workflow-repository.js";
import { runtimeTimeZone } from "./context-time.js";
import type { ConversationContextTrigger } from "./conversation-context-service.js";
import type { ReplyWakeDecision, ReplyWakeStatus } from "../ingestion/index.js";
import type {
  HistoryCoverage,
  ConversationContextSnapshot,
} from "./conversation-context-service.js";

export interface AutomationResult {
  executionIds: readonly string[];
  matchedTriggerIds: readonly string[];
  activeTriggerCount: number;
  replyWake?: { status: ReplyWakeStatus; decision: ReplyWakeDecision | null };
}

export interface AutomationOptions {
  contextTrigger?: ConversationContextTrigger;
  retryPending?: boolean;
  /**
   * Called once every matched workflow has its execution, before they finish
   * running; lets callers record the outcome without waiting for replies.
   */
  onEvaluated?: (result: AutomationResult) => Promise<void>;
}

export interface MessageAutomation {
  handleMessage(
    envelope: MessageEnvelope,
    options?: AutomationOptions,
  ): Promise<AutomationResult>;
  retryExecution(
    executionId: string,
    correlationId: string,
    staleRetryBefore: Date,
    options?: ManualRetryOptions,
  ): Promise<ExecutionRecoveryClaim>;
  closeExecution(executionId: string): Promise<ExecutionCloseResult>;
  closeRecoveryQueue(): Promise<{ closedCount: number }>;
  runtimeStatus(): WorkflowGateStatus;
  close?(): Promise<void>;
}

function safeError(error: unknown): WorkflowExecutionError {
  return error instanceof WorkflowExecutionError
    ? error
    : new WorkflowExecutionError(
        "NODE_EXECUTION_FAILED",
        "The workflow node failed unexpectedly.",
        false,
        false,
        { cause: error },
      );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withinReplyWakeBudget<T>(
  operation: () => Promise<T>,
  deadline: number,
): Promise<T> {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new Error("Reply wake lookup timed out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Reply wake lookup timed out")),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function executionIsolationKey(
  workflowId: string,
  provider: string,
  providerChatId: string,
): string {
  return `${workflowId}\u0000${provider}\u0000${providerChatId}`;
}

function replyTriggerEnabled(binding: TriggerBinding): boolean {
  return binding.messageEnabled;
}

export class WorkflowEngine implements MessageAutomation {
  private readonly gate: BoundedExecutionGate;
  private readonly timeZone: string;
  private readonly interactionPolicies?: InteractionPolicyService;
  private readonly backgroundRetries = new Set<Promise<void>>();

  constructor(
    private readonly repository: WorkflowRepository,
    private readonly registry: NodeRegistry,
    options: {
      maxConcurrency?: number;
      queueCapacity?: number;
      queueWaitMs?: number;
      timeZone?: string;
      interactionPolicies?: InteractionPolicyService;
    } = {},
  ) {
    this.gate = new BoundedExecutionGate(
      options.maxConcurrency ?? 4,
      options.queueCapacity ?? 64,
      options.queueWaitMs ?? 30_000,
    );
    this.timeZone = options.timeZone ?? runtimeTimeZone();
    if (options.interactionPolicies !== undefined) {
      this.interactionPolicies = options.interactionPolicies;
    }
  }

  async close(): Promise<void> {
    await this.gate.close();
    if (this.backgroundRetries.size > 0) {
      await Promise.allSettled([...this.backgroundRetries]);
    }
  }

  async handleMessage(
    envelope: MessageEnvelope,
    options: AutomationOptions = {},
  ): Promise<AutomationResult> {
    const bindings = await this.repository.listActiveTriggerBindings();
    const rawCandidates = bindings.filter((binding) => binding.messageEnabled);
    const candidates: TriggerBinding[] = [];
    for (const binding of rawCandidates) {
      if (!this.interactionPolicies) {
        candidates.push(binding);
        continue;
      }
      const policy = await this.interactionPolicies.evaluateForProviderChat(
        binding.workflowId,
        "message",
        envelope.chat.providerChatId,
      );
      if (!policy.hasPolicies) {
        candidates.push(binding);
      } else if (policy.enabled) {
        // Model 2 interaction policy is authoritative for chat scope; bypass legacy chatIds list.
        candidates.push({
          ...binding,
          conditions: { ...binding.conditions, chatIds: [] },
        });
      }
    }
    let ordinary = candidates.filter(
      (binding) =>
        matchTrigger(envelope, binding.conditions, binding.includeFromMe)
          .matched,
    );
    let reply: TriggerBinding | undefined;
    let replyWake: AutomationResult["replyWake"];
    if (
      !envelope.metadata.isReplay &&
      (envelope.message.replyReference || options.retryPending)
    ) {
      const deadline = performance.now() + 2_000;
      try {
        const snapshot = await withinReplyWakeBudget(
          () => this.repository.resolveReplyWake(envelope),
          deadline,
        );
        if (snapshot.status !== "legacy") {
          let decision: ReplyWakeDecision = "not-applicable";
          if (snapshot.status === "resolved" && snapshot.workflowId) {
            const ordinaryOwner = ordinary.some(
              (binding) => binding.workflowId === snapshot.workflowId,
            );
            const potential = ordinaryOwner
              ? undefined
              : candidates
                  .filter(
                    (binding) =>
                      binding.workflowId === snapshot.workflowId &&
                      replyTriggerEnabled(binding) &&
                      matchTrigger(
                        envelope,
                        binding.conditions,
                        binding.includeFromMe,
                        true,
                      ).matchSource === "reply",
                  )
                  .sort(
                    (a, b) =>
                      a.createdAt.localeCompare(b.createdAt) ||
                      a.id.localeCompare(b.id),
                  )[0];
            const choice = snapshot.decision
              ? {
                  decision: snapshot.decision,
                  triggerId: snapshot.triggerId ?? null,
                  workflowRevision: snapshot.workflowRevision ?? null,
                }
              : await withinReplyWakeBudget(
                  () =>
                    this.repository.freezeReplyWakeChoice(envelope, {
                      decision: ordinaryOwner
                        ? "ordinary"
                        : potential
                          ? "reply"
                          : "blocked",
                      triggerId: potential?.id ?? null,
                      workflowRevision: potential?.workflowVersion ?? null,
                    }),
                  deadline,
                );
            if (choice?.decision === "reply") {
              // A retry must not reinterpret this event using a later trigger/revision.
              ordinary = ordinary.filter(
                (binding) => binding.workflowId !== snapshot.workflowId,
              );
              reply = candidates.find(
                (binding) =>
                  binding.workflowId === snapshot.workflowId &&
                  binding.id === choice.triggerId &&
                  binding.workflowVersion === choice.workflowRevision &&
                  replyTriggerEnabled(binding) &&
                  matchTrigger(
                    envelope,
                    binding.conditions,
                    binding.includeFromMe,
                    true,
                  ).matched,
              );
              decision = reply ? "reply" : "blocked";
            } else if (choice?.decision === "ordinary" && ordinaryOwner)
              decision = "ordinary";
            else decision = "blocked";
          }
          replyWake = { status: snapshot.status, decision };
        }
      } catch {
        // A failed provenance lookup never suppresses an ordinary match.
        replyWake = { status: "lookup-error", decision: "not-applicable" };
      }
    }
    const matched = candidates.filter(
      (binding) => ordinary.includes(binding) || binding === reply,
    );
    // Each matched workflow runs in its own lane, concurrently. The outcome
    // is reported once every execution exists; running them may take minutes.
    const runs = matched.map((trigger) => {
      let claimed!: (id: string) => void;
      let unclaimed!: (error: unknown) => void;
      const claim = new Promise<string>((resolve, reject) => {
        claimed = resolve;
        unclaimed = reject;
      });
      const run = this.gate
        .run(
          async () => {
            const created = await this.repository.createExecution({
              envelope,
              trigger,
              messageMatchSource:
                trigger === reply
                  ? "reply"
                  : matchTrigger(
                        envelope,
                        trigger.conditions,
                        trigger.includeFromMe,
                      ).matchSource === "voice"
                    ? "voice"
                    : "ordinary",
              ...(options.contextTrigger === undefined
                ? {}
                : { contextTrigger: options.contextTrigger }),
            });
            claimed(created.execution.id);
            if (created.created) {
              await this.run(created.execution, trigger, envelope);
            }
            return created.execution.id;
          },
          executionIsolationKey(
            trigger.workflowId,
            envelope.provider,
            envelope.chat.providerChatId,
          ),
          envelope.message.providerMessageId,
        )
        .catch((error: unknown) => {
          unclaimed(error);
          throw error;
        });
      return { claim, run };
    });
    const finished = Promise.allSettled(runs.map((r) => r.run));
    const claims = await Promise.allSettled(runs.map((r) => r.claim));
    const rejected = claims.find((c) => c.status === "rejected");
    if (rejected) {
      // Some workflow never got an execution: leave the event pending so it
      // is re-dispatched; the ones that did start keep running.
      void finished;
      throw rejected.reason;
    }
    const result: AutomationResult = {
      executionIds: claims.map(
        (c) => (c as PromiseFulfilledResult<string>).value,
      ),
      matchedTriggerIds: matched.map((trigger) => trigger.id),
      activeTriggerCount: bindings.length,
      ...(replyWake ? { replyWake } : {}),
    };
    await options.onEvaluated?.(result);
    const failure = (await finished).find((r) => r.status === "rejected");
    if (failure) throw failure.reason;
    return result;
  }

  async retryExecution(
    executionId: string,
    correlationId: string,
    staleRetryBefore: Date,
    options?: ManualRetryOptions,
  ): Promise<ExecutionRecoveryClaim> {
    const source = await this.repository.getExecution(executionId);
    if (isScheduledTaskEvent(source?.triggerEvent))
      return { status: "conflict", reason: "execution-not-recoverable" };
    if (
      source?.status === "retrying" &&
      source.nextRetryAt !== null &&
      Date.parse(source.nextRetryAt) > staleRetryBefore.getTime()
    ) {
      return {
        status: "conflict",
        reason: "execution-retry-still-active",
      };
    }
    const isolationKey =
      source === null || source.providerChatId === null
        ? null
        : executionIsolationKey(
            source.workflowId,
            source.provider,
            source.providerChatId,
          );
    const claim = await this.repository.createManualRetry(
      executionId,
      correlationId,
      staleRetryBefore,
      options,
    );
    if (claim.status !== "created") {
      return claim;
    }
    const task = this.gate
      .run(
        () => this.run(claim.execution, claim.trigger, claim.envelope),
        isolationKey,
        claim.envelope.message.providerMessageId,
      )
      .catch(async (error: unknown) => {
        const failure =
          error instanceof WorkflowCapacityError
            ? { code: error.code, summary: error.message }
            : (() => {
                const wrapped = safeError(error);
                return { code: wrapped.code, summary: wrapped.message };
              })();
        await this.repository
          .finishExecution(claim.execution.id, "failed", failure)
          .catch(() => undefined);
      })
      .finally(() => {
        this.backgroundRetries.delete(task);
      });
    this.backgroundRetries.add(task);
    return claim;
  }

  closeRecoveryQueue(): Promise<{ closedCount: number }> {
    return this.repository.closeRecoveryQueue();
  }

  closeExecution(executionId: string): Promise<ExecutionCloseResult> {
    return this.repository.closeExecution(executionId);
  }

  runtimeStatus(): WorkflowGateStatus {
    return this.gate.status();
  }

  async handleBackground(input: {
    trigger: TriggerBinding;
    event: BackgroundWorkflowEvent;
    accept: () => Promise<WorkflowExecutionRecord | null>;
    guard: (executionId: string) => Promise<string | null>;
    afterSend?: (executionId: string, knownFailed: boolean) => Promise<void>;
    commitSend?: (
      executionId: string,
      deliveryId: string,
    ) => Promise<string | null>;
  }): Promise<void> {
    await this.gate.run(
      async () => {
        const execution = await input.accept();
        if (!execution) return;
        await this.run(
          execution,
          input.trigger,
          execution.triggerEvent ?? input.event,
          () => input.guard(execution.id),
          input.commitSend
            ? (deliveryId) => input.commitSend!(execution.id, deliveryId)
            : undefined,
          input.afterSend
            ? (knownFailed) => input.afterSend!(execution.id, knownFailed)
            : undefined,
        );
      },
      executionIsolationKey(
        input.trigger.workflowId,
        input.event.provider,
        input.event.chat.providerChatId,
      ),
    );
  }

  private async run(
    execution: WorkflowExecutionRecord,
    trigger: TriggerBinding,
    envelope: WorkflowEvent,
    idleGuard?: () => Promise<string | null>,
    commitScheduledSend?: (deliveryId: string) => Promise<string | null>,
    afterScheduledSend?: (knownFailed: boolean) => Promise<void>,
  ): Promise<void> {
    const definition = trigger.definition;
    const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
    const history: ContextMessage[] = [];
    let historyCoverage: HistoryCoverage | undefined;
    let contextIncompleteReasons: string[] | undefined;
    const participantIdentities = {};
    const outputs: Record<string, Record<string, unknown>> = {};
    const timeZone =
      (isScheduledTaskEvent(envelope)
        ? envelope.scheduled.timeZone
        : undefined) ??
      (envelope.message === null
        ? trigger.definition.nodes.find((n) => n.type === "message-trigger")
            ?.config.idle?.timeZone
        : undefined) ??
      trigger.conditions.timeWindow?.timeZone ??
      this.timeZone;
    const priorNodes =
      envelope.message === null
        ? ((await this.repository.getExecution(execution.id))?.nodes ?? [])
        : [];
    const priorAttempts = new Map<string, number>();
    for (const node of priorNodes)
      priorAttempts.set(
        node.nodeId,
        Math.max(priorAttempts.get(node.nodeId) ?? 0, node.attempt),
      );
    let idleDecisionAccepted = false;
    let voiceTranscripts: ContextVoiceTranscript[] | undefined;
    let currentNodeId: string | null = definition.startNodeId;
    let steps = 0;

    while (currentNodeId !== null) {
      if (idleGuard) {
        const reason = await idleGuard();
        if (reason) {
          await this.repository.finishExecution(execution.id, "skipped", {
            code: reason,
            summary: reason,
          });
          return;
        }
      }
      steps += 1;
      if (steps > definition.maxSteps) {
        await this.repository.finishExecution(execution.id, "dead-lettered", {
          code: "WORKFLOW_STEP_LIMIT_EXHAUSTED",
          summary: "The workflow exceeded its configured step limit.",
        });
        return;
      }
      const node = nodes.get(currentNodeId);
      if (node === undefined) {
        await this.repository.finishExecution(execution.id, "failed", {
          code: "WORKFLOW_NODE_MISSING",
          summary: "The locked workflow references a missing node.",
        });
        return;
      }

      await this.repository.markExecutionRunning(execution.id, node.id);
      let handler: NodeHandler;
      let retry: NodeRetryPolicy;
      try {
        handler = this.registry.resolve(node);
        retry = handler.retryPolicy(node);
        if (isScheduledTaskEvent(envelope))
          retry = { ...retry, maxAttempts: Math.min(3, retry.maxAttempts) };
      } catch (error) {
        const workflowError = safeError(error);
        await this.repository.finishExecution(
          execution.id,
          workflowError.retryable || workflowError.requiresManualRecovery
            ? "dead-lettered"
            : "failed",
          { code: workflowError.code, summary: workflowError.message },
        );
        return;
      }
      let finalError: WorkflowExecutionError | null = null;

      for (let attempt = 1; attempt <= retry.maxAttempts; attempt += 1) {
        const nodeExecutionId = await this.repository.startNodeExecution({
          executionId: execution.id,
          node,
          attempt: attempt + (priorAttempts.get(node.id) ?? 0),
          inputSummary: {
            eventId: envelope.eventId,
            triggerType: triggerType(envelope),
            ...(node.type === "message-trigger"
              ? { matchSource: execution.messageMatchSource ?? null }
              : {}),
            contentType: envelope.message?.contentType ?? null,
            hasText: envelope.message?.text != null,
            attachmentCount: envelope.message?.attachments.length ?? 0,
            linkPreviewStatus: envelope.message?.linkPreview.status ?? null,
            linkPreviewCount: envelope.message?.linkPreview.items.length ?? 0,
            historyMessageCount: history.length,
          },
        });

        try {
          const result = await handler.execute(node, {
            executionId: execution.id,
            workflowId: execution.workflowId,
            botIdentity: execution.botIdentity,
            correlationId: execution.correlationId,
            timeZone,
            envelope,
            get idleDecisionAccepted() {
              return idleDecisionAccepted;
            },
            set idleDecisionAccepted(value) {
              idleDecisionAccepted = value ?? false;
            },
            ...(idleGuard ? { beforeIdleSend: () => idleGuard() } : {}),
            ...(commitScheduledSend ? { commitScheduledSend } : {}),
            ...(afterScheduledSend ? { afterScheduledSend } : {}),
            history,
            get historyCoverage() {
              return historyCoverage;
            },
            set historyCoverage(value) {
              historyCoverage = value;
            },
            get contextIncompleteReasons() {
              return contextIncompleteReasons;
            },
            set contextIncompleteReasons(value) {
              contextIncompleteReasons = value;
            },
            participantIdentities,
            outputs,
            get voiceTranscripts() {
              return voiceTranscripts;
            },
            set voiceTranscripts(value) {
              voiceTranscripts = value;
            },
            contextSnapshot:
              (execution.contextSnapshot as ConversationContextSnapshot | null) ??
              null,
          });
          if (
            node.type === "load-context" &&
            result.outputSummary !== undefined
          ) {
            await this.repository.recordContextSnapshot?.(execution.id, {
              chatId: execution.contextSnapshot?.chatId ?? null,
              providerChatId: envelope.chat.providerChatId,
              triggerMessageIndex:
                execution.contextSnapshot?.triggerMessageIndex ?? null,
              authorAttributions:
                result.outputSummary.authorAttributions ?? null,
              attributionConflictCount:
                result.outputSummary.attributionConflictCount ?? 0,
              unknownSelfCount: result.outputSummary.unknownSelfCount ?? 0,
              ...((result.outputSummary.contextSnapshot as Record<
                string,
                unknown
              >) ?? {}),
              contextCharacters: result.outputSummary.contextCharacters ?? null,
              contextIncomplete:
                result.outputSummary.contextIncomplete ?? false,
              historyCoverage: result.outputSummary.historyCoverage ?? null,
              contextIncompleteReasons:
                result.outputSummary.contextIncompleteReasons ?? [],
              truncatedMessageCount:
                result.outputSummary.truncatedMessageCount ?? 0,
            });
          }
          await this.repository.finishNodeExecution({
            nodeExecutionId,
            status: result.status,
            outputSummary: result.outputSummary,
          });
          outputs[node.id] = {
            ...result.outputSummary,
            ...(result.outputs ?? {}),
          };
          if (result.completionStatus !== undefined) {
            await this.repository.finishExecution(
              execution.id,
              result.completionStatus,
            );
            return;
          }
          currentNodeId = result.nextNodeId;
          finalError = null;
          break;
        } catch (error) {
          const workflowError = safeError(error);
          finalError = workflowError;
          await this.repository.finishNodeExecution({
            nodeExecutionId,
            status: "failed",
            ...(workflowError.outputSummary
              ? { outputSummary: workflowError.outputSummary }
              : {}),
            error: {
              code: workflowError.code,
              summary: workflowError.message,
              retryable: workflowError.retryable,
            },
          });

          if (!workflowError.retryable || attempt >= retry.maxAttempts) {
            break;
          }
          const waitMs = retry.initialDelayMs * 2 ** (attempt - 1);
          const nextRetryAt = new Date(Date.now() + waitMs);
          await this.repository.markExecutionRetrying(
            execution.id,
            node.id,
            nextRetryAt,
            workflowError.code,
          );
          await delay(waitMs);
          const resumed = await this.repository.resumeExecutionRetry(
            execution.id,
            node.id,
            nextRetryAt,
          );
          if (!resumed) return;
        }
      }

      if (finalError !== null) {
        const failureTarget = handler.failureTarget(node);
        if (failureTarget !== null && !finalError.requiresManualRecovery) {
          currentNodeId = failureTarget;
          continue;
        }
        await this.repository.finishExecution(
          execution.id,
          finalError.retryable || finalError.requiresManualRecovery
            ? "dead-lettered"
            : "failed",
          { code: finalError.code, summary: finalError.message },
        );
        return;
      }
    }

    await this.repository.finishExecution(execution.id, "failed", {
      code: "WORKFLOW_ENDED_WITHOUT_END_NODE",
      summary: "The workflow ended without an explicit end node.",
    });
  }
}
