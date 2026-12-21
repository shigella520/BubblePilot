import type {
  AgentRunner,
  AiRoutingService,
  ImageSummaryRepository,
  NativeImageInputService,
} from "../ai/index.js";
import type { ArchiveRepository } from "../archive/index.js";
import type { GeneratedImageDelivery } from "../generated-images/index.js";
import { messageAuthor } from "../identity/index.js";
import type { ReplyGateway } from "../integrations/index.js";
import type { MemeDeliveryService } from "../memes/index.js";
import type { TaskService } from "../scheduled-tasks/index.js";
import { AiChatNodeHandler } from "./ai-chat-node-handler.js";
import {
  contextLoadFailure,
  contextLoadRetryPolicy,
} from "./context-load-failure.js";
import type { ContextSettingsService } from "./context-settings-service.js";
import type { ConversationContextService } from "./conversation-context-service.js";
import {
  BaseNodeHandler,
  messageField,
  renderContextTemplate,
  type NodeExecutionContext,
  type NodeHandler,
  type NodeHandlerResult,
  type NodeRetryPolicy,
} from "./node-handler-base.js";
import { ReplyNodeHandler } from "./reply-node-handler.js";
import type {
  MemberMemoryTools,
  RoleMemoryPromptReader,
} from "../role-memory/index.js";
import type { TranscriptionService } from "../speech/index.js";
import {
  TranscribeAudioNodeHandler,
  type StoredTranscriptReader,
} from "./transcribe-audio-node-handler.js";
import type { WorkflowNode } from "./workflow-definition.js";
import { WorkflowExecutionError } from "./workflow-errors.js";
import type { WorkflowRepository } from "./workflow-repository.js";

export { aiChatInputPayloadBytes } from "../ai/index.js";
export { conversationHistoryMessages } from "./ai-chat-node-handler.js";
export type {
  NodeExecutionContext,
  NodeHandler,
  NodeHandlerResult,
  NodeRetryPolicy,
} from "./node-handler-base.js";

class MessageTriggerNodeHandler extends BaseNodeHandler {
  readonly type = "message-trigger" as const;

  execute(
    node: WorkflowNode,
    _context: NodeExecutionContext,
  ): Promise<NodeHandlerResult> {
    void _context;
    this.assertType(node, this.type);
    return Promise.resolve({
      status: "succeeded",
      nextNodeId: node.onSuccess ?? null,
      outputSummary: { matched: true },
    });
  }
}

class ConditionNodeHandler extends BaseNodeHandler {
  readonly type = "condition" as const;

  execute(
    node: WorkflowNode,
    context: NodeExecutionContext,
  ): Promise<NodeHandlerResult> {
    this.assertType(node, this.type);
    const value = messageField(context.envelope, node.config.field);
    const expected = node.config.value ?? "";
    const candidate = node.config.caseSensitive
      ? value
      : value?.toLocaleLowerCase("en-US");
    const normalizedExpected = node.config.caseSensitive
      ? expected
      : expected.toLocaleLowerCase("en-US");
    let matched: boolean;
    switch (node.config.operator) {
      case "exists":
        matched = value !== null && value.length > 0;
        break;
      case "equals":
        matched = candidate === normalizedExpected;
        break;
      case "contains":
        matched = candidate?.includes(normalizedExpected) ?? false;
        break;
      case "starts-with":
        matched = candidate?.startsWith(normalizedExpected) ?? false;
        break;
      case "matches":
        matched =
          value !== null &&
          new RegExp(expected, node.config.caseSensitive ? "u" : "iu").test(
            value,
          );
        break;
    }
    return Promise.resolve({
      status: "succeeded",
      nextNodeId: matched ? node.onTrue : node.onFalse,
      outputSummary: { matched, field: node.config.field },
    });
  }
}

class LogNodeHandler extends BaseNodeHandler {
  readonly type = "log" as const;

  execute(node: WorkflowNode): Promise<NodeHandlerResult> {
    this.assertType(node, this.type);
    return Promise.resolve({
      status: "succeeded",
      nextNodeId: node.onSuccess,
      outputSummary: { message: node.config.message },
    });
  }
}

class RenderTextNodeHandler extends BaseNodeHandler {
  readonly type = "render-text" as const;

  execute(
    node: WorkflowNode,
    context: NodeExecutionContext,
  ): Promise<NodeHandlerResult> {
    this.assertType(node, this.type);
    const rendered = renderContextTemplate(node.config.template, context);
    if (rendered.length > 32_000) {
      throw new WorkflowExecutionError(
        "RENDERED_TEXT_TOO_LARGE",
        "The rendered text exceeds the 32,000 character limit.",
        false,
      );
    }
    return Promise.resolve({
      status: "succeeded",
      nextNodeId: node.onSuccess,
      outputSummary: { characters: rendered.length },
      outputs: { text: rendered },
    });
  }
}

class LoadContextNodeHandler extends BaseNodeHandler {
  readonly type = "load-context" as const;

  override retryPolicy(): NodeRetryPolicy {
    return { ...contextLoadRetryPolicy };
  }

  constructor(
    private readonly archive: ArchiveRepository,
    private readonly conversationContext?: ConversationContextService,
    private readonly imageSummaries?: Pick<
      ImageSummaryRepository,
      "listForProviderMessageIds"
    >,
    private readonly contextSettings?: ContextSettingsService,
  ) {
    super();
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
    try {
      const settings = await this.contextSettings?.view();
      const loaded = settings
        ? await this.conversationContext?.load({
            timeZone: context.timeZone,
            executionId: context.executionId,
            provider: context.envelope.provider,
            providerChatId: context.envelope.chat.providerChatId,
            beforeProviderMessageId:
              context.envelope.message?.providerMessageId ?? "",
            ...(context.envelope.message === null
              ? { backgroundExecutionId: context.executionId }
              : {}),
            // Window fields only: snapshots must not carry the ordering delay.
            settings: {
              includeFromMe: settings.includeFromMe,
              baseMessageWindow: settings.baseMessageWindow,
              characterLimit: settings.characterLimit,
              redundancyMessageWindow: settings.redundancyMessageWindow,
            },
            settingsVersion: settings.version,
            orderingDelayMs: settings.orderingDelayMs,
            contextSnapshot:
              context.contextSnapshot?.contract === "raw-context-v1" ||
              context.contextSnapshot?.contract === "raw-context-v2"
                ? context.contextSnapshot
                : null,
          })
        : undefined;
      if (settings && !loaded)
        throw new Error("Conversation context is unavailable.");
      const loadedMessages =
        loaded?.messages ??
        (await this.archive.loadRecentMessages(
          context.envelope.chat.providerChatId,
          {
            // Lightweight hosts without persistence initialize at the base window.
            limit: settings?.baseMessageWindow ?? 10,
            maxCharacters: settings?.characterLimit ?? 6_000,
            includeFromMe: settings?.includeFromMe ?? true,
            beforeProviderMessageId:
              context.envelope.message?.providerMessageId ?? "",
          },
        ));
      const imageSummaries = loaded
        ? undefined
        : await this.imageSummaries?.listForProviderMessageIds(
            loadedMessages.map((message) => message.providerMessageId),
          );
      const messages = loadedMessages.map((message) => ({
        ...message,
        imageSummaries:
          message.imageSummaries ??
          imageSummaries?.get(message.providerMessageId) ??
          [],
      }));
      context.history.splice(0, context.history.length, ...messages);
      context.historyCoverage = loaded?.historyCoverage;
      context.contextIncompleteReasons = loaded?.contextIncompleteReasons;
      const participants = await this.archive.listParticipantIdentities(
        context.envelope.chat.providerChatId,
      );
      for (const senderId of Object.keys(context.participantIdentities)) {
        delete context.participantIdentities[senderId];
      }
      for (const participant of participants) {
        context.participantIdentities[participant.senderId] = participant;
      }
      return {
        status: "succeeded",
        nextNodeId: node.onSuccess,
        outputSummary: {
          messageCount: messages.length,
          characters: messages.reduce(
            (total, message) => total + message.body.length,
            0,
          ),
          authorAttributions: messages.map((m) => ({
            providerMessageId: m.providerMessageId,
            author: messageAuthor(m),
          })),
          attributionConflictCount: messages.filter(
            (m) =>
              m.author?.kind === "unknown-self" &&
              m.author.reason === "ambiguous",
          ).length,
          unknownSelfCount: messages.filter(
            (m) => messageAuthor(m).kind === "unknown-self",
          ).length,
          includesSentMessages: messages.some((message) => message.isFromMe),
          participantIdentityCount: participants.length,
          contextSnapshot: loaded?.contextSnapshot ?? null,
          contextCharacters:
            loaded?.contextCharacters ??
            messages.reduce((total, message) => total + message.body.length, 0),
          temporaryOverflowCharacters: loaded?.temporaryOverflowCharacters ?? 0,
          truncatedMessageCount: loaded?.truncatedMessageCount ?? 0,
          contextIncomplete: loaded?.contextIncomplete ?? false,
          historyCoverage: loaded?.historyCoverage ?? null,
          contextIncompleteReasons: loaded?.contextIncompleteReasons ?? [],
          orderingWaitMs: loaded?.orderingWaitMs ?? 0,
        },
        outputs: {
          messages,
          count: messages.length,
          participants,
        },
      };
    } catch (error) {
      const failure = contextLoadFailure(error);
      throw new WorkflowExecutionError(
        "CONTEXT_LOAD_FAILED",
        failure.reason,
        failure.retryable,
        false,
        { cause: error },
        { contextLoadFailure: failure },
      );
    }
  }
}

class EndNodeHandler extends BaseNodeHandler {
  readonly type = "end" as const;

  execute(node: WorkflowNode): Promise<NodeHandlerResult> {
    this.assertType(node, this.type);
    return Promise.resolve({
      status: node.config.result,
      nextNodeId: null,
      completionStatus: node.config.result,
      outputSummary: { result: node.config.result },
    });
  }
}

export class NodeRegistry {
  private readonly handlers = new Map<string, NodeHandler>();

  register(handler: NodeHandler): void {
    const key = this.key(handler.type, handler.version);
    if (this.handlers.has(key)) {
      throw new Error(`Node handler '${key}' is already registered.`);
    }
    this.handlers.set(key, handler);
  }

  resolve(node: WorkflowNode): NodeHandler {
    const handler = this.handlers.get(this.key(node.type, node.version));
    if (handler === undefined) {
      throw new WorkflowExecutionError(
        "UNKNOWN_NODE_TYPE",
        `No handler is registered for '${node.type}@${node.version}'.`,
        false,
      );
    }
    return handler;
  }

  private key(type: string, version: number): string {
    return `${type}@${version}`;
  }
}

export function createDefaultNodeRegistry(
  repository: WorkflowRepository,
  gateway: ReplyGateway,
  capabilities?: {
    archive: ArchiveRepository;
    aiRouting: AiRoutingService;
    aiAgent?: AgentRunner;
    tasks?: TaskService;
    memeDelivery?: MemeDeliveryService;
    imageDelivery?: GeneratedImageDelivery;
    imageInput?: NativeImageInputService;
    conversationContext?: ConversationContextService;
    imageSummaries?: ImageSummaryRepository;
    contextSettings?: ContextSettingsService;
    transcription?: {
      service: TranscriptionService;
      stored: StoredTranscriptReader;
    };
    roleMemory?: RoleMemoryPromptReader;
    memberMemory?: Pick<MemberMemoryTools, "tools">;
  },
): NodeRegistry {
  const registry = new NodeRegistry();
  registry.register(new MessageTriggerNodeHandler());
  registry.register(new ConditionNodeHandler());
  registry.register(new LogNodeHandler());
  registry.register(new RenderTextNodeHandler());
  if (capabilities !== undefined) {
    registry.register(
      new LoadContextNodeHandler(
        capabilities.archive,
        capabilities.conversationContext,
        capabilities.imageSummaries,
        capabilities.contextSettings,
      ),
    );
    if (capabilities.transcription)
      registry.register(
        new TranscribeAudioNodeHandler(
          capabilities.transcription.service,
          capabilities.transcription.stored,
        ),
      );
    registry.register(
      new AiChatNodeHandler(
        capabilities.aiRouting,
        capabilities.aiAgent,
        capabilities.imageInput,
        capabilities.tasks,
        capabilities.roleMemory,
        capabilities.memberMemory,
      ),
    );
  }
  registry.register(
    new ReplyNodeHandler(
      repository,
      gateway,
      capabilities?.memeDelivery,
      capabilities?.imageDelivery,
    ),
  );
  registry.register(new EndNodeHandler());
  return registry;
}
