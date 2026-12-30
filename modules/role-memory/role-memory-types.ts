import { z } from "zod";
import { ApplicationError } from "../shared/errors.js";

export type RoleMemoryScopeType = "bot" | "chat";
export type RoleMemorySlotType = "markdown_block" | "kv_entry";
export type RoleMemoryVersionStatus = "active" | "superseded";
export type RoleMemoryVersionSource =
  "reflection" | "manual" | "rollback" | "clear" | "member";
export type RoleMemoryTriggerKind =
  "idle" | "burst_stage" | "daily_schedule" | "manual";
export type RoleMemoryJobStatus =
  | "queued"
  | "running"
  | "no_change"
  | "updated"
  | "staged"
  | "rejected"
  | "failed";
export type RoleMemoryRejectionCode =
  | "invalid_schema"
  | "over_limit"
  | "lock_violated"
  | "shrink_guard"
  | "injection_guard"
  | "invalid_evidence"
  | "cross_chat_leak";

export interface CrossChatRedactionCatalog {
  chatNames: readonly string[];
  participantNames: readonly string[];
  botSelfNames: readonly string[];
}

export const BOT_MEMORY_SLOT_KEY = "bot_memory";
export const CHAT_MEMORY_SLOT_KEY = "chat_memory";

export const REFLECTION_SOFT_TARGET_RATIO = 0.85;

export function computeReflectionSoftTargetChars(maxChars: number): number {
  return Math.max(
    1,
    Math.min(maxChars - 1, Math.floor(maxChars * REFLECTION_SOFT_TARGET_RATIO)),
  );
}

export const DEFAULT_ROLE_MEMORY_SETTINGS = {
  enabled: false,
  reflectionRouteId: null as string | null,
  botMemoryEnabled: true,
  chatMemoryEnabled: true,
  idleThresholdMinutes: 60,
  minDeltaMessages: 10,
  maxBatchMessages: 200,
  chatMaxChars: 2000,
  botMaxChars: 800,
  dailyBotReflectionHour: 4,
  authorizedChatIds: [] as string[],
} as const;

export const roleMemorySettingsUpdateSchema = z
  .object({
    enabled: z.boolean(),
    reflectionRouteId: z.string().uuid().nullable(),
    botMemoryEnabled: z.boolean(),
    chatMemoryEnabled: z.boolean(),
    idleThresholdMinutes: z.number().int().min(15).max(720),
    minDeltaMessages: z.number().int().min(3).max(100),
    maxBatchMessages: z.number().int().min(50).max(500),
    chatMaxChars: z.number().int().min(500).max(4000),
    botMaxChars: z.number().int().min(300).max(1500),
    dailyBotReflectionHour: z.number().int().min(0).max(23),
    authorizedChatIds: z.array(z.string().uuid()).max(200),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export const roleMemoryDocumentEditSchema = z
  .object({
    contentMarkdown: z.string().max(5000),
    changeReason: z.string().trim().min(1).max(300),
    expectedVersionNumber: z.number().int().min(0),
  })
  .strict();

export const roleMemoryRollbackSchema = z
  .object({
    targetVersionId: z.string().uuid(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export const roleMemoryTriggerReflectionSchema = z
  .object({
    scopeType: z.enum(["bot", "chat"]),
    chatId: z.string().uuid().nullable().optional(),
  })
  .strict();

export interface RoleMemorySettingsRecord {
  workflowId: string;
  enabled: boolean;
  reflectionRouteId: string | null;
  botMemoryEnabled: boolean;
  chatMemoryEnabled: boolean;
  idleThresholdMinutes: number;
  minDeltaMessages: number;
  maxBatchMessages: number;
  chatMaxChars: number;
  botMaxChars: number;
  dailyBotReflectionHour: number;
  authorizedChatIds: string[];
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface RoleMemoryDocumentSummary {
  id: string;
  workflowId: string;
  scopeType: RoleMemoryScopeType;
  chatId: string | null;
  chatType?: "direct" | "group" | "unknown" | null;
  chatDisplayName: string | null;
  providerChatId: string | null;
  slotType: RoleMemorySlotType;
  slotKey: string;
  activeVersionId: string | null;
  activeVersionNumber: number;
  contentHash: string;
  charCount: number;
  maxChars: number;
  lastReflectedMessageIndex: number;
  hasStagingNotes: boolean;
  lastReflectedAt: string | null;
  updatedAt: string;
}

export interface RoleMemoryDocumentRecord extends RoleMemoryDocumentSummary {
  contentMarkdown: string;
  stagingNotes: string | null;
}

export interface RoleMemoryVersionRecord {
  id: string;
  documentId: string;
  versionNumber: number;
  status: RoleMemoryVersionStatus;
  source: RoleMemoryVersionSource;
  contentMarkdown: string;
  contentHash: string;
  charCount: number;
  changeReason: string;
  sourceFromMessageIndex: number | null;
  sourceToMessageIndex: number | null;
  evidenceMessageIndexes: number[];
  reflectionJobId: string | null;
  createdBy: string;
  createdAt: string;
}

export interface RoleMemoryReflectionJobRecord {
  id: string;
  workflowId: string;
  documentId: string;
  scopeType: RoleMemoryScopeType;
  chatId: string | null;
  chatDisplayName: string | null;
  triggerKind: RoleMemoryTriggerKind;
  status: RoleMemoryJobStatus;
  rejectionCode: string | null;
  fromMessageIndex: number;
  toMessageIndex: number;
  inputMessageCount: number;
  resultVersionId: string | null;
  changeReason: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  attemptCount: number;
  errorCode: string | null;
  errorSummary: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

/** Frozen read-only projection injected into AI chat prompt prefixes. */
export interface RoleMemoryPromptProjection {
  botMemory: {
    documentId: string;
    versionNumber: number;
    contentHash: string;
    charCount: number;
    contentMarkdown: string;
  } | null;
  chatMemory: {
    documentId: string;
    versionNumber: number;
    contentHash: string;
    charCount: number;
    contentMarkdown: string;
  } | null;
}

export interface RoleMemoryPromptReader {
  readPromptProjection(
    workflowId: string,
    providerChatId: string,
  ): Promise<RoleMemoryPromptProjection | null>;
}

export interface ReflectionParticipantIdentity {
  senderId: string;
  realName: string | null;
  nickname: string | null;
}

export interface ReflectionInputMessage {
  messageIndex: number;
  sentAt: string;
  senderId: string | null;
  senderRealName?: string | null;
  senderNickname?: string | null;
  isFromMe: boolean;
  botWorkflowId: string | null;
  botNickname: string | null;
  body: string | null;
  voiceTranscript: string | null;
  imageSummary: string | null;
}

export interface RecentChatMemoryChange {
  chatId: string;
  versionNumber: number;
  changeReason: string;
  charCount: number;
  createdAt: string;
}

export interface DueChatReflectionCandidate {
  workflowId: string;
  chatId: string;
  triggerKind: "idle" | "burst_stage";
}

export class RoleMemoryError extends ApplicationError {
  constructor(
    code: string,
    message: string,
    statusCode: number,
    options?: { cause?: unknown },
  ) {
    super(code, message, statusCode, options);
  }
}
