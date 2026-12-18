import type { PreparedImageInput } from "./native-image-input.js";
import type { AttachmentContext } from "../attachments/index.js";
import type { AttachmentRunInput } from "../attachments/index.js";
import type { RegisteredAgentTool } from "./agent-tool-registry.js";
import type { ChatImageSession } from "./chat-image-session.js";
import type { ChatImageScope } from "./chat-image-source.js";
import type { SelectedMeme } from "../memes/index.js";
import type { AgentBudgetSnapshot } from "./agent-settings-types.js";
import { z } from "zod";

const parameterValueSchema = z.union([
  z.string().max(1_000),
  z.number().finite(),
  z.boolean(),
]);

const aiProviderConfigurationBaseSchema = z.object({
  name: z.string().trim().min(1).max(120),
  apiKind: z.enum(["chat-completions", "responses"]),
  baseUrl: z
    .string()
    .url()
    .max(2_000)
    .refine(
      (value) => ["http:", "https:"].includes(new URL(value).protocol),
      "The AI provider base URL must use HTTP or HTTPS.",
    ),
  model: z.string().trim().min(1).max(200),
  secretRef: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,127}$/)
    .optional(),
  secret: z.string().min(1).max(4_096).optional(),
  parameters: z
    .record(
      z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
      parameterValueSchema,
    )
    .refine((value) => Object.keys(value).length <= 20, {
      message: "A provider can define at most 20 parameters.",
    })
    .default({}),
  requestTimeoutMs: z.number().int().min(1_000).max(360_000).default(30_000),
  reasoningEffort: z
    .enum([
      "default",
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ])
    .default("default"),
  reasoningPassthrough: z
    .enum(["disabled", "same-provider"])
    .default("disabled"),
  toolSchemaMode: z.enum(["strict", "compatible"]).default("strict"),
  sessionAffinity: z
    .enum(["disabled", "session-id-header"])
    .default("disabled"),
  enabled: z.boolean().default(true),
  capabilities: z
    .object({
      functionCalling: z.boolean().default(false),
      hostedWebSearch: z.boolean().default(false),
      imageInput: z.boolean().default(false),
    })
    .default({
      functionCalling: false,
      hostedWebSearch: false,
      imageInput: false,
    }),
});

// API keys are optional: local OpenAI-compatible servers such as Ollama do
// not require authentication. Remote providers can still provide secret or
// secretRef as usual.
export const aiProviderConfigurationSchema = aiProviderConfigurationBaseSchema;

export const aiProviderUpdateSchema = aiProviderConfigurationBaseSchema.extend({
  expectedVersion: z.number().int().positive(),
});

export const aiProviderEnabledSchema = z.object({
  enabled: z.boolean(),
  expectedVersion: z.number().int().positive(),
});

export const aiProviderReorderSchema = z.object({
  providers: z
    .array(
      z.object({
        id: z.string().uuid(),
        expectedVersion: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(100),
});

export const aiRouteRetryPolicySchema = z.object({
  maxRounds: z.number().int().min(1).max(5).default(2),
  initialDelayMs: z.number().int().min(0).max(10_000).default(500),
});

export const aiRouteDegradePolicySchema = z.object({
  failureThreshold: z.number().int().min(1).max(100).default(3),
  cooldownMs: z.number().int().min(1_000).max(3_600_000).default(60_000),
});

export const aiRouteConfigurationSchema = z.object({
  name: z.string().trim().min(1).max(120),
  providerIds: z.array(z.string().uuid()).max(100).default([]),
  fallbackEnabled: z.boolean().default(true),
  retryPolicy: aiRouteRetryPolicySchema.default({
    maxRounds: 2,
    initialDelayMs: 500,
  }),
  degradePolicy: aiRouteDegradePolicySchema.default({
    failureThreshold: 3,
    cooldownMs: 60_000,
  }),
  enabled: z.boolean().default(true),
});

export const aiRouteUpdateSchema = aiRouteConfigurationSchema.extend({
  expectedVersion: z.number().int().positive(),
});

export const aiRouteEnabledSchema = z.object({
  enabled: z.boolean(),
  expectedVersion: z.number().int().positive(),
});

export type AiApiKind = "chat-completions" | "responses";
export type AiToolSchemaMode = "strict" | "compatible";
export type AiSessionAffinity = "disabled" | "session-id-header";
export type AiReasoningEffort =
  "default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type AiReasoningPassthrough = "disabled" | "same-provider";
export type AiCapabilityProbeState = "verified" | "failed" | "unknown";
export type WebSearchPolicy = "disabled" | "auto";
export type WebSearchSourceDisplay = "full" | "compact" | "hidden";
export type WebSearchFailurePolicy = "mode-default" | "fail" | "continue";
export interface WebSearchExecutionOptions {
  signal?: AbortSignal;
  deadline?: number;
  maxAttempts?: number;
  attemptTimeoutMs?: number;
  retryDelayMs?: number;
  maxResults?: number;
}
export interface AiProviderCapabilities {
  functionCalling: boolean;
  hostedWebSearch: boolean;
  imageInput?: boolean;
}
export interface AiProviderCapabilityProbe {
  functionCalling: AiCapabilityProbeState;
  hostedWebSearch: AiCapabilityProbeState;
  imageInput?: AiCapabilityProbeState;
  checkedAt: string | null;
}
export type AiProviderParameters = Readonly<
  Record<string, string | number | boolean>
>;
export type AiProviderHealthState = "healthy" | "degraded" | "half-open";

export interface AiProviderConfiguration {
  name: string;
  apiKind: AiApiKind;
  baseUrl: string;
  model: string;
  secretRef?: string | undefined;
  secret?: string | null | undefined;
  parameters: AiProviderParameters;
  requestTimeoutMs: number;
  reasoningEffort?: AiReasoningEffort;
  reasoningPassthrough?: AiReasoningPassthrough;
  sessionAffinity?: AiSessionAffinity;
  toolSchemaMode?: AiToolSchemaMode;
  enabled: boolean;
  capabilities?: AiProviderCapabilities | undefined;
}

export interface AiProviderRecord extends AiProviderConfiguration {
  secret?: string | null | undefined;
  id: string;
  sortOrder: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  capabilityProbe?: AiProviderCapabilityProbe | undefined;
}

export interface AiProviderHealth {
  providerId: string;
  state: AiProviderHealthState;
  consecutiveFailures: number;
  degradedUntil: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorCode: string | null;
  version: number;
  updatedAt: string;
}

export interface AiProviderView extends Omit<
  AiProviderRecord,
  "secret" | "secretRef"
> {
  secretConfigured: boolean;
  health: AiProviderHealth;
  capabilityProbe: AiProviderCapabilityProbe;
}

export interface AiRouteRetryPolicy {
  maxRounds: number;
  initialDelayMs: number;
}

export interface AiRouteDegradePolicy {
  failureThreshold: number;
  cooldownMs: number;
}

export interface AiRouteConfiguration {
  name: string;
  providerIds: readonly string[];
  fallbackEnabled: boolean;
  retryPolicy: AiRouteRetryPolicy;
  degradePolicy: AiRouteDegradePolicy;
  enabled: boolean;
}

export interface AiProviderRouteRecord extends AiRouteConfiguration {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiProviderRouteView extends AiProviderRouteRecord {
  configuredProviderIds: readonly string[];
  effectiveProviderIds: readonly string[];
  unavailableProviderIds: readonly string[];
}

export interface AiProviderTestResult {
  success: boolean;
  providerId: string;
  model: string;
  durationMs: number;
  errorCode: string | null;
  message: string;
  checks: readonly AiProviderTestCheck[];
}

export interface AiProviderTestCheck {
  name: "connectivity" | "functionCalling" | "hostedWebSearch" | "imageInput";
  status: "verified" | "failed" | "unknown";
  attempts: number;
  durationMs: number;
  errorCode: string | null;
  httpStatus: number | null;
  providerRequestId: string | null;
  responsePreview: string | null;
}

export interface AiRouteSnapshot {
  route: AiProviderRouteRecord;
  providers: readonly AiProviderRecord[];
}

export interface AiCandidate {
  provider: AiProviderRecord;
  healthState: AiProviderHealthState;
}

export interface AiCandidateSelection {
  candidates: readonly AiCandidate[];
  unavailable: readonly {
    candidate: AiCandidate;
    reason: "health-cooldown" | "probe-busy";
  }[];
  nextAvailableAt: string | null;
}

export type AiRouteTracePhase =
  "standard" | "image-original" | "image-degraded";

export type AiRouteCandidateDecisionReason =
  | "eligible"
  | "provider-unavailable"
  | "provider-disabled"
  | "secret-missing"
  | "image-capability-disabled"
  | "image-capability-unverified"
  | "web-search-unsupported"
  | "local-tools-unsupported"
  | "health-cooldown"
  | "health-unavailable"
  | "retry-not-eligible"
  | "fallback-stopped"
  | "probe-busy"
  | "attempted";

export interface AiRouteCandidateDecision {
  providerId: string;
  providerName: string | null;
  providerVersion: number | null;
  model: string | null;
  configuredPosition: number;
  round: number | null;
  sequence: number | null;
  decision: "eligible" | "excluded" | "skipped" | "attempted";
  reason: AiRouteCandidateDecisionReason;
  healthState: AiProviderHealthState | null;
  imageInputConfigured: boolean | null;
  imageInputProbe: AiCapabilityProbeState | null;
}

export interface AiRouteTraceRecordInput {
  id: string;
  executionId: string | null;
  backgroundOperationId: string | null;
  purpose:
    "workflow-reply" | "image-summary" | "meme-summary" | "memory-reflection";
  nodeId: string;
  routeId: string;
  routeName: string | null;
  routeVersion: number | null;
  agentTurn: number;
  phase: AiRouteTracePhase;
  requestRequirements: Readonly<{
    hasImages: boolean;
    allowImageDegrade: boolean;
    requiresTools: boolean;
    webSearch: WebSearchPolicy | null;
  }>;
  fallbackEnabled: boolean | null;
  maxRounds: number | null;
  candidateDecisions: readonly AiRouteCandidateDecision[];
  terminalStatus: "succeeded" | "failed";
  terminalCode: string | null;
  durationMs: number;
}

export interface AiRouteTraceView extends AiRouteTraceRecordInput {
  createdAt: string;
}

export interface AiTextContentPart {
  type: "text";
  text: string;
}

export interface ImageInputDiagnostic {
  version: 1;
  imageRef: string;
  messageId: string;
  providerMessageId: string;
  attachmentIndex: number;
  scope: ChatImageScope;
  historical: boolean;
  trigger: "automatic" | "tool";
  toolCallId: string | null;
  round: number;
  contentHash: string;
  width: number | null;
  height: number | null;
  processingVersion:
    "bluebubbles-compatible-original-false" | "bluebubbles-compatible-exif-v2";
}
export interface ImageRequestManifest {
  version: 1;
  dispatched: boolean;
  images: { imageInputId: string; contentHash: string }[];
}
export interface AiImageContentPart {
  imageInput?: { imageInputId: string; contentHash: string };
  type: "image";
  dataUrl: string;
  detail: "low" | "high" | "auto";
  label: string;
}

export type AiContentPart = AiTextContentPart | AiImageContentPart;

/**
 * Provider-bound reasoning artifacts captured during an Agent tool loop.
 * Never persisted to long-term chat history and only replayed back to the
 * exact same provider when `reasoningPassthrough === "same-provider"`.
 */
export interface AiAssistantReasoningState {
  sourceProviderId: string;
  apiKind: AiApiKind;
  reasoningContent?: string;
  reasoningDetails?: readonly unknown[];
  responseItems?: readonly Readonly<Record<string, unknown>>[];
}

export interface AiChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | readonly AiContentPart[];
  /** Internal-only stable identity used for cache diagnostics; never serialized. */
  traceMessageId?: string;
  /** Trusted assembly metadata, never included in Provider payloads. */
  promptRegion?: AiRequestTraceItem["region"];
  promptLinkPreviewHash?: string;
  toolCallId?: string;
  toolCalls?: readonly AiToolCall[];
  /** Internal-only reasoning artifacts for same-provider multi-turn tool replay. */
  reasoningState?: AiAssistantReasoningState;
}

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
}

export interface AiToolCall {
  id: string;
  name: string;
  arguments: string;
  /** Provider-specific opaque tool_call extensions (e.g. thought_signature); replayed only to the same provider. */
  extraFields?: Readonly<Record<string, unknown>>;
}

export interface AiChatRequest {
  /** Internal only: a trusted prepared attachment permits an empty final text. */
  allowEmptyOutput?: boolean;
  messages: readonly AiChatMessage[];
  maxOutputTokens: number;
  temperature: number | null;
  /** Internal execution identity for process-local request diagnostics. */
  executionId?: string;
  clientRequestId?: string;
  sessionId?: string;
  promptTraceKey?: string;
  webSearch?: WebSearchPolicy | undefined;
  maxToolCalls?: number;
  tools?: readonly AiToolDefinition[];
  toolChoice?: "auto" | "required";
}

export interface AiRequestTraceItem {
  index: number;
  role: string;
  contentKinds: readonly string[];
  textCharacters: number;
  imageCount: number;
  imageBytes: number;
  historyMessageIdHash: string | null;
  textHash: string;
  imageContentHash: string | null;
  linkPreviewHash: string | null;
  itemHash: string;
  prefixHash: string;
  region:
    | "system"
    | "history"
    | "participants"
    | "link-previews"
    | "attachments"
    | "diagnostics"
    | "dynamic";
}

export interface AiRequestTrace {
  traceKeyHash: string;
  apiKind: "chat-completions" | "responses";
  requestHash: string;
  configurationHash: string;
  previousRequestHash: string | null;
  previousItemCount: number | null;
  sharedPrefixItemCount: number | null;
  configurationMatchesPrevious: boolean | null;
  previousRequestIsExactPrefix: boolean | null;
  cacheKeyHash: string | null;
  cacheKeyMatchesPrevious: boolean | null;
  divergenceIndex: number | null;
  divergenceRegion: AiRequestTraceItem["region"] | null;
  divergenceReason:
    | "request-unchanged"
    | "append-only-growth"
    | "request-configuration-changed"
    | "cache-key-changed"
    | "system-prompt-changed"
    | "history-window-shifted"
    | "history-message-changed"
    | "participant-mapping-changed"
    | "link-preview-changed"
    | "history-image-selection-changed"
    | "history-image-content-changed"
    | "current-image-selection-changed"
    | "current-image-content-changed"
    | "image-download-state-changed"
    | "dynamic-input-changed"
    | "unknown"
    | null;
  items: readonly AiRequestTraceItem[];
}

export interface AiCallDiagnostics {
  imageInputs?: ImageRequestManifest | null;
  clientRequestId: string | null;
  providerRequestId: string | null;
  httpStatus: number | null;
  requestHash: string;
  requestMessageCount: number;
  requestCharacters: number;
  responseBytes: number | null;
  responseBodyHash: string | null;
  responseFinishReason: string | null;
  responseContentCharacters: number | null;
  /** Returned reasoning text/summary length; null if absent. Legacy zero may be unmeasured. */
  responseReasoningCharacters: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  cachedPromptTokens: number | null;
  cacheWritePromptTokens: number | null;
  cacheMissPromptTokens: number | null;
  requestTrace?: AiRequestTrace | null;
}

export type AiFailureCategory =
  | "timeout"
  | "connection"
  | "rate-limit"
  | "server-error"
  | "authentication"
  | "model"
  | "invalid-response"
  | "empty-output"
  | "content-safety"
  | "configuration";

export interface AiCallFailure {
  status: "failed";
  category: AiFailureCategory;
  code: string;
  summary: string;
  retryable: boolean;
  fallbackAllowed: boolean;
  countsForDegrade: boolean;
  durationMs: number;
  diagnostics?: AiCallDiagnostics;
}

export type AiCallResult =
  | {
      status: "succeeded";
      text: string;
      toolCalls?: readonly AiToolCall[];
      reasoningState?: AiAssistantReasoningState;
      durationMs: number;
      diagnostics?: AiCallDiagnostics;
    }
  | AiCallFailure;

export interface AiAttemptRecordInput {
  executionId: string | null;
  purpose:
    "workflow-reply" | "image-summary" | "meme-summary" | "memory-reflection";
  backgroundOperationId: string | null;
  routeTraceId?: string | null;
  routePhase?: AiRouteTracePhase;
  nodeId: string;
  routeId: string;
  routeVersion: number;
  providerId: string;
  providerName: string;
  providerVersion: number;
  model: string;
  agentTurn: number;
  round: number;
  sequence: number;
  status: "succeeded" | "failed";
  selectionHealthState: AiProviderHealthState;
  healthState: AiProviderHealthState;
  durationMs: number;
  errorCategory: AiFailureCategory | null;
  errorCode: string | null;
  retryable: boolean | null;
  fallbackAllowed: boolean | null;
  diagnostics: AiCallDiagnostics | null;
}

export interface AiProviderAttemptView extends AiAttemptRecordInput {
  id: string;
  createdAt: string;
}

export const aiUsageHoursSchema = z.union([
  z.literal(1),
  z.literal(6),
  z.literal(12),
  z.literal(24),
  z.literal(48),
]);

export type AiUsageHours = z.infer<typeof aiUsageHoursSchema>;

export interface AiUsageMetrics {
  requestCount: number;
  succeededRequestCount: number;
  failedRequestCount: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cachedPromptTokens: number | null;
  cacheEligiblePromptTokens: number;
  cacheHitRate: number | null;
  cacheDataCoverage: number | null;
}

export interface AiProviderUsagePeriods {
  providerId: string;
  providerName: string;
  today: AiUsageMetrics;
  week: AiUsageMetrics;
  month: AiUsageMetrics;
}

export interface AiUsageSeriesProviderPoint extends AiUsageMetrics {
  providerId: string;
}

export interface AiUsageSeriesPoint {
  bucketStart: string;
  providers: readonly AiUsageSeriesProviderPoint[];
}

export interface AiUsageReport {
  generatedAt: string;
  timeZone: string;
  hours: AiUsageHours;
  bucketMinutes: 1 | 5 | 15 | 30;
  providers: readonly { id: string; name: string }[];
  periods: readonly AiProviderUsagePeriods[];
  series: readonly AiUsageSeriesPoint[];
}

export interface AiRouteSuccess {
  /** Mode of the provider that produced this turn, including fallback. */
  toolSchemaMode?: AiToolSchemaMode;
  reasoningState?: AiAssistantReasoningState;
  selectedMeme?: SelectedMeme | null;
  generatedImage?: GeneratedImageRef | null;
  agentBudget?: AgentBudgetSnapshot;
  status: "succeeded";
  text: string;
  toolCalls: readonly AiToolCall[];
  providerId: string;
  providerName: string;
  providerVersion: number;
  model: string;
  routeVersion: number;
  round: number;
  attemptCount: number;
  durationMs: number;
  diagnostics: AiCallDiagnostics | null;
}

export interface AiRouteFailure {
  agentBudget?: AgentBudgetSnapshot;
  status: "failed";
  code: string;
  summary: string;
  retryable: boolean;
  attemptCount: number;
}

export type AiRouteResult = AiRouteSuccess | AiRouteFailure;

export interface AiRouteRequest {
  /** Internal ownership guard, checked before every provider call, including fallback/retry. */
  beforeProviderCall?: () => Promise<boolean>;
  allowEmptyOutput?: boolean;
  attachmentContext?: AttachmentContext;
  attachmentInput?: AttachmentRunInput;
  imageReplyInput?: ImageReplyInput;
  runtimeTools?: RegisteredAgentTool[];
  idleDecision?: boolean;
  imageSession?: ChatImageSession | undefined;
  preparedImageInput?: PreparedImageInput | undefined;
  allowMemes?: boolean;
  pluginIds?: string[];
  pluginScope?: {
    workflowId: string;
    providerChatId: string;
  };
  executionId: string | null;
  nodeId: string;
  memoryEvent?: {
    provider: string;
    messageId: string;
    timeZone?: string;
    backgroundExecutionId?: string;
  };
  routeId: string;
  messages: readonly AiChatMessage[];
  /** Internal insertion boundary for configuration catalogues; never sent to providers. */
  configurationMessageCount?: number;
  /** Task-start server time; emitted only in the trailing runtime data block. */
  executionTime?: string;
  maxOutputTokens: number;
  temperature: number | null;
  maxOutputCharacters: number;
  outputFormat: "text" | "json";
  protectedPrompt: string | null;
  webSearch?: WebSearchPolicy | undefined;
  webSearchSources?: WebSearchSourceDisplay | undefined;
  tools?: readonly AiToolDefinition[];
  toolChoice?: "auto" | "required";
  preferredProviderId?: string;
  agentTurn?: number;
  promptTraceKey?: string;
  sessionAffinityKey?: string;
  purpose?:
    "workflow-reply" | "image-summary" | "meme-summary" | "memory-reflection";
  backgroundOperationId?: string;
  allowImageDegrade?: boolean;
}

export interface AiToolExecutionRecordInput {
  executionId: string;
  nodeId: string;
  providerId: string;
  toolCallId: string;
  toolName: string;
  status: "succeeded" | "failed";
  durationMs: number;
  resultCount: number | null;
  queryHash: string;
  errorCode: string | null;
  requestDetails: Readonly<Record<string, unknown>> | null;
  responseDetails: Readonly<Record<string, unknown>> | null;
}

export interface AiToolExecutionView extends AiToolExecutionRecordInput {
  id: string;
  createdAt: string;
}

export interface AiImageInputRecordInput {
  id?: string;
  diagnostics?: ImageInputDiagnostic | null;
  executionId: string;
  nodeId: string;
  source: "attachment" | "link-preview";
  sourceHash: string;
  hostName: string | null;
  status: "succeeded" | "skipped" | "failed";
  declaredMimeType: string | null;
  actualMimeType: string | null;
  bytes: number | null;
  durationMs: number;
  detail: "low" | "high" | "auto";
  errorCode: string | null;
}

export interface AiImageInputView extends AiImageInputRecordInput {
  id: string;
  createdAt: string;
}

export function normalizeAiBaseUrl(value: string): string {
  return value.replace(/\/+$/u, "");
}
import type { ImageReplyInput } from "../generated-images/index.js";
import type { GeneratedImageRef } from "../generated-images/index.js";
