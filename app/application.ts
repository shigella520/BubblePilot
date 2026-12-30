import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import fastifySwagger from "@fastify/swagger";
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyRequest,
} from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { ZodError } from "zod";

import type { AgentSettingsService } from "../modules/ai/agent-settings-service.js";
import type { AiManagementService } from "../modules/ai/ai-management-service.js";
import type { AiRawRequestStore } from "../modules/ai/ai-raw-request-store.js";
import type { AiRepository } from "../modules/ai/ai-repository.js";
import type { ImageInputSettingsService } from "../modules/ai/image-input-settings-service.js";
import type { ImageSummaryRepository } from "../modules/ai/image-summary-repository.js";
import type {
  ImageSummaryScheduler,
  ImageSummaryWorker,
} from "../modules/ai/image-summary-service.js";
import type { NativeImageInputService } from "../modules/ai/native-image-input.js";
import type { WebSearchSettingsService } from "../modules/ai/web-search-settings-service.js";
import type { WebSearchTool } from "../modules/ai/web-search-tool.js";
import type {
  ArchiveRepository,
  AutomationOutcome,
} from "../modules/archive/archive-repository.js";
import type { MessageRetentionWorker } from "../modules/archive/message-retention-service.js";
import type { MessageRevisionService } from "../modules/archive/message-revision-service.js";
import type { AuthService } from "../modules/auth/auth-service.js";
import type {
  AdminPrincipal,
  AdminSessionView,
  AuditOutcome,
} from "../modules/auth/auth-types.js";
import type { DataExportRepository } from "../modules/export/export-repository.js";
import type { DataExportService } from "../modules/export/export-service.js";
import type { GeneratedImageDelivery } from "../modules/generated-images/image-delivery.js";
import { registerGeneratedImageRoutes } from "../modules/generated-images/image-routes.js";
import type { BotIdentityService } from "../modules/identity/bot-identity-service.js";
import type { InteractionPolicyService } from "../modules/capabilities/index.js";
import type { InviteService } from "../modules/invites/index.js";
import { IngestionService } from "../modules/ingestion/ingestion-service.js";
import type { LinkPreviewEnricher } from "../modules/integrations/bluebubbles/link-preview-enricher.js";
import {
  MessageReconciler,
  type MessageReconcilerDependencies,
} from "../modules/integrations/bluebubbles/message-reconciler.js";
import {
  registerAsrProviderRoutes,
  type AsrProviderService,
  type TranscriptRepository,
} from "../modules/speech/index.js";
import type { AttachmentDownloader } from "../modules/attachments/index.js";
import { registerBlueBubblesSettingsRoutes } from "../modules/integrations/bluebubbles/settings-routes.js";
import type { BlueBubblesSettingsService } from "../modules/integrations/bluebubbles/settings-service.js";
import { BlueBubblesWebhookAdapter } from "../modules/integrations/bluebubbles/webhook-adapter.js";
import type { DataRetentionSettingsRepository } from "../modules/maintenance/data-retention-settings.js";
import type { MemeDeliveryService } from "../modules/memes/meme-delivery-service.js";
import {
  registerMemeDeliveryRoutes,
  registerMemeRoutes,
} from "../modules/memes/meme-routes.js";
import type { MemeService } from "../modules/memes/meme-service.js";
import type { MemoryService } from "../modules/memory/memory-service.js";
import {
  registerRoleMemoryRoutes,
  type RoleMemoryScheduler,
  type RoleMemoryService,
} from "../modules/role-memory/index.js";
import { registerPluginRoutes } from "../modules/plugins/plugin-routes.js";
import type { PluginService } from "../modules/plugins/plugin-service.js";
import { FixedWindowRateLimiter } from "../modules/reliability/rate-limiter.js";
import {
  TaskError,
  taskErrorMessage,
} from "../modules/scheduled-tasks/task-policy.js";
import { registerScheduledTaskRoutes } from "../modules/scheduled-tasks/task-routes.js";
import type { TaskScheduler } from "../modules/scheduled-tasks/task-scheduler.js";
import type { TaskService } from "../modules/scheduled-tasks/task-service.js";
import { sha256 } from "../modules/shared/canonical-json.js";
import { PeriodicRecoveryLoop } from "../modules/shared/outbound-reply-delivery.js";
import { ApplicationError } from "../modules/shared/errors.js";
import {
  createHttpRouteKit,
  type RouteAuditSpec,
} from "../modules/shared/http-route.js";
import type { NetworkSettings } from "../modules/shared/network-settings.js";
import { readBearerToken, secretsEqual } from "../modules/shared/security.js";
import type { ContextSettingsService } from "../modules/workflow/context-settings-service.js";
import type { ConversationContextService } from "../modules/workflow/conversation-context-service.js";
import type { WorkflowExecutionDispatcher } from "../modules/workflow/execution-dispatcher.js";
import { WorkflowCapacityError } from "../modules/workflow/execution-gate.js";
import type { IdleScheduler } from "../modules/workflow/idle-scheduler.js";
import {
  InboundAutomation,
  type PendingAutomationStore,
} from "../modules/workflow/inbound-automation.js";
import type {
  AutomationResult,
  MessageAutomation,
} from "../modules/workflow/workflow-engine.js";
import type { WorkflowRepository } from "../modules/workflow/workflow-repository.js";
import type { AppConfig } from "./config.js";
import { registerAiRoutes } from "./routes/ai-routes.js";
import { registerArchiveRoutes } from "./routes/archive-routes.js";
import { registerAuthRoutes } from "./routes/auth-routes.js";
import { registerBotIdentityRoutes } from "./routes/bot-identity-routes.js";
import { registerInteractionPolicyRoutes } from "./routes/interaction-policy-routes.js";
import { registerInviteRoutes } from "./routes/invite-routes.js";
import {
  adminSessionCookieName,
  firstHeader,
  readCookie,
  type AppRouteContext,
} from "./routes/context.js";
import { registerExecutionRoutes } from "./routes/execution-routes.js";
import { registerExportRoutes } from "./routes/export-routes.js";
import { registerMemoryAndSystemRoutes } from "./routes/memory-routes.js";
import { registerWorkflowRoutes } from "./routes/workflow-routes.js";

export interface ApplicationOptions {
  networkSettings?: NetworkSettings;
  memes?: MemeService;
  plugins?: PluginService;
  memeDelivery?: MemeDeliveryService;
  imageDelivery?: GeneratedImageDelivery;
  botIdentity?: BotIdentityService;
  invites?: InviteService;
  interactionPolicies?: InteractionPolicyService;
  memory?: MemoryService;
  dataRetention?: DataRetentionSettingsRepository;
  /**
   * Background webhook automation (answer after archiving, re-dispatch
   * pending events). Without it the webhook waits for automation inline.
   */
  inboundAutomation?: {
    store: Pick<PendingAutomationStore, "save" | "due" | "expire">;
    windowMs?: number;
    intervalMs?: number;
  };
  /**
   * Reconciliation of messages BlueBubbles did not push
   * (doc/迭代需求-消息补录对账.md). Ingest mode needs `inboundAutomation`.
   */
  messageReconcile?: Omit<
    MessageReconcilerDependencies,
    "ingest" | "automate" | "recordOutcome" | "prepare" | "log"
  >;
  logger?: boolean;
  webRoot?: string | false;
  auth?: AuthService;
  ai?: {
    repository: AiRepository;
    management: AiManagementService;
    searchTool?: WebSearchTool;
    agentSettings?: AgentSettingsService;
    searchSettings?: WebSearchSettingsService;
    imageInputSettings?: ImageInputSettingsService;
    rawRequestStore?: AiRawRequestStore;
    contextSettings?: ContextSettingsService;
  };
  workflow?: {
    repository: WorkflowRepository;
    engine: MessageAutomation;
    idleScheduler?: IdleScheduler;
    tasks?: TaskService;
    taskScheduler?: TaskScheduler;
    dispatcher?: WorkflowExecutionDispatcher;
    contextState?: {
      close(): Promise<void>;
    };
    conversationContext?: ConversationContextService;
  };
  dataExport?: {
    repository: DataExportRepository;
    service: DataExportService;
  };
  blueBubbles?: {
    settings: BlueBubblesSettingsService;
    linkPreviewEnricher?: LinkPreviewEnricher;
    revisions?: MessageRevisionService;
  };
  messageRetention?: MessageRetentionWorker;
  speech?: {
    providers: AsrProviderService;
    transcripts?: Pick<TranscriptRepository, "listForMessageIds">;
    audioDownloader?: AttachmentDownloader;
  };
  roleMemory?: {
    service: RoleMemoryService;
    scheduler?: RoleMemoryScheduler;
  };
  imageSummary?: {
    scheduler: ImageSummaryScheduler;
    worker: ImageSummaryWorker;
    repository: ImageSummaryRepository;
    imageInput: NativeImageInputService;
  };
}

function webhookToken(request: FastifyRequest): string | undefined {
  const headerToken = firstHeader(
    request.headers["x-bubblepilot-webhook-secret"],
  );
  if (headerToken !== undefined) {
    return headerToken;
  }

  if (
    request.query !== null &&
    typeof request.query === "object" &&
    "token" in request.query
  ) {
    const token = (request.query as { token?: unknown }).token;
    return typeof token === "string" ? token : undefined;
  }

  return undefined;
}

function clientErrorStatus(error: unknown): number | null {
  if (error === null || typeof error !== "object" || !("statusCode" in error)) {
    return null;
  }

  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === "number" && statusCode >= 400 && statusCode < 500
    ? statusCode
    : null;
}

export function buildApplication(
  config: AppConfig,
  repository: ArchiveRepository,
  options: ApplicationOptions = {},
): FastifyInstance {
  const application = Fastify({
    bodyLimit: config.webhookBodyLimitBytes,
    genReqId: () => randomUUID(),
    logController: new LogController({ disableRequestLogging: true }),
    logger: options.logger ?? { level: config.logLevel },
  });
  application.setValidatorCompiler(validatorCompiler);
  void application.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "BubblePilot API",
        version: "3.1.0",
      },
    },
    transform: jsonSchemaTransform,
  });
  const webRoot = options.webRoot ?? resolve(process.cwd(), "public");
  if (webRoot !== false && existsSync(webRoot)) {
    void application.register(fastifyStatic, {
      root: webRoot,
      prefix: "/",
      index: ["index.html"],
      wildcard: false,
      dotfiles: "ignore",
    });
  }

  const ingestion = new IngestionService(
    new BlueBubblesWebhookAdapter(),
    repository,
    config.monitoredChatIds,
    options.blueBubbles?.linkPreviewEnricher,
    options.imageSummary?.scheduler,
    options.workflow?.conversationContext,
    options.ai?.contextSettings,
    options.blueBubbles?.revisions,
    options.invites,
  );
  const inboundAutomation =
    options.inboundAutomation !== undefined && options.workflow !== undefined
      ? new InboundAutomation({
          store: options.inboundAutomation.store,
          prepare: (envelope, messageId) =>
            ingestion.prepareAutomation(envelope, messageId),
          dispatch: (envelope, dispatchOptions) =>
            options.workflow!.dispatcher === undefined
              ? options.workflow!.engine.handleMessage(
                  envelope,
                  dispatchOptions,
                )
              : options.workflow!.dispatcher.dispatch(
                  envelope,
                  dispatchOptions,
                ),
          record: (provider, eventId, outcome, replyWake) =>
            repository.recordAutomationOutcome(
              provider,
              eventId,
              outcome,
              replyWake,
            ),
          log: (level, details, message) =>
            application.log[level](details, message),
          ...(options.inboundAutomation.windowMs === undefined
            ? {}
            : { windowMs: options.inboundAutomation.windowMs }),
          ...(options.inboundAutomation.intervalMs === undefined
            ? {}
            : { intervalMs: options.inboundAutomation.intervalMs }),
        })
      : undefined;
  if (inboundAutomation) inboundAutomations.set(application, inboundAutomation);

  const reconcile = options.messageReconcile;
  const messageReconciler =
    reconcile === undefined || reconcile.mode === "off"
      ? undefined
      : new MessageReconciler({
          ...reconcile,
          ingest: (payload, correlationId) =>
            ingestion.ingest(payload, correlationId, {
              deferPreparation: true,
            }),
          automate: async (pending) => {
            if (inboundAutomation) await inboundAutomation.accept(pending);
            else
              await repository.recordAutomationOutcome(
                pending.provider,
                pending.eventId,
                "not-evaluated",
              );
          },
          recordOutcome: (provider, eventId, outcome) =>
            repository.recordAutomationOutcome(provider, eventId, outcome),
          prepare: (envelope, messageId) =>
            ingestion.prepareAutomation(envelope, messageId),
          log: (level, details, message) =>
            application.log[level](details, message),
        });
  if (messageReconciler) messageReconcilers.set(application, messageReconciler);

  const adminRateLimiter = new FixedWindowRateLimiter(
    config.adminRateLimitMax,
    config.rateLimitWindowSeconds * 1_000,
  );
  const webhookRateLimiter = new FixedWindowRateLimiter(
    config.webhookRateLimitMax,
    config.rateLimitWindowSeconds * 1_000,
  );

  const deliveryRecovery =
    options.memeDelivery || options.imageDelivery
      ? new PeriodicRecoveryLoop(async () => {
          await options.imageDelivery?.recover();
          await options.memeDelivery?.recover();
        })
      : undefined;
  application.addHook("onReady", () => {
    inboundAutomation?.start();
    messageReconciler?.start();
    options.blueBubbles?.revisions?.start();
    options.memory?.start();
    options.memes?.start();
    deliveryRecovery?.start();
    options.messageRetention?.start();
    options.imageSummary?.worker.start();
  });

  const fingerprint = (request: FastifyRequest): string =>
    sha256(
      `${request.ip}\n${firstHeader(request.headers["user-agent"]) ?? ""}`,
    );
  const enforceRateLimit = (
    request: FastifyRequest,
    limiter: FixedWindowRateLimiter,
  ): void => {
    const decision = limiter.consume(fingerprint(request));
    if (!decision.allowed) {
      throw new ApplicationError(
        "RATE_LIMITED",
        `Too many requests; retry after ${decision.retryAfterSeconds} seconds.`,
        429,
      );
    }
  };

  application.setErrorHandler((error, request, reply) => {
    if (
      error instanceof Error &&
      error.message === "TASK_CHAT_WORKFLOW_CONFLICT"
    )
      return reply.status(409).send({
        error: {
          code: "TASK_CHAT_WORKFLOW_CONFLICT",
          message: "此聊天已绑定其他提醒工作流。",
          correlationId: request.id,
        },
      });
    if (error instanceof TaskError)
      return reply.status(error.code === "TASK_NOT_FOUND" ? 404 : 409).send({
        error: {
          code: error.code,
          message: taskErrorMessage(error.code),
          correlationId: request.id,
        },
      });
    if (error instanceof WorkflowCapacityError) {
      void reply.status(503).send({
        error: {
          code: error.code,
          message: error.message,
          correlationId: request.id,
        },
      });
      return;
    }
    if (error instanceof ApplicationError) {
      void reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          correlationId: request.id,
        },
      });
      return;
    }
    if (
      error instanceof ZodError ||
      hasZodFastifySchemaValidationErrors(error)
    ) {
      void reply.status(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "The request parameters are invalid.",
          correlationId: request.id,
        },
      });
      return;
    }
    const statusCode = clientErrorStatus(error);
    if (statusCode !== null) {
      void reply.status(statusCode).send({
        error: {
          code:
            statusCode === 413
              ? "WEBHOOK_PAYLOAD_TOO_LARGE"
              : "INVALID_REQUEST",
          message:
            statusCode === 413
              ? "The request body exceeds the configured limit."
              : "The request could not be parsed.",
          correlationId: request.id,
        },
      });
      return;
    }
    request.log.error(
      { err: error, correlationId: request.id },
      "Request failed",
    );
    void reply.status(500).send({
      error: {
        code: "INTERNAL_ERROR",
        message: "The request could not be completed.",
        correlationId: request.id,
      },
    });
  });

  const principals = new WeakMap<FastifyRequest, AdminPrincipal>();
  const sessionViews = new WeakMap<FastifyRequest, AdminSessionView>();
  const sensitiveAudits = new WeakMap<FastifyRequest, RouteAuditSpec>();

  const audit = async (
    request: FastifyRequest,
    action: string,
    targetType: string,
    targetId: string | null,
    outcome: AuditOutcome,
    principal: AdminPrincipal | null = principals.get(request) ?? null,
    metadata: Readonly<Record<string, string | number | boolean | null>> = {},
  ): Promise<void> => {
    if (options.auth === undefined) {
      return;
    }
    await options.auth.recordAudit({
      actorType:
        principal === null
          ? "anonymous"
          : principal.kind === "api-token"
            ? "api-token"
            : "session",
      actorSessionId:
        principal?.kind === "session" ? principal.sessionId : null,
      action,
      targetType,
      targetId,
      outcome,
      correlationId: request.id,
      metadata,
    });
  };

  const requireAdmin = async (request: FastifyRequest): Promise<void> => {
    enforceRateLimit(request, adminRateLimiter);
    const candidate = readBearerToken(request.headers.authorization);
    if (secretsEqual(candidate, config.apiAccessToken)) {
      principals.set(request, { kind: "api-token" });
      return;
    }

    const token = readCookie(request.headers.cookie, adminSessionCookieName);
    const authenticated =
      token === undefined || options.auth === undefined
        ? null
        : await options.auth.authenticate(token);
    if (authenticated === null) {
      throw new ApplicationError(
        "UNAUTHORIZED",
        "An authenticated admin session is required.",
        401,
      );
    }
    principals.set(request, {
      kind: "session",
      sessionId: authenticated.sessionId,
    });
    sessionViews.set(request, authenticated.session);
  };

  const requireSession = async (request: FastifyRequest): Promise<void> => {
    enforceRateLimit(request, adminRateLimiter);
    const token = readCookie(request.headers.cookie, adminSessionCookieName);
    const authenticated =
      token === undefined || options.auth === undefined
        ? null
        : await options.auth.authenticate(token);
    if (authenticated === null) {
      throw new ApplicationError(
        "UNAUTHORIZED",
        "An authenticated admin session is required.",
        401,
      );
    }
    principals.set(request, {
      kind: "session",
      sessionId: authenticated.sessionId,
    });
    sessionViews.set(request, authenticated.session);
  };

  const requireSensitive =
    (action: string, targetType: string) =>
    async (request: FastifyRequest): Promise<void> => {
      await requireAdmin(request);
      const principal = principals.get(request);
      if (
        principal?.kind === "session" &&
        options.auth !== undefined &&
        !(await options.auth.hasSensitiveGrant(principal.sessionId))
      ) {
        await audit(request, action, targetType, null, "denied", principal, {
          reason: "sensitive-auth-required",
        });
        throw new ApplicationError(
          "SENSITIVE_AUTH_REQUIRED",
          "Sensitive operation verification is required.",
          403,
        );
      }
      sensitiveAudits.set(request, { action, targetType });
    };

  const requireAuditedAdmin =
    (action: string, targetType: string) =>
    async (request: FastifyRequest): Promise<void> => {
      await requireAdmin(request);
      sensitiveAudits.set(request, { action, targetType });
    };

  void application.register((scoped, _opts, done) => {
    const kit = createHttpRouteKit(
      scoped,
      {
        requireAdmin,
        requireSession,
        requireSensitive,
        requireAuditedAdmin,
      },
      (request, spec) => {
        sensitiveAudits.set(request, spec);
      },
    );

    kit.route({
      method: "get",
      url: "/health/live",
      access: "public",
      handler: () => ({ status: "ok" }),
    });

    kit.route({
      method: "get",
      url: "/health/ready",
      access: "public",
      handler: async (_request, reply) => {
        const states = await Promise.all([
          repository.isReady(),
          options.auth?.isReady() ?? Promise.resolve(true),
          options.workflow?.repository.isReady() ?? Promise.resolve(true),
          options.ai?.repository.isReady() ?? Promise.resolve(true),
          options.ai?.agentSettings?.repository.isReady() ??
            Promise.resolve(true),
          options.ai?.searchSettings?.repository.isReady() ??
            Promise.resolve(true),
          options.ai?.imageInputSettings?.repository.isReady() ??
            Promise.resolve(true),
          options.ai?.contextSettings?.repository.isReady() ??
            Promise.resolve(true),
          options.dataExport?.repository.isReady() ?? Promise.resolve(true),
          options.invites?.repository.isReady() ?? Promise.resolve(true),
          options.interactionPolicies?.repository.isReady() ??
            Promise.resolve(true),
          options.blueBubbles?.settings.repository.isReady() ??
            Promise.resolve(true),
        ]);
        const ready = states.every(Boolean);
        return reply
          .status(ready ? 200 : 503)
          .send({ status: ready ? "ready" : "unavailable" });
      },
    });

    kit.route({
      method: "post",
      url: "/api/v1/webhooks/bluebubbles",
      access: "public",
      handler: async (request, reply) => {
        enforceRateLimit(request, webhookRateLimiter);
        const webhookAuthenticated =
          options.blueBubbles === undefined
            ? secretsEqual(
                webhookToken(request),
                config.blueBubblesWebhookSecret,
              )
            : await options.blueBubbles.settings.verifyWebhookSecret(
                webhookToken(request),
              );
        if (!webhookAuthenticated) {
          throw new ApplicationError(
            "INVALID_WEBHOOK_SECRET",
            "Webhook authentication failed.",
            401,
          );
        }

        const background = inboundAutomation !== undefined;
        const outcome = await ingestion.ingest(request.body, request.id, {
          deferPreparation: background,
        });
        let automation = {
          executionIds: [] as readonly string[],
          matchedTriggerIds: [] as readonly string[],
          activeTriggerCount: 0,
        } as AutomationResult;
        let automationOutcome = outcome.result.automationOutcome;
        if (outcome.inviteActivated) {
          automationOutcome = await repository.recordAutomationOutcome(
            "bluebubbles",
            outcome.result.eventId,
            "no-trigger-match",
          );
        } else if (outcome.automationEnvelope !== null && background) {
          await inboundAutomation.accept({
            provider: outcome.automationEnvelope.provider,
            eventId: outcome.result.eventId,
            messageId: outcome.result.messageId,
            envelope: outcome.automationEnvelope,
            ...(outcome.contextTrigger === undefined
              ? {}
              : { contextTrigger: outcome.contextTrigger }),
            retryPending: outcome.result.status === "duplicate",
          });
        } else if (outcome.automationEnvelope !== null) {
          let decision: AutomationOutcome;
          if (options.workflow === undefined) {
            decision = "not-evaluated";
          } else {
            const dispatchOptions = {
              ...(outcome.contextTrigger === undefined
                ? {}
                : { contextTrigger: outcome.contextTrigger }),
              ...(outcome.result.status === "duplicate"
                ? { retryPending: true }
                : {}),
            };
            automation = await (options.workflow.dispatcher === undefined
              ? options.workflow.engine.handleMessage(
                  outcome.automationEnvelope,
                  dispatchOptions,
                )
              : options.workflow.dispatcher.dispatch(
                  outcome.automationEnvelope,
                  dispatchOptions,
                ));
            decision =
              automation.activeTriggerCount === 0
                ? "no-active-triggers"
                : automation.matchedTriggerIds.length === 0
                  ? "no-trigger-match"
                  : "matched";
          }
          automationOutcome = await repository.recordAutomationOutcome(
            outcome.automationEnvelope.provider,
            outcome.result.eventId,
            decision,
            automation.replyWake,
          );
        }
        request.log.info(
          {
            correlationId: outcome.result.correlationId,
            eventId: outcome.result.eventId,
            ingestionStatus: outcome.result.status,
            automationOutcome,
            messageId: outcome.result.messageId,
            executionIds: automation.executionIds,
          },
          "BlueBubbles webhook processed",
        );

        return reply.status(202).send({
          data: {
            ...outcome.result,
            automationOutcome,
            executionIds: automation.executionIds,
            matchedTriggerIds: automation.matchedTriggerIds,
          },
        });
      },
    });

    const routeContext: AppRouteContext = {
      kit,
      config,
      repository,
      options,
      principals,
      sessionViews,
      messageReconciler,
      audit,
      recheckSensitive: (request, action, targetType) =>
        requireSensitive(action, targetType)(request),
      enforceAdminRateLimit: (request) =>
        enforceRateLimit(request, adminRateLimiter),
      fingerprint,
    };

    registerScheduledTaskRoutes(
      kit,
      () => options.workflow?.tasks,
      (request) => {
        const p = principals.get(request);
        return p?.kind === "session" ? p.sessionId : "api-token";
      },
    );
    registerMemoryAndSystemRoutes(routeContext);
    application.addHook("onClose", async () =>
      options.networkSettings?.close(),
    );

    if (options.plugins) {
      if (!options.memes) scoped.register(multipart);
      registerPluginRoutes(kit, options.plugins);
      application.addHook("onClose", async () => options.plugins?.close());
    }
    if (options.memes) registerMemeRoutes(kit, options.memes);
    if (options.imageDelivery)
      registerGeneratedImageRoutes(kit, options.imageDelivery.store);
    if (options.memeDelivery)
      registerMemeDeliveryRoutes(kit, options.memeDelivery);
    if (options.blueBubbles !== undefined)
      registerBlueBubblesSettingsRoutes(kit, options.blueBubbles.settings);
    if (options.speech !== undefined)
      registerAsrProviderRoutes(kit, options.speech.providers);
    if (options.roleMemory !== undefined)
      registerRoleMemoryRoutes(kit, options.roleMemory.service);

    registerAuthRoutes(routeContext);
    registerArchiveRoutes(routeContext);
    registerExportRoutes(routeContext);
    registerAiRoutes(routeContext);
    registerBotIdentityRoutes(routeContext);
    registerInviteRoutes(routeContext);
    registerInteractionPolicyRoutes(routeContext);
    registerWorkflowRoutes(routeContext);
    registerExecutionRoutes(routeContext);
    done();
  });

  application.addHook("onResponse", async (request, reply) => {
    const context = sensitiveAudits.get(request);
    if (context === undefined) {
      return;
    }
    const parameters =
      request.params !== null && typeof request.params === "object"
        ? Object.values(request.params).find(
            (value): value is string => typeof value === "string",
          )
        : undefined;
    await audit(
      request,
      context.action,
      context.targetType,
      parameters ?? null,
      reply.statusCode < 400 ? "succeeded" : "failed",
      undefined,
      { statusCode: reply.statusCode },
    );
  });

  application.addHook("onClose", async () => {
    await messageReconciler?.stop();
    await inboundAutomation?.stop();
    await options.workflow?.engine.close?.();
    // Queued events were rejected by the engine and stay pending for the
    // next process; wait for outcomes being recorded before closing pools.
    await inboundAutomation?.idle();
    await options.blueBubbles?.revisions?.stop();
    options.roleMemory?.scheduler?.stop();
    await options.memory?.stop();
    await options.imageSummary?.worker.stop();
    await deliveryRecovery?.stop();
    await options.memeDelivery?.stop();
    await options.imageDelivery?.stop();
    await options.memes?.stop();
    await options.memes?.repository.close();
    await options.messageRetention?.stop();
    await Promise.all([
      repository.close(),
      options.botIdentity?.close() ?? Promise.resolve(),
      options.invites?.repository.close() ?? Promise.resolve(),
      options.interactionPolicies?.repository.close() ?? Promise.resolve(),
      options.auth?.close() ?? Promise.resolve(),
      options.workflow?.repository.close() ?? Promise.resolve(),
      options.workflow?.contextState?.close() ?? Promise.resolve(),
      options.ai?.repository.close() ?? Promise.resolve(),
      options.ai?.agentSettings?.repository.close?.() ?? Promise.resolve(),
      options.ai?.searchSettings?.repository.close?.() ?? Promise.resolve(),
      options.ai?.imageInputSettings?.repository.close() ?? Promise.resolve(),
      options.ai?.contextSettings?.repository.close?.() ?? Promise.resolve(),
      options.dataExport?.repository.close() ?? Promise.resolve(),
      options.blueBubbles?.settings.repository.close() ?? Promise.resolve(),
      options.imageSummary?.repository.close() ?? Promise.resolve(),
    ]);
  });

  return application;
}

const messageReconcilers = new WeakMap<object, MessageReconciler>();
/** Message reconciler of an application, for tests. */
export function messageReconcilerOf(
  application: object,
): MessageReconciler | undefined {
  return messageReconcilers.get(application);
}

const inboundAutomations = new WeakMap<object, InboundAutomation>();
/** Background automation of an application, for shutdown and tests. */
export function inboundAutomationOf(
  application: object,
): InboundAutomation | undefined {
  return inboundAutomations.get(application);
}
