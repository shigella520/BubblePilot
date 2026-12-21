import type { ReplyPreview, RevisionState } from "./message-revision.js";
import type { MessageAuthor } from "../identity/index.js";
import type {
  IgnoredInboundEvent,
  MessageAttachment,
  MessageEnvelope,
} from "../ingestion/index.js";
import type {
  LinkPreviewBundle,
  LinkPreviewDiagnostic,
} from "../ingestion/index.js";
import type { MessageImageSummary } from "../ai/index.js";
import type { ReplyWakeDecision, ReplyWakeStatus } from "../ingestion/index.js";

export type IngestionStatus = "archived" | "ignored" | "duplicate";

export type AutomationOutcome =
  | "unsupported-event"
  | "chat-not-monitored"
  | "evaluation-pending"
  /** Still pending after the re-dispatch window; not answered any more. */
  | "evaluation-expired"
  /** Reconciled more than 10 minutes after it was sent; archived only. */
  | "reconciled-late"
  | "not-evaluated"
  | "no-active-triggers"
  | "no-trigger-match"
  | "matched";

export interface IngestionResult {
  status: IngestionStatus;
  eventId: string;
  correlationId: string;
  messageId: string | null;
  automationOutcome: AutomationOutcome;
}

export interface InboundEventSummary {
  archiveUpdate?: { status: string; reason: string | null; attempts: number };
  replyWake?: {
    status: ReplyWakeStatus;
    decision: ReplyWakeDecision | null;
  } | null;
  id: string;
  provider: string;
  eventId: string;
  correlationId: string;
  eventType: string;
  ingestionStatus: "accepted" | "ignored" | "completed" | "failed";
  automationOutcome: AutomationOutcome;
  /** Pushed by the webhook or added by message reconciliation. */
  source: "webhook" | "reconcile";
  /** Workflow executions created from this inbound event, newest first. */
  executions?: readonly { id: string; workflowName: string; status: string }[];
  receivedAt: string;
}

export interface ChatSummary {
  id: string;
  providerChatId: string;
  type: "direct" | "group" | "unknown";
  displayName: string | null;
  enabled: boolean;
  memoryAuthorized: boolean;
  messageCount: number;
  version: number;
  updatedAt: string;
}

export interface ArchivedMessage {
  /** Sensitive admin view only; never include in ContextMessage. */
  retractedBody?: string | null;
  revisionState?: RevisionState;
  editedAt?: string | null;
  replyTo?: ReplyPreview;
  id: string;
  providerMessageId: string;
  senderId: string | null;
  sentAt: string;
  body: string | null;
  contentType: "text" | "attachment" | "mixed" | "unknown";
  isFromMe: boolean;
  /** True when the message was recovered by message reconciliation rather than webhook push. */
  reconciled?: boolean;
  author?: MessageAuthor;
  attachments: readonly MessageAttachment[];
  linkPreview: LinkPreviewBundle;
  linkPreviewDiagnostics: readonly LinkPreviewDiagnostic[];
  linkPreviewFetchedAt: string | null;
  contentRedactedAt: string | null;
  createdAt: string;
}

export interface MessageRetentionBatchInput {
  before: Date;
  now: Date;
  limit: number;
  retentionDays: number;
  correlationId: string;
}

export interface MessageSearchResult extends ArchivedMessage {
  chatId: string;
  providerChatId: string;
  chatDisplayName: string | null;
}

export interface MessageSearchOptions extends PageOptions {
  chatId: string | null;
  keyword: string | null;
  senderId: string | null;
  sentFrom: Date | null;
  sentTo: Date | null;
}

export type ChatMonitoringMutation =
  | { status: "ok"; value: ChatSummary }
  | { status: "not-found" }
  | { status: "conflict" };

export type ChatDeletionMutation =
  | { status: "deleted" }
  | { status: "not-found" }
  | { status: "conflict" }
  | { status: "still-enabled" };

export interface PageOptions {
  limit: number;
  cursor: {
    timestamp: Date;
    id: string;
  } | null;
}

export interface ChatMonitoringPageOptions {
  limit: number;
  cursor: {
    enabled: boolean;
    timestamp: Date;
    id: string;
  } | null;
}

export interface ContextMessage {
  revisionState?: RevisionState;
  editedAt?: string | null;
  replyTo?: ReplyPreview;
  providerMessageId: string;
  senderId: string | null;
  sentAt: string;
  body: string;
  isFromMe: boolean;
  /** True when the message was recovered by message reconciliation rather than webhook push. */
  reconciled?: boolean;
  author?: MessageAuthor;
  attachments: readonly MessageAttachment[];
  linkPreview: LinkPreviewBundle;
  imageSummaries?: readonly MessageImageSummary[];
  /** Stored voice-derived text; read-only projection, never a new utterance. */
  voiceTranscripts?: readonly ContextVoiceTranscript[];
}

export interface ContextVoiceTranscript {
  attachmentIndex: number;
  status: "succeeded" | "no-speech" | "failed";
  text: string | null;
  textKind: "polished" | "raw" | null;
}

export interface ContextWindowOptions {
  limit: number;
  maxCharacters: number;
  includeFromMe: boolean;
  beforeProviderMessageId: string;
}

export interface ChatParticipantIdentity {
  senderId: string;
  realName: string | null;
  nickname: string | null;
  memoryAdmin?: boolean;
}

export interface ChatParticipantView extends ChatParticipantIdentity {
  memoryAdmin: boolean;
  messageCount: number;
  lastSeenAt: string;
}

export interface ChatParticipantIdentitySet {
  chatId: string;
  version: number;
  participants: readonly ChatParticipantView[];
}

export type ChatParticipantIdentityMutation =
  | { status: "ok"; value: ChatParticipantIdentitySet }
  | { status: "not-found" }
  | { status: "conflict" }
  | { status: "invalid-sender"; senderIds: readonly string[] };

export interface ArchiveRepository {
  ingestMessage(
    envelope: MessageEnvelope,
    archiveEnabled: boolean,
  ): Promise<IngestionResult>;
  recordIgnoredEvent(event: IgnoredInboundEvent): Promise<IngestionResult>;
  saveMessageLinkPreview(input: {
    providerMessageId: string;
    linkPreview: LinkPreviewBundle;
    diagnostics: readonly LinkPreviewDiagnostic[];
    fetchedAt: Date;
  }): Promise<LinkPreviewBundle | null>;
  recordAutomationOutcome(
    provider: string,
    eventId: string,
    outcome: AutomationOutcome,
    replyWake?: { status: ReplyWakeStatus; decision: ReplyWakeDecision | null },
  ): Promise<AutomationOutcome>;
  listInboundEvents(
    options: PageOptions & { source?: InboundEventSummary["source"] },
  ): Promise<readonly InboundEventSummary[]>;
  /** Reconciled events received since `since`, by whether they ran. */
  countReconciledEvents(
    since: Date,
  ): Promise<{ reconciled: number; late: number }>;
  listChats(options: PageOptions): Promise<readonly ChatSummary[]>;
  listChatMonitoring(
    options: ChatMonitoringPageOptions,
  ): Promise<readonly ChatSummary[]>;
  getChatMonitoringState(providerChatId: string): Promise<boolean | null>;
  setChatMonitoring(input: {
    chatId: string;
    enabled: boolean;
    expectedVersion: number;
  }): Promise<ChatMonitoringMutation>;
  deleteChat(input: {
    chatId: string;
    expectedVersion: number;
  }): Promise<ChatDeletionMutation>;
  getChatParticipants(
    chatId: string,
  ): Promise<ChatParticipantIdentitySet | null>;
  saveChatParticipantIdentities(input: {
    chatId: string;
    expectedVersion: number;
    identities: readonly ChatParticipantIdentity[];
  }): Promise<ChatParticipantIdentityMutation>;
  listParticipantIdentities(
    providerChatId: string,
  ): Promise<readonly ChatParticipantIdentity[]>;
  listMessages(
    chatId: string,
    options: PageOptions,
  ): Promise<readonly ArchivedMessage[]>;
  findMessage(messageId: string): Promise<ArchivedMessage | null>;
  searchMessages(
    options: MessageSearchOptions,
  ): Promise<readonly MessageSearchResult[]>;
  loadRecentMessages(
    providerChatId: string,
    options: ContextWindowOptions,
  ): Promise<readonly ContextMessage[]>;
  redactExpiredMessageContent(
    input: MessageRetentionBatchInput,
  ): Promise<number>;
  isReady(): Promise<boolean>;
  close(): Promise<void>;
}
