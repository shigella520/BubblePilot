import { z } from "zod";

import { normalizeWebSearchPolicy } from "../../modules/ai/web-search-policy.js";
import type { MessageEnvelope } from "../../modules/ingestion/message-envelope.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import { listActionBlockDefinitions } from "../../modules/workflow/action-blocks.js";
import { findPotentialTriggerConflicts } from "../../modules/workflow/trigger-conflicts.js";
import {
  matchTrigger,
  parseTriggerConditions,
} from "../../modules/workflow/trigger-matcher.js";
import { parseWorkflowDefinition } from "../../modules/workflow/workflow-definition.js";
import { validateWorkflowGraph } from "../../modules/workflow/workflow-graph.js";
import {
  exportWorkflowManifest,
  importWorkflowManifest,
  WorkflowManifestPreviewSigner,
  workflowManifestSchema,
  type WorkflowBindingCatalog,
  type WorkflowCapability,
} from "../../modules/workflow/workflow-manifest.js";
import {
  workflowParametersSchema,
  workflowVersionParametersSchema,
  type AppRouteContext,
} from "./context.js";

const triggerParametersSchema = z.object({ triggerId: z.string().uuid() });

const workflowBodySchema = z.object({
  name: z.string().min(1).max(120),
  definition: z.unknown(),
});

const workflowVersionBodySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  definition: z.unknown(),
});

const workflowManifestExportQuerySchema = z.object({
  mode: z.enum(["portable", "instance-bound"]).default("portable"),
});

const workflowManifestPreviewBodySchema = z.object({
  manifest: z.unknown(),
  bindings: z.record(z.string(), z.string().min(1)).default({}),
});

const workflowManifestImportBodySchema = workflowManifestPreviewBodySchema
  .extend({
    previewToken: z.string().min(1).max(4_096),
    mode: z.enum(["create", "new-version"]).default("create"),
    targetWorkflowId: z.string().uuid().optional(),
  })
  .superRefine((body, context) => {
    if (body.mode === "new-version" && body.targetWorkflowId === undefined) {
      context.addIssue({
        code: "custom",
        path: ["targetWorkflowId"],
        message: "targetWorkflowId is required for new-version imports.",
      });
    }
  });

const triggerBodySchema = z.object({
  name: z.string().min(1).max(120),
  workflowId: z.string().uuid(),
  workflowVersion: z.number().int().positive(),
  conditions: z.unknown(),
  includeFromMe: z.literal(false).default(false),
  enabled: z.boolean().default(false),
});

const triggerStatusBodySchema = z.object({ enabled: z.boolean() });
const triggerUpdateBodySchema = triggerBodySchema.pick({
  name: true,
  conditions: true,
  includeFromMe: true,
});

const triggerPreviewBodySchema = z.object({
  conditions: z.unknown(),
  includeFromMe: z.boolean().default(false),
  sample: z.object({
    providerChatId: z.string().min(1),
    senderId: z.string().nullable(),
    sentAt: z.string().datetime({ offset: true }).optional(),
    contentType: z.enum(["text", "attachment", "mixed", "unknown"]),
    text: z.string().nullable(),
    isFromMe: z.boolean().default(false),
    replyTarget: z
      .enum([
        "none",
        "same-workflow",
        "other-workflow",
        "participant",
        "unknown",
      ])
      .optional(),
  }),
});

function workflowDefinition(value: unknown) {
  try {
    return parseWorkflowDefinition(value);
  } catch (error) {
    throw new ApplicationError(
      "INVALID_WORKFLOW_DEFINITION",
      error instanceof Error ? error.message : "The workflow is invalid.",
      400,
      { cause: error },
    );
  }
}

function triggerConditions(value: unknown) {
  try {
    return parseTriggerConditions(value);
  } catch (error) {
    throw new ApplicationError(
      "INVALID_TRIGGER_CONDITIONS",
      error instanceof Error ? error.message : "The trigger is invalid.",
      400,
      { cause: error },
    );
  }
}

export function registerWorkflowRoutes(ctx: AppRouteContext): void {
  const { repository, options, config } = ctx;

  ctx.kit.route({
    method: "get",
    url: "/api/v1/settings/idle",
    access: "admin",
    handler: () => {
      if (!options.workflow?.idleScheduler)
        throw new ApplicationError(
          "IDLE_UNAVAILABLE",
          "Idle scheduling unavailable.",
          503,
        );
      return { data: options.workflow.idleScheduler.settings() };
    },
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/:workflowId/idle-history",
    access: "admin",
    handler: async (request) => {
      const { workflowId } = workflowParametersSchema.parse(request.params);
      const query = z
        .object({
          offset: z.coerce.number().int().min(0).max(100000).default(0),
          limit: z.coerce.number().int().min(1).max(50).default(20),
          chatId: z.string().max(200).optional(),
          status: z
            .enum([
              "created",
              "running",
              "retrying",
              "succeeded",
              "skipped",
              "failed",
              "dead-lettered",
              "closed",
              "unknown",
            ])
            .optional(),
        })
        .parse(request.query);
      if (!options.workflow?.idleScheduler)
        throw new ApplicationError(
          "IDLE_UNAVAILABLE",
          "Idle scheduling unavailable.",
          503,
        );
      return {
        data: await options.workflow.idleScheduler.history(workflowId, query),
      };
    },
  });
  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/:workflowId/idle-preview",
    access: "admin",
    handler: async (request) => {
      const params = workflowParametersSchema.parse(request.params);
      if (!options.workflow?.idleScheduler)
        throw new ApplicationError(
          "IDLE_UNAVAILABLE",
          "Idle scheduling unavailable.",
          503,
        );
      return {
        data: await options.workflow.idleScheduler.preview(params.workflowId),
      };
    },
  });

  if (options.workflow === undefined) return;
  const workflowRepository = options.workflow.repository;
  const manifestSigner = new WorkflowManifestPreviewSigner(
    `${config.settingsEncryptionKey}:workflow-manifest-preview:v1`,
  );

  const workflowBindingCatalog = async (): Promise<WorkflowBindingCatalog> => {
    const chats = [];
    let chatCursor: { timestamp: Date; id: string } | null = null;
    do {
      const page = await repository.listChats({
        limit: 100,
        cursor: chatCursor,
      });
      chats.push(...page);
      const last = page.at(-1);
      chatCursor =
        page.length === 100 && last !== undefined
          ? { timestamp: new Date(last.updatedAt), id: last.id }
          : null;
    } while (chatCursor !== null);
    const routes = await (options.ai?.management.listRoutes() ??
      Promise.resolve([]));
    const providers = await options.ai?.management.listProviders();
    const providersById = new Map(
      (providers ?? []).map((provider) => [provider.id, provider]),
    );
    return {
      aiRoutes: routes.map((route) => {
        const capabilities = new Set<WorkflowCapability>(["text"]);
        for (const providerId of route.effectiveProviderIds) {
          const provider = providersById.get(providerId);
          if (provider?.capabilities?.functionCalling)
            capabilities.add("function-calling");
          if (provider?.capabilities?.hostedWebSearch)
            capabilities.add("hosted-search");
          if (provider?.capabilities?.imageInput)
            capabilities.add("image-input");
        }
        return {
          id: route.id,
          name: route.name,
          capabilities: [...capabilities],
        };
      }),
      chats: chats.map((chat) => ({
        id: chat.providerChatId,
        name: chat.displayName ?? chat.providerChatId,
        capabilities: [],
      })),
    };
  };

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/schema",
    access: "admin",
    handler: () => ({
      data: z.toJSONSchema(workflowManifestSchema, {
        target: "draft-2020-12",
        unrepresentable: "any",
      }),
    }),
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/schema/guide",
    access: "admin",
    handler: () => ({
      data: {
        format: "BubblePilotWorkflow bubblepilot.io/v1 JSON",
        rules: [
          "Use spec for workflow logic and bindings for external AI routes and chats.",
          "Use providerRouteRef and chatRefs in node config; never invent instance IDs.",
          "Keep node IDs stable, connect every node, and keep the graph acyclic.",
          "Use render-text with Context paths for text transformations.",
          "Import always creates an unpublished candidate version.",
        ],
        contextPaths: [
          "context.event.message.text",
          "context.event.message.senderId",
          "context.event.message.attachments",
          "context.event.message.linkPreview",
          "context.event.chat.providerChatId",
          "context.history.messages",
          "context.history.participants",
          "context.outputs.<node-id>.<output>",
        ],
        standardPrompt:
          "Create one BubblePilotWorkflow JSON document matching the supplied JSON Schema and Binding Catalog. Use only listed action blocks and logical binding refs. Do not include secrets, database IDs, Markdown fences, comments, or YAML. Return JSON only.",
        deprecatedNodes: [],
        actionBlocks: listActionBlockDefinitions(),
        example: {
          $schema: "/api/v1/workflows/schema",
          kind: "BubblePilotWorkflow",
          apiVersion: "bubblepilot.io/v1",
          metadata: {
            name: "示例工作流",
            description: "收到消息后结束，用于展示清单结构。",
          },
          spec: {
            maxSteps: 8,
            startNodeId: "message-trigger",
            nodes: [
              {
                id: "message-trigger",
                type: "message-trigger",
                version: 1,
                config: {
                  provider: "bluebubbles",
                  chatRefs: [],
                  senderIds: [],
                  contentTypes: ["text"],
                  includeFromMe: false,
                  enabled: false,
                  text: null,
                },
                onSuccess: "done",
              },
              {
                id: "done",
                type: "end",
                version: 1,
                config: { result: "succeeded" },
              },
            ],
          },
          bindings: { aiRoutes: {}, chats: {} },
        },
      },
    }),
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/binding-catalog",
    access: "admin",
    handler: async () => ({ data: await workflowBindingCatalog() }),
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/:workflowId/versions/:version/export",
    access: "admin",
    audit: { action: "workflow.export", targetType: "workflow" },
    handler: async (request, reply) => {
      const parameters = workflowVersionParametersSchema.parse(request.params);
      const query = workflowManifestExportQuerySchema.parse(request.query);
      const version = await workflowRepository.getWorkflowVersion(
        parameters.workflowId,
        parameters.version,
      );
      if (version === null) {
        throw new ApplicationError(
          "WORKFLOW_NOT_FOUND",
          "The workflow version does not exist.",
          404,
        );
      }
      const manifest = exportWorkflowManifest({
        definition: version.definition,
        ...(options.botIdentity
          ? {
              botNickname:
                (await options.botIdentity.view(version.workflowId)).nickname ??
                undefined,
            }
          : {}),
        mode: query.mode,
        catalog: await workflowBindingCatalog(),
        schemaUrl: "/api/v1/workflows/schema",
      });
      const safeName =
        version.workflowName
          .replace(/[^a-zA-Z0-9._-]+/gu, "-")
          .replace(/^-+|-+$/gu, "") || "workflow";
      return reply
        .header(
          "content-disposition",
          `attachment; filename="${safeName}.bubblepilot-workflow.json"`,
        )
        .send({ data: manifest });
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/workflows/import/preview",
    access: "admin",
    handler: async (request) => {
      const body = workflowManifestPreviewBodySchema.parse(request.body);
      const catalog = await workflowBindingCatalog();
      const result = importWorkflowManifest({
        manifest: body.manifest,
        catalog,
        selections: body.bindings,
      });
      const preview =
        result.manifest === null
          ? null
          : manifestSigner.issue(result.manifest, catalog);
      return {
        data: {
          valid: result.issues.every((issue) => issue.severity !== "error"),
          normalizedManifest: result.manifest,
          previewToken: preview?.token ?? null,
          expiresAt: preview?.expiresAt ?? null,
          bindings: result.resolutions,
          errors: result.issues.filter((issue) => issue.severity === "error"),
          warnings: result.issues.filter(
            (issue) => issue.severity === "warning",
          ),
          summary:
            result.manifest === null
              ? null
              : {
                  name: result.manifest.metadata.name,
                  description: result.manifest.metadata.description,
                  botNickname: result.manifest.metadata.botNickname ?? null,
                  nodeCount: result.manifest.spec.nodes.length,
                },
        },
      };
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/workflows/import",
    access: "admin",
    audit: { action: "workflow.import", targetType: "workflow" },
    handler: async (request, reply) => {
      const body = workflowManifestImportBodySchema.parse(request.body);
      const catalog = await workflowBindingCatalog();
      const parsedManifest = workflowManifestSchema.safeParse(body.manifest);
      if (!parsedManifest.success) {
        throw new ApplicationError(
          "WORKFLOW_MANIFEST_INVALID",
          "The workflow manifest is invalid.",
          400,
        );
      }
      const tokenState = manifestSigner.verify(
        body.previewToken,
        parsedManifest.data,
        catalog,
      );
      if (tokenState !== "valid") {
        throw new ApplicationError(
          tokenState === "expired"
            ? "WORKFLOW_IMPORT_PREVIEW_EXPIRED"
            : "WORKFLOW_IMPORT_PREVIEW_INVALID",
          tokenState === "expired"
            ? "The workflow import preview has expired."
            : "The workflow import preview no longer matches the manifest or binding catalog.",
          tokenState === "expired" ? 410 : 409,
        );
      }
      const result = importWorkflowManifest({
        manifest: parsedManifest.data,
        catalog,
        selections: body.bindings,
      });
      if (
        result.definition === null ||
        result.issues.some((issue) => issue.severity === "error")
      ) {
        throw new ApplicationError(
          "WORKFLOW_MANIFEST_INVALID",
          result.issues[0]?.message ?? "The workflow manifest is invalid.",
          400,
        );
      }
      const version =
        body.mode === "create"
          ? await workflowRepository.createWorkflow(
              parsedManifest.data.metadata.name,
              result.definition as never,
            )
          : await workflowRepository.createWorkflowVersion(
              body.targetWorkflowId!,
              result.definition as never,
              parsedManifest.data.metadata.name,
            );
      if (version === null) {
        throw new ApplicationError(
          "WORKFLOW_NOT_FOUND",
          "The target workflow does not exist.",
          404,
        );
      }
      return reply.status(201).send({
        data: {
          workflowId: version.workflowId,
          suggestedBotNickname:
            parsedManifest.data.metadata.botNickname ?? null,
          workflowVersion: version.version,
          status: version.status,
          definition: version.definition,
          warnings: result.issues.filter(
            (issue) => issue.severity === "warning",
          ),
        },
      });
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/action-blocks",
    access: "admin",
    handler: () => ({ data: listActionBlockDefinitions() }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/workflows/validate",
    access: "admin",
    handler: (request) => {
      const body = workflowVersionBodySchema.parse(request.body);
      const definition =
        typeof body.definition === "object" &&
        body.definition !== null &&
        (body.definition as { schemaVersion?: unknown }).schemaVersion === "1"
          ? validateWorkflowGraph(body.definition)
          : workflowDefinition(body.definition);
      return {
        data: {
          valid: true,
          schemaVersion: definition.schemaVersion,
          nodeCount: definition.nodes.length,
          startNodeId: definition.startNodeId,
        },
      };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows",
    access: "admin",
    handler: async () => ({ data: await workflowRepository.listWorkflows() }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/workflows",
    access: "admin",
    audit: { action: "workflow.create", targetType: "workflow" },
    handler: async (request, reply) => {
      const body = workflowBodySchema.parse(request.body);
      const definition = workflowDefinition(body.definition);
      const version = await workflowRepository.createWorkflow(body.name, {
        ...definition,
        name: body.name,
      });
      return reply.status(201).send({ data: version });
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/workflows/:workflowId/versions",
    access: "admin",
    audit: { action: "workflow.version.create", targetType: "workflow" },
    handler: async (request, reply) => {
      const parameters = workflowParametersSchema.parse(request.params);
      const body = workflowVersionBodySchema.parse(request.body);
      const definition = workflowDefinition(body.definition);
      const name = body.name ?? definition.name;
      const version = await workflowRepository.createWorkflowVersion(
        parameters.workflowId,
        { ...definition, name },
        name,
      );
      if (version === null) {
        throw new ApplicationError(
          "WORKFLOW_NOT_FOUND",
          "The workflow does not exist.",
          404,
        );
      }
      return reply.status(201).send({ data: version });
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/workflows/:workflowId/versions",
    access: "admin",
    handler: async (request) => {
      const parameters = workflowParametersSchema.parse(request.params);
      return {
        data: await workflowRepository.listWorkflowVersions(
          parameters.workflowId,
        ),
      };
    },
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/workflows/:workflowId",
    access: "admin",
    audit: { action: "workflow.delete", targetType: "workflow" },
    handler: async (request) => {
      const parameters = workflowParametersSchema.parse(request.params);
      const result = await workflowRepository.deleteWorkflow(
        parameters.workflowId,
      );
      if (result === "not-found")
        throw new ApplicationError(
          "WORKFLOW_NOT_FOUND",
          "The workflow does not exist.",
          404,
        );
      if (result === "referenced")
        throw new ApplicationError(
          "WORKFLOW_REFERENCED",
          "The workflow is referenced by triggers or execution records and cannot be deleted.",
          409,
        );
      return { data: { deleted: true } };
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/workflows/:workflowId/versions/:version/publish",
    access: "admin",
    audit: { action: "workflow.publish", targetType: "workflow" },
    handler: async (request) => {
      const parameters = workflowVersionParametersSchema.parse(request.params);
      const candidate = await workflowRepository.getWorkflowVersion(
        parameters.workflowId,
        parameters.version,
      );
      if (
        candidate?.definition.nodes.some(
          (node) =>
            node.type === "message-trigger" &&
            (node.config.idle?.enabled || node.config.scheduled?.enabled),
        )
      ) {
        ctx.kit.setAudit(request, {
          action: "workflow.idle.publish",
          targetType: "workflow",
        });
        for (const node of candidate.definition.nodes) {
          if (node.type !== "message-trigger" || !node.config.idle?.enabled)
            continue;
          for (const chatId of node.config.idle.chatIds) {
            if (!(await repository.getChatMonitoringState(chatId)))
              throw new ApplicationError(
                "IDLE_CHAT_UNAVAILABLE",
                "主动聊天目标不可用，请检查聊天归档授权。",
                409,
              );
          }
        }
      }
      for (const node of candidate?.definition.nodes ?? []) {
        if (node.type !== "message-trigger" || !node.config.scheduled?.enabled)
          continue;
        for (const chatId of node.config.scheduled.chatIds) {
          if (!(await repository.getChatMonitoringState(chatId)))
            throw new ApplicationError(
              "TASK_CHAT_UNAVAILABLE",
              "提醒目标聊天不可用。",
              409,
            );
          const conflict = (
            await workflowRepository.listActiveTriggerBindings()
          ).some(
            (binding) =>
              binding.workflowId !== parameters.workflowId &&
              binding.definition.nodes.some(
                (n) =>
                  n.type === "message-trigger" &&
                  n.config.scheduled?.enabled &&
                  n.config.scheduled.chatIds.includes(chatId),
              ),
          );
          if (conflict)
            throw new ApplicationError(
              "TASK_CHAT_WORKFLOW_CONFLICT",
              "此聊天已绑定其他提醒工作流。",
              409,
            );
        }
      }
      for (const node of candidate?.definition.nodes ?? []) {
        if (node.type === "ai-chat" && node.config.pluginIds?.length) {
          if (!options.plugins)
            throw new ApplicationError(
              "PLUGINS_UNAVAILABLE",
              "插件服务不可用。",
              409,
            );
          await options.plugins.assertAvailable(node.config.pluginIds);
          if (node.config.imageReply?.enabled)
            await options.plugins.assertImageExportAvailable(
              node.config.pluginIds,
              node.config.imageReply,
            );
          if (node.config.attachmentHandling?.enabled)
            await options.plugins.assertAttachmentAvailable(
              node.config.pluginIds,
              node.config.attachmentHandling,
            );
          if (node.config.imageGeneration?.enabled)
            await options.plugins.assertImageGenerationAvailable(
              node.config.pluginIds,
              node.config.imageGeneration,
            );
        }
      }
      const routePolicies = new Map<string, "disabled" | "auto">();
      for (const node of candidate?.definition.nodes ?? []) {
        const routeId =
          node.type === "ai-chat" ? node.config.providerRouteId : undefined;
        if (routeId === undefined) continue;
        const policy =
          node.type === "ai-chat"
            ? normalizeWebSearchPolicy(node.config.webSearch)
            : "disabled";
        const current = routePolicies.get(routeId);
        const rank = { disabled: 0, auto: 1 };
        if (current === undefined || rank[policy] > rank[current]) {
          routePolicies.set(routeId, policy);
        }
      }
      for (const [routeId, webSearch] of routePolicies) {
        if (
          options.ai === undefined ||
          !(await options.ai.management.isRoutePublishable(
            routeId,
            webSearch,
            candidate?.definition.nodes.some(
              (node) =>
                node.type === "ai-chat" &&
                node.config.providerRouteId === routeId &&
                (!!node.config.pluginIds?.length ||
                  !!candidate?.definition.nodes.some(
                    (n) =>
                      n.type === "message-trigger" &&
                      n.config.scheduled?.enabled,
                  )),
            ) ?? false,
          ))
        ) {
          throw new ApplicationError(
            "AI_ROUTE_NOT_PUBLISHABLE",
            `AI provider route '${routeId}' is unavailable, disabled, or has no configured secret.`,
            409,
          );
        }
      }
      const version = await workflowRepository.publishWorkflowVersion(
        parameters.workflowId,
        parameters.version,
      );
      if (version === null) {
        throw new ApplicationError(
          "WORKFLOW_VERSION_NOT_PUBLISHABLE",
          "The workflow version does not exist or cannot be published.",
          409,
        );
      }
      const triggerNode = version.definition.nodes.find(
        (node) => node.type === "message-trigger",
      );
      if (triggerNode?.type === "message-trigger") {
        const conditions = triggerConditions({
          chatIds: triggerNode.config.chatIds,
          senderIds: triggerNode.config.senderIds,
          contentTypes: triggerNode.config.contentTypes,
          text: triggerNode.config.text,
          timeWindow: null,
        });
        const existing = (await workflowRepository.listTriggers()).find(
          (trigger) => trigger.workflowId === parameters.workflowId,
        );
        if (existing === undefined) {
          await workflowRepository.createTrigger({
            name: `${version.workflowName} · 收到消息`,
            workflowId: parameters.workflowId,
            workflowVersion: version.version,
            conditions,
            includeFromMe: triggerNode.config.includeFromMe,
            enabled:
              triggerNode.config.enabled ||
              !!triggerNode.config.idle?.enabled ||
              !!triggerNode.config.scheduled?.enabled,
          });
        } else {
          await workflowRepository.updateTrigger(existing.id, {
            name: `${version.workflowName} · 收到消息`,
            conditions,
            includeFromMe: triggerNode.config.includeFromMe,
          });
          await workflowRepository.updateTriggerEnabled(
            existing.id,
            triggerNode.config.enabled ||
              !!triggerNode.config.idle?.enabled ||
              !!triggerNode.config.scheduled?.enabled,
          );
        }
      }
      return { data: version };
    },
  });

  ctx.kit.route({
    method: "patch",
    url: "/api/v1/workflows/:workflowId/enabled",
    access: "admin",
    audit: { action: "workflow.enabled.update", targetType: "workflow" },
    handler: async (request) => {
      const parameters = workflowParametersSchema.parse(request.params);
      const body = triggerStatusBodySchema.parse(request.body);
      if (body.enabled) {
        const versions = await workflowRepository.listWorkflowVersions(
          parameters.workflowId,
        );
        if (
          versions.some(
            (version) =>
              version.status === "published" &&
              version.definition.nodes.some(
                (node) =>
                  node.type === "message-trigger" &&
                  (node.config.idle?.enabled || node.config.scheduled?.enabled),
              ),
          )
        )
          ctx.kit.setAudit(request, {
            action: "workflow.idle.enable",
            targetType: "workflow",
          });
      }
      const workflow = await workflowRepository.setWorkflowEnabled(
        parameters.workflowId,
        body.enabled,
      );
      if (workflow === null) {
        throw new ApplicationError(
          "WORKFLOW_NOT_TOGGLEABLE",
          "The workflow does not exist or has no published version.",
          409,
        );
      }
      return { data: workflow };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/triggers",
    access: "admin",
    handler: async () => {
      const [triggers, activeBindings] = await Promise.all([
        workflowRepository.listTriggers(),
        workflowRepository.listActiveTriggerBindings(),
      ]);
      const conflicts = findPotentialTriggerConflicts(activeBindings);
      return {
        data: triggers.map((trigger) => ({
          ...trigger,
          conflictingTriggerIds: conflicts.get(trigger.id) ?? [],
        })),
      };
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/triggers/preview",
    access: "admin",
    handler: (request) => {
      const body = triggerPreviewBodySchema.parse(request.body);
      const sample: MessageEnvelope = {
        schemaVersion: "3",
        eventId: "preview:fictional-event",
        correlationId: request.id,
        provider: "bluebubbles",
        chat: {
          providerChatId: body.sample.providerChatId,
          type: "unknown",
          displayName: null,
        },
        message: {
          providerMessageId: "fictional-preview-message",
          senderId: body.sample.senderId,
          sentAt: body.sample.sentAt ?? new Date().toISOString(),
          text: body.sample.text,
          contentType: body.sample.contentType,
          isFromMe: body.sample.isFromMe,
          attachments: [],
          linkPreview: {
            status: "not-requested",
            errorCode: null,
            items: [],
          },
          contentHash: `sha256:${"0".repeat(64)}`,
        },
        metadata: {
          isReplay: false,
          payloadHash: `sha256:${"0".repeat(64)}`,
          eventType: "preview",
          adapterVersion: "preview",
        },
      };
      return {
        data: matchTrigger(
          sample,
          triggerConditions(body.conditions),
          body.includeFromMe,
          body.sample.replyTarget === undefined
            ? undefined
            : body.sample.replyTarget === "same-workflow",
        ),
      };
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/triggers",
    access: "admin",
    audit: { action: "trigger.create", targetType: "trigger" },
    handler: async (request, reply) => {
      const body = triggerBodySchema.parse(request.body);
      if (body.enabled) {
        const version = await workflowRepository.getWorkflowVersion(
          body.workflowId,
          body.workflowVersion,
        );
        if (
          version?.definition.nodes.some(
            (node) =>
              node.type === "message-trigger" &&
              (node.config.idle?.enabled || node.config.scheduled?.enabled),
          )
        )
          ctx.kit.setAudit(request, {
            action: "workflow.idle.trigger.create",
            targetType: "trigger",
          });
      }
      const trigger = await workflowRepository.createTrigger({
        ...body,
        conditions: triggerConditions(body.conditions),
      });
      if (trigger === null) {
        throw new ApplicationError(
          "WORKFLOW_VERSION_NOT_ACTIVE",
          "The trigger must reference an active published workflow version.",
          409,
        );
      }
      return reply.status(201).send({ data: trigger });
    },
  });

  ctx.kit.route({
    method: "patch",
    url: "/api/v1/triggers/:triggerId",
    access: "admin",
    audit: { action: "trigger.enabled.update", targetType: "trigger" },
    handler: async (request) => {
      const parameters = triggerParametersSchema.parse(request.params);
      const body = triggerStatusBodySchema.parse(request.body);
      if (body.enabled) {
        const target = (await workflowRepository.listTriggers()).find(
          (trigger) => trigger.id === parameters.triggerId,
        );
        const version = target
          ? await workflowRepository.getWorkflowVersion(
              target.workflowId,
              target.workflowVersion,
            )
          : null;
        if (
          version?.definition.nodes.some(
            (node) =>
              node.type === "message-trigger" &&
              (node.config.idle?.enabled || node.config.scheduled?.enabled),
          )
        )
          ctx.kit.setAudit(request, {
            action: "workflow.idle.trigger.enable",
            targetType: "trigger",
          });
      }
      const trigger = await workflowRepository.updateTriggerEnabled(
        parameters.triggerId,
        body.enabled,
      );
      if (trigger === null) {
        throw new ApplicationError(
          "TRIGGER_NOT_FOUND_OR_INACTIVE_WORKFLOW",
          "The trigger does not exist or its workflow is not active.",
          409,
        );
      }
      return { data: trigger };
    },
  });

  ctx.kit.route({
    method: "put",
    url: "/api/v1/triggers/:triggerId",
    access: "admin",
    audit: { action: "trigger.update", targetType: "trigger" },
    handler: async (request) => {
      const parameters = triggerParametersSchema.parse(request.params);
      const body = triggerUpdateBodySchema.parse(request.body);
      const trigger = await workflowRepository.updateTrigger(
        parameters.triggerId,
        {
          name: body.name,
          conditions: triggerConditions(body.conditions),
          includeFromMe: body.includeFromMe,
        },
      );
      if (trigger === null)
        throw new ApplicationError(
          "TRIGGER_NOT_FOUND",
          "The trigger does not exist.",
          404,
        );
      return { data: trigger };
    },
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/triggers/:triggerId",
    access: "admin",
    audit: { action: "trigger.delete", targetType: "trigger" },
    handler: async (request) => {
      const parameters = triggerParametersSchema.parse(request.params);
      const result = await workflowRepository.deleteTrigger(
        parameters.triggerId,
      );
      if (result === "not-found") {
        throw new ApplicationError(
          "TRIGGER_NOT_FOUND",
          "The trigger does not exist.",
          404,
        );
      }
      if (result === "referenced") {
        throw new ApplicationError(
          "TRIGGER_REFERENCED",
          "The trigger is referenced by execution records and cannot be deleted.",
          409,
        );
      }
      return { data: { deleted: true } };
    },
  });
}
