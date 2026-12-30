import type { AgentBudgetSnapshot } from "./agent-settings-types.js";
import type { AgentToolRegistry } from "./agent-tool-registry.js";
import type { AiRouteRequest, AiRouteSuccess } from "./ai-types.js";
import type { HistoricalImageCandidate } from "./chat-image-session.js";
import type { RunImageSession } from "./run-image-session.js";

export interface DerivedPluginTransportBindings {
  readonly attachmentHandling?: NonNullable<
    AiRouteRequest["attachmentInput"]
  >["config"];
  readonly imageReply?: NonNullable<
    AiRouteRequest["imageReplyInput"]
  >["config"];
  readonly generator?: NonNullable<
    AiRouteRequest["imageReplyInput"]
  >["generator"];
}

export interface AgentPluginSession {
  readonly guidance: string;
  readonly raw: unknown;
  snapshot(): NonNullable<AgentBudgetSnapshot["plugins"]>;
  catalogue(): readonly unknown[];
  deriveTransportBindings?(): DerivedPluginTransportBindings;
  register(
    registry: AgentToolRegistry,
    visual: RunImageSession,
    supportsImageTools: () => Promise<boolean>,
  ): void;
  close(): Promise<void>;
}

export interface AgentPluginCapability {
  create(pluginIds: string[]): Promise<AgentPluginSession>;
  createForScope?(scope: {
    workflowId: string;
    providerChatId: string;
  }): Promise<AgentPluginSession | null>;
}

export interface AgentAttachmentSession {
  readonly guidance: string;
  register(registry: AgentToolRegistry): void;
  stageCatalogue(): unknown;
  initialCatalogue(
    remainingBytes: number,
  ): Promise<{ text: string; commit?: () => void }>;
  validate(): Promise<void>;
  close(): Promise<void>;
}

export interface AgentAttachmentCapability {
  readonly catalogueGuidance: string;
  readonly canCreateSession: boolean;
  initialCatalogue(
    context: NonNullable<AiRouteRequest["attachmentContext"]>,
    remainingBytes: number,
  ): Promise<{ text: string; commit?: () => void }>;
  create(
    input: NonNullable<AiRouteRequest["attachmentInput"]>,
    plugins: AgentPluginSession,
  ): Promise<AgentAttachmentSession>;
}

export interface AgentGeneratedImageSession {
  readonly guidance: string;
  register(registry: AgentToolRegistry): void;
  selection(): NonNullable<AiRouteSuccess["generatedImage"]> | null;
  validate(): Promise<void>;
  close(success: boolean): Promise<void>;
}

export interface AgentGeneratedImageCapability {
  create(
    input: NonNullable<AiRouteRequest["imageReplyInput"]>,
    plugins: AgentPluginSession,
  ): AgentGeneratedImageSession;
}

export interface AgentMemeDiagnosticsResult {
  requestDetails: Readonly<Record<string, unknown>> | null;
  responseDetails: Readonly<Record<string, unknown>> | null;
  resultCount: number | null;
  errorCode: string | null;
}

export interface AgentMemeSession {
  register(registry: AgentToolRegistry): void;
  selection(): NonNullable<AiRouteSuccess["selectedMeme"]> | null;
}

export interface AgentMemeCapability {
  readonly protocol: string;
  create(): AgentMemeSession;
  diagnostics(
    toolName: string,
    rawArgs: string,
    content: string,
    errorCode: string | null,
    skipped: boolean,
  ): AgentMemeDiagnosticsResult;
}

export interface AgentMemorySession {
  readonly id: string;
  imagesEnabled: boolean;
  stageAttachmentCatalogue?: (() => unknown) | undefined;
  register(registry: AgentToolRegistry): void;
  validate(): Promise<boolean>;
  render(text: string, outputFormat?: "text" | "json"): string | null;
  references(): string[];
  imageCandidates(): HistoricalImageCandidate[];
}

export interface AgentMemoryCapability {
  readonly sharedProtocol: string;
  readonly toolNames: ReadonlySet<string>;
  createSession(
    event: NonNullable<AiRouteRequest["memoryEvent"]>,
    executionId: string,
  ): Promise<AgentMemorySession | null>;
  stripCitationMarkers(
    text: string,
    outputFormat?: "text" | "json",
  ): string | null;
  chatCountDiagnostics(
    rawArgs: string,
    content: string,
  ): Record<string, unknown>;
}

export interface AgentRunnerCapabilities {
  memory?: AgentMemoryCapability;
  memes?: AgentMemeCapability;
  plugins?: AgentPluginCapability;
  attachments?: AgentAttachmentCapability;
  generatedImages?: AgentGeneratedImageCapability;
}
