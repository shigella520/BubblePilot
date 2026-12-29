import { attachmentHandlingSchema } from "../attachments/index.js";
import {
  imageGenerationSchema,
  imageReplySchema,
  replyAttachmentsEnabled,
} from "../generated-images/index.js";
import { scheduledTriggerSchema } from "../scheduled-tasks/index.js";
import { idleTriggerSchema } from "./idle-policy.js";
import { validateIdlePaths } from "./idle-workflow-validation.js";
import { executionPolicy } from "../ai/index.js";
import { z } from "zod";

import { actionBlockDefinitions } from "./action-blocks.js";

export const contextValueSchema: z.ZodTypeAny = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.record(z.string(), contextValueSchema),
    z.array(contextValueSchema),
  ]),
);

export const valueRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("literal"), value: contextValueSchema }),
  z.object({
    kind: z.literal("path"),
    path: z.string().regex(/^context\.[a-zA-Z0-9_.-]+$/),
  }),
  z.object({
    kind: z.literal("output"),
    blockId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    port: z.string().min(1).max(64),
  }),
]);

export type ValueRef = z.infer<typeof valueRefSchema>;

const canvasNodeFields = {
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  inputs: z.record(z.string(), valueRefSchema).optional(),
};

const nodeIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const nextNodeIdSchema = nodeIdSchema;

const conditionNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("condition"),
  version: z.literal(1),
  config: z.object({
    field: z.enum([
      "event.type",
      "message.text",
      "message.senderId",
      "message.contentType",
      "message.linkPreviewStatus",
      "chat.providerChatId",
    ]),
    operator: z.enum([
      "equals",
      "contains",
      "starts-with",
      "matches",
      "exists",
    ]),
    value: z.string().max(2_000).optional(),
    caseSensitive: z.boolean().default(false),
  }),
  onTrue: nextNodeIdSchema,
  onFalse: nextNodeIdSchema,
});

const messageTriggerNodeSchema = z.object({
  ...canvasNodeFields,
  id: z.literal("message-trigger"),
  type: z.literal("message-trigger"),
  version: z.literal(1),
  config: z.object({
    idle: idleTriggerSchema.optional(),
    scheduled: scheduledTriggerSchema.optional(),
    provider: z.string().max(64).default(""),
    chatIds: z.array(z.string().max(200)).max(50).default([]),
    senderIds: z.array(z.string().max(200)).max(50).default([]),
    contentTypes: z
      .array(z.enum(["text", "attachment", "mixed", "unknown"]))
      .max(4)
      .default([]),
    includeFromMe: z.literal(false).default(false),
    enabled: z.boolean().default(false),
    voice: z.boolean().optional(),
    directSkipText: z.boolean().optional(),
    text: z
      .object({
        kind: z.enum(["keyword", "prefix", "regex"]),
        value: z.string().max(2_000),
        caseSensitive: z.boolean().default(false),
      })
      .nullable()
      .default(null),
  }),
  onSuccess: nextNodeIdSchema.optional(),
});

const logNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("log"),
  version: z.literal(1),
  config: z.object({
    message: z.string().min(1).max(500),
  }),
  onSuccess: nextNodeIdSchema,
});

const renderTextNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("render-text"),
  version: z.literal(1),
  config: z.object({
    template: z.string().min(1).max(12_000),
  }),
  onSuccess: nextNodeIdSchema,
});

const loadContextNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("load-context"),
  version: z.literal(1),
  // Conversation context window settings are global.
  config: z.object({}).strict().default({}),
  onSuccess: nextNodeIdSchema,
  onFailure: nextNodeIdSchema.optional(),
});

/**
 * Transcribes the current message's single audio attachment with the selected
 * administrator-defined ASR provider. Drafts may omit the provider (e.g. after
 * a portable import); publishing requires an enabled one. Messages without
 * audio pass through onSuccess unchanged. no-speech / unsupported without a
 * branch end the execution as skipped.
 */
const transcribeAudioNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("transcribe-audio"),
  version: z.literal(1),
  config: z
    .object({ asrProviderId: z.string().uuid().optional() })
    .strict()
    .default({}),
  onSuccess: nextNodeIdSchema,
  onNoSpeech: nextNodeIdSchema.optional(),
  onUnsupported: nextNodeIdSchema.optional(),
  onFailure: nextNodeIdSchema.optional(),
});

const aiChatNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("ai-chat"),
  version: z.literal(1),
  config: z
    .object({
      providerRouteId: z.string().uuid(),
      systemPrompt: z.string().max(12_000).default(""),
      promptTemplate: z.string().min(1).max(12_000),
      includeLoadedContext: z.boolean().default(true),
      maxOutputTokens: z
        .number()
        .int()
        .min(1)
        .max(executionPolicy.chat.maxTokens)
        .default(executionPolicy.chat.maxTokens),
      targetOutputCharacters: z
        .number()
        .int()
        .min(1)
        .max(executionPolicy.chat.maxTargetCharacters)
        .default(executionPolicy.chat.targetCharacters),
      temperature: z.number().min(0).max(2).nullable().default(null),
      allowMemes: z.boolean().optional(),
      attachmentHandling: attachmentHandlingSchema.optional(),
      imageReply: imageReplySchema.optional(),
      imageGeneration: imageGenerationSchema.optional(),
      pluginIds: z.array(z.string().uuid()).max(10).optional(),
      webSearch: z.enum(["disabled", "auto"]).optional(),
      webSearchSources: z.enum(["full", "compact", "hidden"]).default("full"),
      outputFormat: z.enum(["text", "json"]).default("text"),
    })
    .refine(
      (config) => !config.pluginIds?.length || config.outputFormat === "text",
      { message: "Plugins require text output" },
    )
    .refine(
      (config) =>
        !config.attachmentHandling?.enabled ||
        (config.outputFormat === "text" &&
          (!config.pluginIds?.length ||
            config.pluginIds.includes(config.attachmentHandling.pluginId))),
      {
        message:
          "Attachment handling requires text output and its explicitly bound plugin",
        path: ["attachmentHandling"],
      },
    )
    .refine((config) => !config.allowMemes || config.outputFormat === "text", {
      message: "Memes require text output",
    })
    .refine(
      (config) =>
        !config.imageReply?.enabled ||
        (config.outputFormat === "text" &&
          (!config.pluginIds?.length ||
            config.pluginIds.includes(config.imageReply.pluginId)) &&
          (!config.attachmentHandling?.enabled ||
            (config.attachmentHandling.pluginId ===
              config.imageReply.pluginId &&
              config.attachmentHandling.server === config.imageReply.server))),
      {
        message:
          "Image reply requires text output, an approved plugin and the same sandbox as attachment handling",
        path: ["imageReply"],
      },
    )
    .refine(
      (config) => {
        const generator = config.imageGeneration;
        if (!generator?.enabled) return true;
        const same = (target?: { pluginId: string; server: string }) =>
          !!target &&
          target.pluginId === generator.pluginId &&
          target.server === generator.server;
        return (
          config.outputFormat === "text" &&
          (!config.pluginIds?.length ||
            config.pluginIds.includes(generator.pluginId)) &&
          !(config.imageReply?.enabled && same(config.imageReply)) &&
          !(
            config.attachmentHandling?.enabled &&
            same(config.attachmentHandling)
          )
        );
      },
      {
        message:
          "Image generation requires text output, an approved plugin and a target distinct from the sandbox",
        path: ["imageGeneration"],
      },
    ),
  onSuccess: nextNodeIdSchema,
  onFailure: nextNodeIdSchema.optional(),
});

const replyNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("reply"),
  version: z.literal(1),
  config: z.object({
    text: z.string().min(1).max(4_000),
    replyToSourceMessage: z.boolean().default(false),
    retry: z
      .object({
        maxAttempts: z.number().int().min(1).max(5).default(2),
        initialDelayMs: z.number().int().min(0).max(5_000).default(250),
      })
      .default({ maxAttempts: 2, initialDelayMs: 250 }),
  }),
  onSuccess: nextNodeIdSchema,
  onFailure: nextNodeIdSchema.optional(),
});

const endNodeSchema = z.object({
  ...canvasNodeFields,
  id: nodeIdSchema,
  type: z.literal("end"),
  version: z.literal(1),
  config: z.object({
    result: z.enum(["succeeded", "skipped"]).default("succeeded"),
  }),
});

export const workflowNodeSchema = z.discriminatedUnion("type", [
  messageTriggerNodeSchema,
  conditionNodeSchema,
  logNodeSchema,
  renderTextNodeSchema,
  loadContextNodeSchema,
  transcribeAudioNodeSchema,
  aiChatNodeSchema,
  replyNodeSchema,
  endNodeSchema,
]);

export const workflowDefinitionSchema = z.object({
  schemaVersion: z.literal("1"),
  name: z.string().min(1).max(120),
  startNodeId: nodeIdSchema,
  maxSteps: z.number().int().min(1).max(128).default(64),
  nodes: z.array(workflowNodeSchema).min(1).max(64),
});

export type WorkflowNode = z.infer<typeof workflowNodeSchema>;
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;

function targets(node: WorkflowNode): readonly string[] {
  switch (node.type) {
    case "message-trigger":
      return node.onSuccess === undefined ? [] : [node.onSuccess];
    case "condition":
      return [node.onTrue, node.onFalse];
    case "log":
    case "render-text":
      return [node.onSuccess];
    case "load-context":
    case "ai-chat":
      return node.onFailure === undefined
        ? [node.onSuccess]
        : [node.onSuccess, node.onFailure];
    case "transcribe-audio":
      return [
        node.onSuccess,
        ...(node.onNoSpeech === undefined ? [] : [node.onNoSpeech]),
        ...(node.onUnsupported === undefined ? [] : [node.onUnsupported]),
        ...(node.onFailure === undefined ? [] : [node.onFailure]),
      ];
    case "reply":
      return node.onFailure === undefined
        ? [node.onSuccess]
        : [node.onSuccess, node.onFailure];
    case "end":
      return [];
  }
}

function validateSemantics(definition: WorkflowDefinition): void {
  const contextTemplatePaths = new Set([
    "context.event.type",
    "context.event.provider",
    "context.event.message.text",
    "context.event.message.senderId",
    "context.event.message.providerMessageId",
    "context.event.message.sentAt",
    "context.event.message.contentType",
    "context.event.message.isFromMe",
    "context.event.message.attachments",
    "context.event.message.attachmentCount",
    "context.event.message.linkPreview",
    "context.event.message.linkPreview.status",
    "context.event.message.linkPreview.items",
    "context.event.message.linkPreview.count",
    "context.event.message.linkPreview.primary",
    "context.event.message.linkPreview.primary.url",
    "context.event.message.linkPreview.primary.title",
    "context.event.message.linkPreview.primary.summary",
    "context.event.message.linkPreview.primary.siteName",
    "context.event.chat.providerChatId",
    "context.event.chat.type",
    "context.event.chat.displayName",
    "context.history.messages",
    "context.history.count",
    "context.history.participants",
  ]);
  const nodes = new Map<string, WorkflowNode>();
  for (const node of definition.nodes) {
    if (nodes.has(node.id)) {
      throw new Error(`Workflow node id '${node.id}' is duplicated.`);
    }
    if (
      node.type === "condition" &&
      node.config.operator !== "exists" &&
      node.config.value === undefined
    ) {
      throw new Error(`Condition node '${node.id}' requires a value.`);
    }
    if (node.type === "condition" && node.config.operator === "matches") {
      try {
        void new RegExp(
          node.config.value ?? "",
          node.config.caseSensitive ? "u" : "iu",
        );
      } catch {
        throw new Error(
          `Condition node '${node.id}' contains an invalid regex.`,
        );
      }
    }
    nodes.set(node.id, node);
  }

  const blocksByType = new Map(
    actionBlockDefinitions.map((block) => [block.type, block]),
  );
  const validateContextTemplate = (
    nodeId: string,
    template: string,
    field: string,
  ): void => {
    const pattern = /\{\{\s*([a-zA-Z][a-zA-Z0-9_.-]*)\s*\}\}/gu;
    for (const match of template.matchAll(pattern)) {
      const path = match[1];
      if (path === undefined) continue;
      if (contextTemplatePaths.has(path)) continue;
      const outputPath =
        /^context\.outputs\.([a-z][a-z0-9-]{0,63})\.([a-zA-Z][a-zA-Z0-9_-]{0,63})$/u.exec(
          path,
        );
      if (outputPath === null) {
        throw new Error(
          `Node '${nodeId}' ${field} uses unsupported Context path '${path}'.`,
        );
      }
      const sourceNodeId = outputPath[1];
      const outputName = outputPath[2];
      const source =
        sourceNodeId === undefined ? undefined : nodes.get(sourceNodeId);
      const sourceBlock =
        source === undefined ? undefined : blocksByType.get(source.type);
      if (
        source === undefined ||
        outputName === undefined ||
        !sourceBlock?.outputs.some((output) => output.name === outputName)
      ) {
        throw new Error(
          `Node '${nodeId}' ${field} references unknown output '${sourceNodeId ?? ""}.${outputName ?? ""}'.`,
        );
      }
    }
    if (template.replace(pattern, "").match(/\{\{|\}\}/u) !== null) {
      throw new Error(`Node '${nodeId}' ${field} has invalid template syntax.`);
    }
  };
  for (const node of definition.nodes) {
    if (node.type === "render-text") {
      validateContextTemplate(node.id, node.config.template, "text template");
    }
    if (node.type === "reply") {
      validateContextTemplate(node.id, node.config.text, "reply text");
    }
    if (node.type === "ai-chat") {
      validateContextTemplate(
        node.id,
        node.config.systemPrompt,
        "system prompt",
      );
      validateContextTemplate(
        node.id,
        node.config.promptTemplate,
        "prompt template",
      );
    }
    if (node.type === "reply" && node.inputs?.meme) {
      const meme = node.inputs.meme,
        text = node.inputs.text;
      const source =
        meme.kind === "output" ? nodes.get(meme.blockId) : undefined;
      if (
        meme.kind !== "output" ||
        meme.port !== "meme" ||
        source?.type !== "ai-chat" ||
        !source.config.allowMemes ||
        source.config.outputFormat !== "text" ||
        text?.kind !== "output" ||
        text.port !== "text" ||
        text.blockId !== source.id ||
        node.config.replyToSourceMessage
      )
        throw new Error(
          "Meme reply must bind text and meme from the same enabled text AI node, without native reply.",
        );
    }
    if (node.type === "ai-chat" && replyAttachmentsEnabled(node.config)) {
      const consumers = definition.nodes.filter(
        (n) =>
          n.type === "reply" &&
          n.inputs?.generatedImage?.kind === "output" &&
          n.inputs.generatedImage.blockId === node.id &&
          n.inputs.generatedImage.port === "generatedImage",
      );
      if (consumers.length !== 1)
        throw new Error(
          "Image reply requires exactly one connected Reply node.",
        );
    }
    if (node.type === "reply" && node.inputs?.generatedImage) {
      const image = node.inputs.generatedImage,
        text = node.inputs.text;
      const source =
        image.kind === "output" ? nodes.get(image.blockId) : undefined;
      if (
        image.kind !== "output" ||
        image.port !== "generatedImage" ||
        source?.type !== "ai-chat" ||
        !replyAttachmentsEnabled(source.config) ||
        node.config.replyToSourceMessage ||
        text?.kind !== "output" ||
        text.port !== "text" ||
        text.blockId !== source.id
      )
        throw new Error(
          "Image reply must bind text and image from the same enabled AI node without native reply.",
        );
    }
    for (const [inputName, reference] of Object.entries(node.inputs ?? {})) {
      if (reference.kind !== "output") continue;
      const source = nodes.get(reference.blockId);
      if (!source) {
        throw new Error(
          `Node '${node.id}' input '${inputName}' references missing node '${reference.blockId}'.`,
        );
      }
      const sourceBlock = blocksByType.get(source.type);
      const targetBlock = blocksByType.get(node.type);
      const sourcePort = sourceBlock?.outputs.find(
        (port) => port.name === reference.port,
      );
      const targetPort = targetBlock?.inputs.find(
        (port) => port.name === inputName,
      );
      if (!sourcePort || !targetPort) {
        throw new Error(
          `Node '${node.id}' input '${inputName}' references unknown output '${reference.blockId}.${reference.port}'.`,
        );
      }
      if (
        sourcePort.type !== targetPort.type &&
        !(sourcePort.type === "json" && targetPort.type === "string")
      ) {
        throw new Error(
          `Node '${node.id}' input '${inputName}' has an incompatible output reference.`,
        );
      }
    }
  }

  const trigger = definition.nodes.find(
    (node) => node.type === "message-trigger",
  );
  if (
    trigger?.type === "message-trigger" &&
    trigger.config.voice === true &&
    !definition.nodes.some((node) => node.type === "transcribe-audio")
  ) {
    throw new Error(
      "The voice entry requires a transcribe-audio node in the workflow.",
    );
  }

  if (!nodes.has(definition.startNodeId)) {
    throw new Error("The workflow start node does not exist.");
  }
  for (const node of definition.nodes) {
    for (const target of targets(node)) {
      if (!nodes.has(target)) {
        throw new Error(
          `Node '${node.id}' references missing node '${target}'.`,
        );
      }
    }
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (nodeId: string): void => {
    if (visiting.has(nodeId)) {
      throw new Error(`Workflow cycle detected at node '${nodeId}'.`);
    }
    if (visited.has(nodeId)) {
      return;
    }
    visiting.add(nodeId);
    const node = nodes.get(nodeId);
    if (node === undefined) {
      throw new Error(`Workflow node '${nodeId}' does not exist.`);
    }
    for (const target of targets(node)) {
      visit(target);
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  visit(definition.startNodeId);

  if (visited.size !== nodes.size) {
    const unreachable = [...nodes.keys()].filter(
      (nodeId) => !visited.has(nodeId),
    );
    throw new Error(
      `Workflow contains unreachable nodes: ${unreachable.join(", ")}.`,
    );
  }
}

export function parseWorkflowDefinition(value: unknown): WorkflowDefinition {
  const definition = workflowDefinitionSchema.parse(value);
  validateSemantics(definition);
  validateIdlePaths(definition);
  validateIdlePaths(definition, "scheduled-task");
  return definition;
}
