import { z } from "zod";

import {
  isAudioCandidate,
  type PolishedVoiceTranscriptView,
} from "../../modules/speech/index.js";
import { sha256 } from "../../modules/shared/canonical-json.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import { cursorPage, decodeCursor } from "../../modules/shared/pagination.js";
import { isScheduledTaskEvent } from "../../modules/workflow/workflow-event.js";
import type {
  ExecutionRecoveryClaim,
  WorkflowExecutionRecord,
  WorkflowExecutionStatus,
} from "../../modules/workflow/workflow-repository.js";
import {
  executionParametersSchema,
  pageQuerySchema,
  type AppRouteContext,
} from "./context.js";

const workflowExecutionStatusSchema = z.enum([
  "created",
  "running",
  "retrying",
  "succeeded",
  "skipped",
  "failed",
  "dead-lettered",
  "closed",
]);

const executionListQuerySchema = pageQuerySchema.extend({
  attention: z.enum(["unknown-outbound"]).optional(),
  status: z.string().min(1).max(200).optional(),
});

const executionAttemptParametersSchema = executionParametersSchema.extend({
  attemptId: z.string().uuid(),
});
const executionImageInputParametersSchema = executionParametersSchema.extend({
  imageInputId: z.string().uuid(),
});

function executionStatuses(
  value: string | undefined,
): WorkflowExecutionStatus[] {
  if (value === undefined) return [];
  return z
    .array(workflowExecutionStatusSchema)
    .min(1)
    .max(8)
    .parse([...new Set(value.split(",").map((status) => status.trim()))]);
}

function executionRecoveryError(
  result: Exclude<ExecutionRecoveryClaim, { status: "created" }>,
): never {
  if (result.status === "not-found") {
    throw new ApplicationError(
      "EXECUTION_NOT_FOUND",
      "The workflow execution does not exist.",
      404,
    );
  }
  const errors = {
    "execution-not-recoverable": [
      "EXECUTION_NOT_RECOVERABLE",
      "Only failed, dead-lettered, or stale retrying executions can be retried.",
    ],
    "execution-retry-still-active": [
      "EXECUTION_RETRY_STILL_ACTIVE",
      "The scheduled retry is still active and cannot be recovered manually yet.",
    ],
    "recovery-already-created": [
      "EXECUTION_RECOVERY_ALREADY_CREATED",
      "A recovery execution has already been created for this execution.",
    ],
    "recovery-already-running": [
      "EXECUTION_RECOVERY_ALREADY_RUNNING",
      "A recovery execution for this execution is still running.",
    ],
    "workflow-unavailable": [
      "EXECUTION_WORKFLOW_UNAVAILABLE",
      "The workflow is deleted or unavailable for re-execution with the latest definition.",
    ],
    "source-message-unavailable": [
      "EXECUTION_SOURCE_UNAVAILABLE",
      "The locked source message or workflow version is unavailable.",
    ],
    "outbound-result-unknown": [
      "EXECUTION_OUTBOUND_RESULT_UNKNOWN",
      "The outbound result is unknown and must not be resent blindly.",
    ],
    "outbound-already-confirmed": [
      "EXECUTION_OUTBOUND_ALREADY_CONFIRMED",
      "The execution already has a confirmed outbound delivery.",
    ],
  } as const;
  const [code, message] = errors[result.reason];
  throw new ApplicationError(code, message, 409);
}

function executionMetadata<T extends WorkflowExecutionRecord>(execution: T): T {
  return isScheduledTaskEvent(execution.triggerEvent)
    ? {
        ...execution,
        triggerEvent: {
          ...execution.triggerEvent,
          scheduled: {
            ...execution.triggerEvent.scheduled,
            content: "",
            requestSnapshot: "",
          },
        },
      }
    : execution;
}

export function registerExecutionRoutes(ctx: AppRouteContext): void {
  const workflowOptions = ctx.options.workflow;
  if (workflowOptions === undefined) return;
  const { repository, options, config, messageReconciler } = ctx;
  const workflowRepository = workflowOptions.repository;

  const executionDetail = async (executionId: string) => {
    const execution = await workflowRepository.getExecution(executionId);
    return execution === null
      ? null
      : {
          ...executionMetadata(execution),
          aiProviderAttempts: (
            (await options.ai?.repository.listAttempts(executionId)) ?? []
          ).map((attempt) => ({
            ...attempt,
            rawResponse: {
              status: options.ai?.rawRequestStore?.getResponse(
                executionId,
                attempt.diagnostics?.clientRequestId ?? "",
              )
                ? "available"
                : "unavailable",
            },
            rawRequest: options.ai?.rawRequestStore?.reference(
              executionId,
              attempt.diagnostics?.requestHash ?? "",
            ) ?? { status: "unavailable" as const },
          })),
          aiRouteTraces:
            (await options.ai?.repository.listRouteTraces({
              executionId,
            })) ?? [],
          aiToolExecutions:
            (await options.ai?.repository.listToolExecutions(executionId)) ??
            [],
          aiImageInputs:
            (await options.ai?.repository.listImageInputs(executionId)) ?? [],
        };
  };

  ctx.kit.route({
    method: "get",
    url: "/api/v1/executions",
    access: "admin",
    schema: { querystring: executionListQuerySchema },
    handler: async (request) => {
      const executions = await workflowRepository.listExecutions({
        limit: request.query.limit + 1,
        statuses: executionStatuses(request.query.status),
        ...(request.query.attention
          ? { attention: request.query.attention }
          : {}),
        cursor: decodeCursor(request.query.cursor),
      });
      return cursorPage(
        executions.map((execution) => ({
          ...executionMetadata(execution),
          calledModels: execution.calledModels ?? [],
        })),
        request.query.limit,
        (execution) => ({
          timestamp: execution.createdAt,
          id: execution.id,
        }),
      );
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/operations/status",
    access: "admin",
    handler: async () => {
      const now = Date.now();
      const since24h = new Date(now - 24 * 60 * 60 * 1_000);
      const [workflow, providers, reconciledDay] = await Promise.all([
        workflowRepository.getRuntimeSummary(
          new Date(now - config.staleRetrySeconds * 1_000),
          since24h,
        ),
        options.ai?.management.listProviders() ?? Promise.resolve([]),
        repository.countReconciledEvents(since24h),
      ]);
      const reconcileRuntime = messageReconciler?.status();
      const messageReconcile = {
        mode: reconcileRuntime?.mode ?? ("off" as const),
        last24h: reconciledDay,
        lastRunAt: reconcileRuntime?.lastRunAt ?? null,
        lastSuccessAt: reconcileRuntime?.lastSuccessAt ?? null,
        lastErrorAt: reconcileRuntime?.lastErrorAt ?? null,
        sinceStart: reconcileRuntime?.sinceStart ?? {
          reconciled: 0,
          late: 0,
          wouldReconcile: 0,
          failed: 0,
        },
      };
      const reconcileUnavailable =
        messageReconcile.lastErrorAt !== null &&
        (messageReconcile.lastSuccessAt === null ||
          messageReconcile.lastErrorAt > messageReconcile.lastSuccessAt);
      const executionGate = options.workflow?.engine.runtimeStatus() ?? {
        active: 0,
        queued: 0,
        maxConcurrency: config.workflowMaxConcurrency,
        queueCapacity: config.workflowQueueCapacity,
      };
      const degradedProviders = providers.filter(
        (provider) => provider.health.state !== "healthy",
      ).length;
      const messageRetention = options.messageRetention?.runtimeStatus() ?? {
        enabled: false as const,
        retentionDays: config.messageRetentionDays,
      };
      const messageRetentionFailed =
        messageRetention.enabled &&
        messageRetention.lastErrorAt !== null &&
        (messageRetention.lastSuccessAt === null ||
          messageRetention.lastErrorAt > messageRetention.lastSuccessAt);
      const alerts = [
        ...(workflow.executions.failed > 0
          ? [
              {
                code: "FAILED_EXECUTIONS",
                severity: "warning" as const,
                count: workflow.executions.failed,
              },
            ]
          : []),
        ...(workflow.executions.deadLettered > 0
          ? [
              {
                code: "DEAD_LETTERED_EXECUTIONS",
                severity: "warning" as const,
                count: workflow.executions.deadLettered,
              },
            ]
          : []),
        ...(workflow.executions.staleRetrying > 0
          ? [
              {
                code: "STALE_RETRYING_EXECUTIONS",
                severity: "critical" as const,
                count: workflow.executions.staleRetrying,
              },
            ]
          : []),
        ...(workflow.outbound.unknown > 0
          ? [
              {
                code: "UNKNOWN_OUTBOUND_DELIVERIES",
                severity: "critical" as const,
                count: workflow.outbound.unknown,
              },
            ]
          : []),
        ...(degradedProviders > 0
          ? [
              {
                code: "DEGRADED_AI_PROVIDERS",
                severity: "warning" as const,
                count: degradedProviders,
              },
            ]
          : []),
        ...(executionGate.queued >= executionGate.queueCapacity &&
        executionGate.queueCapacity > 0
          ? [
              {
                code: "WORKFLOW_QUEUE_SATURATED",
                severity: "critical" as const,
                count: executionGate.queued,
              },
            ]
          : []),
        ...(reconcileUnavailable
          ? [
              {
                code: "MESSAGE_RECONCILE_UNAVAILABLE",
                severity: "warning" as const,
                count: 1,
              },
            ]
          : []),
        ...(messageRetentionFailed
          ? [
              {
                code: "MESSAGE_RETENTION_FAILED",
                severity: "critical" as const,
                count: 1,
              },
            ]
          : []),
        ...(messageRetention.enabled && messageRetention.batchLimitReached
          ? [
              {
                code: "MESSAGE_RETENTION_BACKLOG",
                severity: "warning" as const,
                count: messageRetention.lastRedactedCount,
              },
            ]
          : []),
      ];
      return {
        data: {
          status: alerts.some((alert) => alert.severity === "critical")
            ? "critical"
            : alerts.length > 0
              ? "attention"
              : "healthy",
          checkedAt: new Date().toISOString(),
          workflow,
          executionGate,
          aiProviders: {
            configured: providers.length,
            degraded: degradedProviders,
          },
          messageRetention,
          messageReconcile,
          alerts,
        },
      };
    },
  });

  const findExecutionAttempt = async (
    executionId: string,
    attemptId: string,
  ) => {
    const execution = await workflowRepository.getExecution(executionId);
    if (execution === null) {
      throw new ApplicationError(
        "EXECUTION_NOT_FOUND",
        "The workflow execution does not exist.",
        404,
      );
    }
    const attempt = (
      (await options.ai?.repository.listAttempts(executionId)) ?? []
    ).find((candidate) => candidate.id === attemptId);
    if (attempt === undefined) {
      throw new ApplicationError(
        "AI_PROVIDER_ATTEMPT_NOT_FOUND",
        "The AI provider attempt does not exist in this execution.",
        404,
      );
    }
    return attempt;
  };

  ctx.kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId",
    access: "admin",
    schema: { params: executionParametersSchema },
    handler: async (request) => {
      const execution = await executionDetail(request.params.executionId);
      if (execution === null) {
        throw new ApplicationError(
          "EXECUTION_NOT_FOUND",
          "The workflow execution does not exist.",
          404,
        );
      }
      return { data: execution };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId/source-message",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "workflow-execution" },
    schema: { params: executionParametersSchema },
    handler: async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const execution = await workflowRepository.getExecution(
        request.params.executionId,
      );
      if (!execution) {
        throw new ApplicationError(
          "EXECUTION_NOT_FOUND",
          "执行记录不存在。",
          404,
        );
      }
      const archived =
        !execution.triggerEvent && execution.sourceMessageId
          ? await repository.findMessage(execution.sourceMessageId)
          : null;
      if (!archived || archived.contentRedactedAt !== null) {
        throw new ApplicationError(
          "EXECUTION_SOURCE_UNAVAILABLE",
          "触发消息不可用：可能未关联、已清理或所属聊天已停用；调度执行没有入站触发消息。",
          404,
        );
      }
      const transcriptsByMessage =
        options.speech?.transcripts === undefined ||
        (archived.revisionState ?? "active") !== "active"
          ? new Map<string, readonly PolishedVoiceTranscriptView[]>()
          : await options.speech.transcripts.listForMessageIds([archived.id]);
      // A slow archive read must not outlive the sensitive authorization.
      await ctx.recheckSensitive(
        request,
        "message.content.view",
        "workflow-execution",
      );
      return {
        data: {
          messageId: archived.id,
          sentAt: archived.sentAt,
          senderId: archived.senderId,
          body: archived.body,
          retractedBody: archived.retractedBody ?? null,
          revisionState: archived.revisionState ?? "active",
          editedAt: archived.editedAt ?? null,
          attachments: archived.attachments.map(
            (attachment, attachmentIndex) => ({
              attachmentIndex,
              fileName: attachment.fileName,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
              isAudio: isAudioCandidate(attachment),
            }),
          ),
          voiceTranscripts: transcriptsByMessage.get(archived.id) ?? [],
        },
      };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId/image-inputs/:imageInputId/source",
    access: "sensitive",
    audit: { action: "message.content.view", targetType: "workflow-execution" },
    schema: { params: executionImageInputParametersSchema },
    handler: async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const { executionId, imageInputId } = request.params;
      const execution = await workflowRepository.getExecution(executionId);
      const image = execution
        ? (await options.ai?.repository.listImageInputs(executionId))?.find(
            (item) => item.id === imageInputId,
          )
        : undefined;
      const diagnostic = image?.diagnostics;
      const source =
        diagnostic?.version === 1
          ? await options.imageSummary?.imageInput.sources?.resolve(
              diagnostic.scope,
              diagnostic.providerMessageId,
              diagnostic.attachmentIndex,
              diagnostic.historical,
            )
          : null;
      const archived =
        source &&
        source.messageId === diagnostic?.messageId &&
        sha256(source.attachment.providerAttachmentId) === image?.sourceHash
          ? await repository.findMessage(source.messageId)
          : null;
      if (!archived || archived.contentRedactedAt !== null)
        throw new ApplicationError(
          "EXECUTION_IMAGE_SOURCE_UNAVAILABLE",
          "The image source is no longer available.",
          404,
        );
      const current = diagnostic
        ? await options.imageSummary?.imageInput.sources?.resolve(
            diagnostic.scope,
            diagnostic.providerMessageId,
            diagnostic.attachmentIndex,
            diagnostic.historical,
          )
        : null;
      if (
        !current ||
        current.messageId !== archived.id ||
        sha256(current.attachment.providerAttachmentId) !== image?.sourceHash
      )
        throw new ApplicationError(
          "EXECUTION_IMAGE_SOURCE_UNAVAILABLE",
          "The source is no longer available.",
          404,
        );
      await ctx.recheckSensitive(
        request,
        "message.content.view",
        "workflow-execution",
      );
      return {
        data: {
          messageId: archived.id,
          sentAt: archived.sentAt,
          senderId: archived.senderId,
          body: archived.body,
        },
      };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId/image-inputs/:imageInputId/preview",
    access: "sensitive",
    audit: {
      action: "execution.ai-request.view",
      targetType: "workflow-execution",
    },
    schema: { params: executionImageInputParametersSchema },
    handler: async (request, reply) => {
      reply
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
      const { executionId, imageInputId } = request.params;
      const execution = await workflowRepository.getExecution(executionId);
      const image = execution
        ? (await options.ai?.repository.listImageInputs(executionId))?.find(
            (item) => item.id === imageInputId,
          )
        : undefined;
      const loaded =
        image?.diagnostics && image.status === "succeeded"
          ? await options.imageSummary?.imageInput.preview(
              image.diagnostics,
              image.sourceHash,
            )
          : null;
      if (!loaded)
        throw new ApplicationError(
          "EXECUTION_IMAGE_UNAVAILABLE",
          "The recorded image cannot be restored: source access, content or hash is unavailable.",
          404,
        );
      // Recheck the sensitive session after potentially slow gateway IO.
      await ctx.recheckSensitive(
        request,
        "execution.ai-request.view",
        "workflow-execution",
      );
      if (reply.sent) return;
      const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/u.exec(
        loaded.part.dataUrl,
      );
      if (!match)
        throw new ApplicationError(
          "EXECUTION_IMAGE_UNAVAILABLE",
          "Image data is unavailable.",
          404,
        );
      return reply.type(match[1]!).send(Buffer.from(match[2]!, "base64"));
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId/ai-attempts/:attemptId/raw-request",
    access: "sensitive",
    audit: {
      action: "execution.ai-request.view",
      targetType: "workflow-execution",
    },
    schema: { params: executionAttemptParametersSchema },
    handler: async (request) => {
      const attempt = await findExecutionAttempt(
        request.params.executionId,
        request.params.attemptId,
      );
      const requestBody = options.ai?.rawRequestStore?.get(
        request.params.executionId,
        attempt.diagnostics?.requestHash ?? "",
      );
      if (requestBody === undefined || requestBody === null) {
        throw new ApplicationError(
          "AI_RAW_REQUEST_UNAVAILABLE",
          "The raw AI request is no longer available in this process.",
          404,
        );
      }
      return {
        data: {
          attemptId: attempt.id,
          requestHash: attempt.diagnostics?.requestHash ?? null,
          body: requestBody,
        },
      };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId/ai-attempts/:attemptId/raw-response",
    access: "sensitive",
    audit: {
      action: "execution.ai-response.view",
      targetType: "workflow-execution",
    },
    schema: { params: executionAttemptParametersSchema },
    handler: async (request) => {
      const attempt = await findExecutionAttempt(
        request.params.executionId,
        request.params.attemptId,
      );
      const responseBody = options.ai?.rawRequestStore?.getResponse(
        request.params.executionId,
        attempt.diagnostics?.clientRequestId ?? "",
      );
      if (responseBody === undefined || responseBody === null) {
        throw new ApplicationError(
          "AI_RAW_RESPONSE_UNAVAILABLE",
          "No raw AI response is retained in this process; it may not have been received or may have expired.",
          404,
        );
      }
      return {
        data: {
          attemptId: attempt.id,
          ...responseBody,
        },
      };
    },
  });

  const retryBodySchema = z
    .object({
      allowDuplicateDelivery: z.boolean().optional(),
      useLatestDefinition: z.boolean().optional(),
    })
    .strict();

  ctx.kit.route({
    method: "post",
    url: "/api/v1/executions/:executionId/retry",
    access: "sensitive",
    audit: { action: "execution.retry", targetType: "workflow-execution" },
    schema: { params: executionParametersSchema },
    handler: async (request, reply) => {
      const parsedBody =
        request.body === undefined || request.body === null
          ? {}
          : retryBodySchema.parse(request.body);
      const retryOptions = {
        ...(parsedBody.allowDuplicateDelivery !== undefined
          ? { allowDuplicateDelivery: parsedBody.allowDuplicateDelivery }
          : {}),
        ...(parsedBody.useLatestDefinition !== undefined
          ? { useLatestDefinition: parsedBody.useLatestDefinition }
          : {}),
      };
      const result = await options.workflow?.engine.retryExecution(
        request.params.executionId,
        request.id,
        new Date(Date.now() - config.staleRetrySeconds * 1_000),
        retryOptions,
      );
      if (result === undefined) {
        throw new ApplicationError(
          "EXECUTION_RECOVERY_UNAVAILABLE",
          "Workflow recovery is unavailable.",
          503,
        );
      }
      if (result.status !== "created") executionRecoveryError(result);
      const execution = await executionDetail(result.execution.id);
      return reply.status(201).send({ data: execution ?? result.execution });
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/executions/recovery/close",
    access: "sensitive",
    audit: { action: "execution.bulk-close", targetType: "workflow-execution" },
    handler: async () => {
      const result = await options.workflow?.engine.closeRecoveryQueue();
      if (result === undefined) {
        throw new ApplicationError(
          "EXECUTION_RECOVERY_UNAVAILABLE",
          "Workflow recovery is unavailable.",
          503,
        );
      }
      return { data: result };
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/executions/:executionId/close",
    access: "sensitive",
    audit: { action: "execution.close", targetType: "workflow-execution" },
    schema: { params: executionParametersSchema },
    handler: async (request) => {
      const result = await options.workflow?.engine.closeExecution(
        request.params.executionId,
      );
      if (result === undefined) {
        throw new ApplicationError(
          "EXECUTION_RECOVERY_UNAVAILABLE",
          "Workflow recovery is unavailable.",
          503,
        );
      }
      if (result.status === "not-found") {
        throw new ApplicationError(
          "EXECUTION_NOT_FOUND",
          "The workflow execution does not exist.",
          404,
        );
      }
      if (result.status === "conflict") {
        throw new ApplicationError(
          "EXECUTION_NOT_CLOSEABLE",
          "Only retrying, failed, or dead-lettered executions can be closed.",
          409,
        );
      }
      const execution = await executionDetail(result.execution.id);
      return { data: execution ?? result.execution };
    },
  });
}
