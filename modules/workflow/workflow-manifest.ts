import { createHmac, timingSafeEqual } from "node:crypto";

import { z, type ZodError } from "zod";

import { hashJson } from "../shared/canonical-json.js";
import type { WorkflowDefinition } from "./workflow-definition.js";
import { parseWorkflowDefinition } from "./workflow-definition.js";

export const workflowManifestKind = "BubblePilotWorkflow" as const;
export const workflowManifestApiVersion = "bubblepilot.io/v1" as const;

export const workflowCapabilitySchema = z.enum([
  "text",
  "function-calling",
  "hosted-search",
  "image-input",
]);
export type WorkflowCapability = z.infer<typeof workflowCapabilitySchema>;

const bindingSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    requiredCapabilities: z.array(workflowCapabilitySchema).default([]),
    instanceId: z.string().min(1).max(500).optional(),
  })
  .strict();

const manifestNodeSchema = z.looseObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  type: z.enum([
    "message-trigger",
    "condition",
    "log",
    "render-text",
    "load-context",
    "transcribe-audio",
    "ai-chat",
    "reply",
    "end",
  ]),
  version: z.literal(1),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  config: z.record(z.string(), z.unknown()),
  inputs: z.record(z.string(), z.unknown()).optional(),
  onSuccess: z.string().optional(),
  onFailure: z.string().optional(),
  onTrue: z.string().optional(),
  onFalse: z.string().optional(),
});

export const workflowManifestSchema = z
  .object({
    $schema: z.string().optional(),
    kind: z.literal(workflowManifestKind),
    apiVersion: z.literal(workflowManifestApiVersion),
    metadata: z
      .object({
        name: z.string().trim().min(1).max(120),
        description: z.string().max(2_000).default(""),
        botNickname: z.string().trim().min(1).max(120).optional(),
      })
      .strict(),
    spec: z
      .object({
        maxSteps: z.number().int().min(1).max(128).default(64),
        startNodeId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
        nodes: z.array(manifestNodeSchema).min(1).max(64),
      })
      .strict(),
    bindings: z
      .object({
        aiRoutes: z.record(z.string(), bindingSchema).default({}),
        chats: z.record(z.string(), bindingSchema).default({}),
      })
      .strict()
      .default({ aiRoutes: {}, chats: {} }),
  })
  .strict();

export type WorkflowManifest = z.infer<typeof workflowManifestSchema>;

export interface WorkflowBindingResource {
  id: string;
  name: string;
  capabilities: readonly WorkflowCapability[];
}

export interface WorkflowBindingCatalog {
  aiRoutes: readonly WorkflowBindingResource[];
  chats: readonly WorkflowBindingResource[];
}

export interface WorkflowManifestIssue {
  path: string;
  severity: "error" | "warning";
  code: string;
  message: string;
  suggestion: string;
}

export interface WorkflowBindingResolution {
  ref: string;
  kind: "aiRoute" | "chat";
  name: string;
  selectedId: string | null;
  candidates: readonly WorkflowBindingResource[];
  status: "resolved" | "missing" | "ambiguous" | "incompatible";
}

export type WorkflowBindingSelections = Readonly<Record<string, string>>;

function escapePointer(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

function issuePath(path: readonly PropertyKey[]): string {
  return `/${path.map((part) => escapePointer(String(part))).join("/")}`;
}

function zodIssues(error: ZodError): WorkflowManifestIssue[] {
  return error.issues.map((issue) => ({
    path: issuePath(issue.path),
    severity: "error",
    code: "MANIFEST_SCHEMA_INVALID",
    message: issue.message,
    suggestion: "按工作流 JSON Schema 修正此字段后重新预览。",
  }));
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function requiredRouteCapabilities(
  node: Record<string, unknown>,
  resource?: WorkflowBindingResource,
): WorkflowCapability[] {
  const config = node.config as Record<string, unknown> | undefined;
  const capabilities: WorkflowCapability[] = ["text"];
  if (config?.webSearch === "auto") {
    capabilities.push(
      resource?.capabilities.includes("hosted-search")
        ? "hosted-search"
        : "function-calling",
    );
  }
  return capabilities;
}

function mergeCapabilities(
  left: readonly WorkflowCapability[],
  right: readonly WorkflowCapability[],
): WorkflowCapability[] {
  return [...new Set([...left, ...right])];
}

export function exportWorkflowManifest(input: {
  definition: WorkflowDefinition | Record<string, unknown>;
  description?: string;
  botNickname?: string | undefined;
  mode: "portable" | "instance-bound";
  catalog: WorkflowBindingCatalog;
  schemaUrl?: string;
}): WorkflowManifest {
  const definition = clone(input.definition) as Record<string, unknown>;
  const nodes = clone(definition.nodes) as Array<Record<string, unknown>>;
  const aiRoutes: Record<string, z.infer<typeof bindingSchema>> = {};
  const chats: Record<string, z.infer<typeof bindingSchema>> = {};
  const routeRefs = new Map<string, string>();
  const chatRefs = new Map<string, string>();

  const routeRef = (
    id: string,
    capabilities: readonly WorkflowCapability[],
  ) => {
    let ref = routeRefs.get(id);
    if (ref === undefined) {
      ref = `ai-route-${routeRefs.size + 1}`;
      routeRefs.set(id, ref);
      const resource = input.catalog.aiRoutes.find((item) => item.id === id);
      aiRoutes[ref] = {
        name: resource?.name ?? `Unknown AI route ${routeRefs.size}`,
        requiredCapabilities: [...capabilities],
        ...(input.mode === "instance-bound" ? { instanceId: id } : {}),
      };
    } else {
      aiRoutes[ref]!.requiredCapabilities = mergeCapabilities(
        aiRoutes[ref]!.requiredCapabilities,
        capabilities,
      );
    }
    return ref;
  };
  const chatRef = (id: string) => {
    let ref = chatRefs.get(id);
    if (ref === undefined) {
      ref = `chat-${chatRefs.size + 1}`;
      chatRefs.set(id, ref);
      const resource = input.catalog.chats.find((item) => item.id === id);
      chats[ref] = {
        name: resource?.name ?? `Unknown chat ${chatRefs.size}`,
        requiredCapabilities: [],
        ...(input.mode === "instance-bound" ? { instanceId: id } : {}),
      };
    }
    return ref;
  };

  for (const node of nodes) {
    const config = clone((node.config ?? {}) as Record<string, unknown>);
    if (node.type === "ai-chat") {
      if (typeof config.providerRouteId === "string") {
        const resource = input.catalog.aiRoutes.find(
          (item) => item.id === config.providerRouteId,
        );
        config.providerRouteRef = routeRef(
          config.providerRouteId,
          requiredRouteCapabilities(node, resource),
        );
        delete config.providerRouteId;
      }
      if (input.mode === "portable") {
        delete config.pluginIds;
        delete config.imageReply;
        delete config.imageGeneration;
        delete config.attachmentHandling;
      }
    }
    if (node.type === "transcribe-audio" && input.mode === "portable")
      delete config.asrProviderId;
    if (
      input.mode === "portable" &&
      node.inputs &&
      typeof node.inputs === "object"
    ) {
      const inputs = clone(node.inputs as Record<string, unknown>);
      delete inputs.generatedImage;
      node.inputs = inputs;
    }
    if (node.type === "message-trigger" && Array.isArray(config.chatIds)) {
      config.chatRefs = config.chatIds
        .filter((id): id is string => typeof id === "string")
        .map(chatRef);
      delete config.chatIds;
    }
    if (
      node.type === "message-trigger" &&
      config.idle &&
      typeof config.idle === "object"
    ) {
      const idle = config.idle as Record<string, unknown>;
      if (Array.isArray(idle.chatIds)) {
        idle.chatRefs = idle.chatIds
          .filter((id): id is string => typeof id === "string")
          .map(chatRef);
        delete idle.chatIds;
      }
    }
    if (
      node.type === "message-trigger" &&
      config.scheduled &&
      typeof config.scheduled === "object"
    ) {
      const idle = config.scheduled as Record<string, unknown>;
      if (Array.isArray(idle.chatIds)) {
        idle.chatRefs = idle.chatIds
          .filter((id): id is string => typeof id === "string")
          .map(chatRef);
        delete idle.chatIds;
      }
    }
    node.config = config;
  }

  const parsed = workflowManifestSchema.parse({
    $schema: input.schemaUrl ?? "/api/v1/workflows/schema",
    kind: workflowManifestKind,
    apiVersion: workflowManifestApiVersion,
    metadata: {
      name:
        typeof definition.name === "string"
          ? definition.name
          : "Imported workflow",
      description: input.description ?? "",
      ...(input.botNickname ? { botNickname: input.botNickname } : {}),
    },
    spec: {
      maxSteps: definition.maxSteps ?? 64,
      startNodeId: definition.startNodeId,
      nodes,
    },
    bindings: { aiRoutes, chats },
  });
  return parsed;
}

function compatible(
  resource: WorkflowBindingResource,
  required: readonly WorkflowCapability[],
): boolean {
  return required.every((capability) =>
    resource.capabilities.includes(capability),
  );
}

export function resolveWorkflowBindings(
  manifest: WorkflowManifest,
  catalog: WorkflowBindingCatalog,
  selections: WorkflowBindingSelections = {},
): {
  resolutions: WorkflowBindingResolution[];
  issues: WorkflowManifestIssue[];
} {
  const resolutions: WorkflowBindingResolution[] = [];
  const issues: WorkflowManifestIssue[] = [];
  for (const [kind, definitions, resources] of [
    ["aiRoute", manifest.bindings.aiRoutes, catalog.aiRoutes],
    ["chat", manifest.bindings.chats, catalog.chats],
  ] as const) {
    for (const [ref, binding] of Object.entries(definitions)) {
      const explicitId = selections[ref] ?? binding.instanceId;
      const explicit = explicitId
        ? resources.filter((resource) => resource.id === explicitId)
        : [];
      const named = resources.filter(
        (resource) => resource.name === binding.name,
      );
      const capable = resources.filter((resource) =>
        compatible(resource, binding.requiredCapabilities),
      );
      const candidates =
        explicitId !== undefined
          ? explicit
          : named.length === 1
            ? named
            : capable;
      const compatibleCandidates = candidates.filter((resource) =>
        compatible(resource, binding.requiredCapabilities),
      );
      const status =
        candidates.length > 0 && compatibleCandidates.length === 0
          ? "incompatible"
          : compatibleCandidates.length === 0
            ? "missing"
            : compatibleCandidates.length > 1
              ? "ambiguous"
              : "resolved";
      const selectedId =
        status === "resolved" ? compatibleCandidates[0]!.id : null;
      resolutions.push({
        ref,
        kind,
        name: binding.name,
        selectedId,
        candidates: compatibleCandidates,
        status,
      });
      if (status !== "resolved") {
        issues.push({
          path: `/bindings/${kind === "aiRoute" ? "aiRoutes" : "chats"}/${escapePointer(ref)}`,
          severity: "error",
          code: `BINDING_${status.toUpperCase()}`,
          message: `Binding '${ref}' is ${status}.`,
          suggestion: "在导入预览中选择一个满足要求的实例资源。",
        });
      }
    }
  }
  return { resolutions, issues };
}

export function importWorkflowManifest(input: {
  manifest: unknown;
  catalog: WorkflowBindingCatalog;
  selections?: WorkflowBindingSelections;
}): {
  manifest: WorkflowManifest | null;
  definition: WorkflowDefinition | null;
  resolutions: WorkflowBindingResolution[];
  issues: WorkflowManifestIssue[];
} {
  const parsed = workflowManifestSchema.safeParse(input.manifest);
  if (!parsed.success) {
    return {
      manifest: null,
      definition: null,
      resolutions: [],
      issues: zodIssues(parsed.error),
    };
  }
  const manifest = parsed.data;
  const binding = resolveWorkflowBindings(
    manifest,
    input.catalog,
    input.selections,
  );
  if (binding.issues.length > 0) {
    return {
      manifest,
      definition: null,
      resolutions: binding.resolutions,
      issues: binding.issues,
    };
  }
  const selected = new Map(
    binding.resolutions.map((item) => [item.ref, item.selectedId!]),
  );
  const nodes = clone(manifest.spec.nodes);
  const attachmentWarnings: WorkflowManifestIssue[] = [];
  for (const node of nodes) {
    const config = clone(node.config);
    if (
      node.type === "ai-chat" &&
      Array.isArray(config.pluginIds) &&
      config.pluginIds.length > 0
    ) {
      delete config.pluginIds;
      attachmentWarnings.push({
        path: `/spec/nodes/${node.id}/config/pluginIds`,
        severity: "warning",
        code: "PLUGINS_REBIND_REQUIRED",
        message: "插件授权绑定已移除。",
        suggestion: "在目标实例重新选择已安装插件并审阅后保存。",
      });
    }
    if (node.type === "ai-chat" && config.imageReply) {
      delete config.imageReply;
      attachmentWarnings.push({
        path: `/spec/nodes/${node.id}/config/imageReply`,
        severity: "warning",
        code: "IMAGE_REPLY_REBIND_REQUIRED",
        message: "图片回复授权和对应图片连接已移除。",
        suggestion:
          "在目标实例重新选择沙箱、开启图片回复并连接生成图片输出后发布。",
      });
    }
    if (node.type === "ai-chat" && config.imageGeneration) {
      delete config.imageGeneration;
      attachmentWarnings.push({
        path: `/spec/nodes/${node.id}/config/imageGeneration`,
        severity: "warning",
        code: "IMAGE_GENERATION_REBIND_REQUIRED",
        message: "生图插件授权已移除。",
        suggestion: "在目标实例重新选择生图插件并审阅后发布。",
      });
    }
    if (node.type === "ai-chat" && config.attachmentHandling) {
      delete config.attachmentHandling;
      attachmentWarnings.push({
        path: `/spec/nodes/${node.id}/config/attachmentHandling`,
        severity: "warning",
        code: "ATTACHMENT_REBIND_REQUIRED",
        message: "附件传输授权已移除。",
        suggestion: "在目标实例重新选择沙箱并审阅后发布。",
      });
    }
    if (
      node.type === "transcribe-audio" &&
      typeof config.asrProviderId !== "string"
    )
      attachmentWarnings.push({
        path: `/spec/nodes/${node.id}/config/asrProviderId`,
        severity: "warning",
        code: "ASR_PROVIDER_REBIND_REQUIRED",
        message: "语音转写节点未选择语音识别服务。",
        suggestion: "在目标实例的节点设置中选择已启用的语音识别服务后发布。",
      });
    if (typeof config.providerRouteRef === "string") {
      config.providerRouteId = selected.get(config.providerRouteRef);
      delete config.providerRouteRef;
    }
    if (config.idle && typeof config.idle === "object") {
      const idle = config.idle as Record<string, unknown>;
      if (Array.isArray(idle.chatRefs)) {
        idle.chatIds = idle.chatRefs.map((ref) => selected.get(String(ref)));
        delete idle.chatRefs;
      }
    }
    if (config.scheduled && typeof config.scheduled === "object") {
      const idle = config.scheduled as Record<string, unknown>;
      if (Array.isArray(idle.chatRefs)) {
        idle.chatIds = idle.chatRefs.map((ref) => selected.get(String(ref)));
        delete idle.chatRefs;
      }
    }
    if (Array.isArray(config.chatRefs)) {
      config.chatIds = config.chatRefs.map((ref) => selected.get(String(ref)));
      delete config.chatRefs;
    }
    node.config = config;
  }
  for (const node of nodes) if (node.inputs) delete node.inputs.generatedImage;
  const raw = {
    schemaVersion: "1",
    name: manifest.metadata.name,
    startNodeId: manifest.spec.startNodeId,
    maxSteps: manifest.spec.maxSteps,
    nodes,
  };
  try {
    const definition = parseWorkflowDefinition(raw);
    return {
      manifest,
      definition,
      resolutions: binding.resolutions,
      issues: attachmentWarnings,
    };
  } catch (error) {
    return {
      manifest,
      definition: null,
      resolutions: binding.resolutions,
      issues: [
        {
          path: "/spec",
          severity: "error",
          code: "WORKFLOW_SEMANTICS_INVALID",
          message:
            error instanceof Error
              ? error.message
              : "Workflow semantics are invalid.",
          suggestion: "修正节点连接、模板路径或跨字段配置后重新预览。",
        },
      ],
    };
  }
}

interface PreviewTokenPayload {
  manifestHash: string;
  catalogHash: string;
  issuedAt: number;
  expiresAt: number;
}

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

export class WorkflowManifestPreviewSigner {
  constructor(
    private readonly secret: string,
    private readonly ttlMs = 300_000,
  ) {}

  issue(
    manifest: WorkflowManifest,
    catalog: WorkflowBindingCatalog,
    now = Date.now(),
  ) {
    const payload: PreviewTokenPayload = {
      manifestHash: hashJson(manifest),
      catalogHash: hashJson(catalog),
      issuedAt: now,
      expiresAt: now + this.ttlMs,
    };
    const encoded = base64url(JSON.stringify(payload));
    const signature = createHmac("sha256", this.secret)
      .update(encoded)
      .digest("base64url");
    return {
      token: `${encoded}.${signature}`,
      expiresAt: new Date(payload.expiresAt).toISOString(),
    };
  }

  verify(
    token: string,
    manifest: WorkflowManifest,
    catalog: WorkflowBindingCatalog,
    now = Date.now(),
  ): "valid" | "expired" | "invalid" {
    const [encoded, signature, extra] = token.split(".");
    if (!encoded || !signature || extra !== undefined) return "invalid";
    const expected = createHmac("sha256", this.secret).update(encoded).digest();
    let supplied: Buffer;
    try {
      supplied = Buffer.from(signature, "base64url");
    } catch {
      return "invalid";
    }
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      return "invalid";
    try {
      const payload = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      ) as PreviewTokenPayload;
      if (payload.expiresAt < now) return "expired";
      return payload.manifestHash === hashJson(manifest) &&
        payload.catalogHash === hashJson(catalog)
        ? "valid"
        : "invalid";
    } catch {
      return "invalid";
    }
  }
}
