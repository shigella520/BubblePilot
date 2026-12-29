import type { RevisionIngestion } from "../archive/index.js";
import type { ArchiveRepository, IngestionResult } from "../archive/index.js";
import type { BlueBubblesWebhookAdapter } from "../integrations/index.js";
import type { LinkPreviewEnricher } from "../integrations/index.js";
import type { ImageSummaryScheduler } from "../ai/index.js";
import type {
  ConversationContextService,
  ConversationContextTrigger,
} from "../workflow/index.js";
import type { ContextSettingsService } from "../workflow/index.js";
import { emptyLinkPreview } from "./link-preview.js";
import type { MessageEnvelope } from "./message-envelope.js";

export interface InviteActivationHook {
  hasPendingActivationMessage(
    body: string | null | undefined,
  ): Promise<boolean>;
  activateFromDirectMessage(input: {
    provider: string;
    providerChatId: string;
    senderId: string | null;
    messageId: string;
    body: string | null | undefined;
    correlationId: string;
  }): Promise<{ activated: boolean; inviteId?: string }>;
}

export interface IngestionOutcome {
  result: IngestionResult;
  automationEnvelope: MessageEnvelope | null;
  contextTrigger?: ConversationContextTrigger;
  inviteActivated?: boolean;
}

function scheduleImageSummary(operation: (() => Promise<void>) | undefined) {
  if (operation === undefined) return;
  void Promise.resolve()
    .then(operation)
    .catch(() => {
      // Summary persistence is best-effort and must not delay message automation.
    });
}

export class IngestionService {
  constructor(
    private readonly adapter: BlueBubblesWebhookAdapter,
    private readonly repository: ArchiveRepository,
    private readonly monitoredChatIds: ReadonlySet<string>,
    private readonly linkPreviewEnricher?: LinkPreviewEnricher,
    private readonly imageSummary?: ImageSummaryScheduler,
    private readonly conversationContext?: ConversationContextService,
    private readonly contextSettings?: ContextSettingsService,
    private readonly revisions?: RevisionIngestion,
    private readonly inviteActivation?: InviteActivationHook,
  ) {}

  async ingest(
    payload: unknown,
    correlationId: string,
    options: { deferPreparation?: boolean } = {},
  ): Promise<IngestionOutcome> {
    const normalized = this.adapter.normalize(payload, correlationId);
    if (normalized.kind === "revision") {
      if (!this.revisions)
        throw new Error("Message revision service unavailable");
      return {
        result: await this.revisions.enqueue(normalized.notification),
        automationEnvelope: null,
      };
    }
    if (normalized.kind === "ignored") {
      return {
        result: await this.repository.recordIgnoredEvent(normalized.event),
        automationEnvelope: null,
      };
    }

    const providerChatId = normalized.envelope.chat.providerChatId;
    const persistedMonitoringState =
      await this.repository.getChatMonitoringState(providerChatId);
    const baseArchiveEnabled =
      persistedMonitoringState ?? this.monitoredChatIds.has(providerChatId);
    const directInboundInviteCandidate =
      this.inviteActivation !== undefined &&
      normalized.envelope.chat.type === "direct" &&
      !normalized.envelope.message.isFromMe &&
      (await this.inviteActivation.hasPendingActivationMessage(
        normalized.envelope.message.text,
      ));
    const archiveEnabled = baseArchiveEnabled || directInboundInviteCandidate;
    const result = await this.repository.ingestMessage(
      normalized.envelope,
      archiveEnabled,
    );
    let inviteActivated = false;
    if (
      directInboundInviteCandidate &&
      this.inviteActivation !== undefined &&
      result.messageId !== null
    ) {
      const activation = await this.inviteActivation.activateFromDirectMessage({
        provider: normalized.envelope.provider,
        providerChatId,
        senderId: normalized.envelope.message.senderId,
        messageId: result.messageId,
        body: normalized.envelope.message.text,
        correlationId,
      });
      inviteActivated = activation.activated;
    }
    const imageSummary = this.imageSummary;
    if (result.messageId !== null && imageSummary !== undefined) {
      const messageId = result.messageId;
      scheduleImageSummary(() =>
        imageSummary.enqueueAttachments(messageId, normalized.envelope),
      );
    }
    let contextTrigger: ConversationContextTrigger | undefined;
    if (
      result.messageId !== null &&
      this.conversationContext &&
      this.contextSettings
    ) {
      try {
        const settings = await this.contextSettings.view();
        contextTrigger = await this.conversationContext.snapshotForMessage({
          provider: normalized.envelope.provider,
          providerChatId: normalized.envelope.chat.providerChatId,
          providerMessageId: normalized.envelope.message.providerMessageId,
          settings,
          settingsVersion: settings.version,
        });
      } catch {
        // Archive ingestion remains available; load-context persists a bounded fallback.
      }
    }
    if (
      result.messageId &&
      normalized.envelope.message.replyReference &&
      this.revisions
    ) {
      try {
        const reply = await this.revisions.attachReply(
          normalized.envelope,
          contextTrigger?.contextSnapshot.afterMessageIndex ?? null,
        );
        if (reply) normalized.envelope.message.replyTo = reply;
      } catch {
        normalized.envelope.message.replyTo = { status: "unresolved" };
      }
    }
    const automate =
      !inviteActivated &&
      archiveEnabled &&
      (result.status === "archived" ||
        result.automationOutcome === "evaluation-pending");
    // Deferred callers (background automation) enrich link previews later,
    // so the webhook is answered as soon as the message is archived.
    const automationEnvelope =
      automate && !options.deferPreparation
        ? await this.prepareAutomation(normalized.envelope, result.messageId)
        : normalized.envelope;
    return {
      result,
      automationEnvelope: automate ? automationEnvelope : null,
      ...(contextTrigger === undefined ? {} : { contextTrigger }),
      ...(inviteActivated ? { inviteActivated: true } : {}),
    };
  }

  /**
   * Completes a pending link preview before automation sees the message.
   * Failures are recorded on the message and never block automation.
   */
  async prepareAutomation(
    envelope: MessageEnvelope,
    messageId: string | null,
  ): Promise<MessageEnvelope> {
    if (
      this.linkPreviewEnricher === undefined ||
      envelope.message.linkPreview.status !== "pending"
    )
      return envelope;
    const imageSummary = this.imageSummary;
    try {
      const enrichment = await this.linkPreviewEnricher.enrich(envelope);
      const saved = await this.repository.saveMessageLinkPreview({
        providerMessageId: envelope.message.providerMessageId,
        linkPreview: enrichment.linkPreview,
        diagnostics: enrichment.diagnostics,
        fetchedAt: new Date(),
      });
      if (messageId !== null && saved !== null && imageSummary !== undefined)
        scheduleImageSummary(() =>
          imageSummary.enqueueLinkPreviews({
            messageId,
            providerMessageId: envelope.message.providerMessageId,
            linkPreview: saved,
          }),
        );
      return {
        ...envelope,
        message: {
          ...envelope.message,
          linkPreview: saved ?? enrichment.linkPreview,
        },
      };
    } catch {
      const failed = emptyLinkPreview(
        "failed",
        "LINK_PREVIEW_ENRICHMENT_FAILED",
      );
      await this.repository.saveMessageLinkPreview({
        providerMessageId: envelope.message.providerMessageId,
        linkPreview: failed,
        diagnostics: [],
        fetchedAt: new Date(),
      });
      return {
        ...envelope,
        message: { ...envelope.message, linkPreview: failed },
      };
    }
  }
}
