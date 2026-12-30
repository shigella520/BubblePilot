import { ApplicationError } from "../shared/errors.js";
import type { SettingsCipher } from "../shared/settings-cipher.js";
import type { InviteRepository, StoredInviteRow } from "./invite-repository.js";
import {
  activationCodeHint,
  buildInviteUrl,
  buildPrefillMessage,
  buildSmsLaunchUrl,
  buildVCardFilenames,
  extractActivationCodeFromMessage,
  generateActivationCode,
  generatePageToken,
  hashInviteSecret,
  renderWelcomeMessage,
  resolveInviteRoleName,
  resolveInviteVCardName,
  type CreateInviteInput,
  type InviteActivationResult,
  type InviteRecordView,
  type InviteSettingsUpdate,
  type InviteSettingsView,
  type InviteStatus,
  type PublicInviteClaimResult,
} from "./invite-types.js";
import { renderInviteVCard } from "./invite-vcard.js";

/**
 * Minimal reply gateway contract injected from layer3 (BlueBubbles adapter) so
 * layer2 `modules/invites` never depends directly on `modules/integrations`.
 */
export interface InviteWelcomeSender {
  sendReply(command: {
    providerChatId: string;
    text: string;
    replyToProviderMessageId: string | null;
    idempotencyKey: string;
    providerTempGuid: string;
    correlationId: string;
  }): Promise<
    | { status: "confirmed"; providerMessageId: string | null }
    | { status: "failed"; code: string; summary: string; retryable: boolean }
    | { status: "unknown"; code: string; summary: string }
  >;
}

const HOUR_MS = 60 * 60 * 1_000;

export class InviteService {
  constructor(
    readonly repository: InviteRepository,
    private readonly cipher: SettingsCipher,
    private readonly welcomeSender?: InviteWelcomeSender,
  ) {}

  async getSettings(): Promise<InviteSettingsView> {
    return this.repository.getSettings();
  }

  async saveSettings(input: InviteSettingsUpdate): Promise<InviteSettingsView> {
    if (input.enabled) {
      if (!input.publicBaseUrl) {
        throw new ApplicationError(
          "INVITE_PUBLIC_URL_REQUIRED",
          "Configure a public base URL before enabling invites.",
          400,
        );
      }
      if (!input.botImessageAddress) {
        throw new ApplicationError(
          "INVITE_ADDRESS_REQUIRED",
          "Configure the Bot iMessage contact address before enabling invites.",
          400,
        );
      }
    }
    return this.repository.saveSettings(input);
  }

  private toView(
    row: StoredInviteRow,
    publicBaseUrl: string | null,
  ): InviteRecordView {
    let inviteUrl: string | null = null;
    if (row.status === "pending" && publicBaseUrl) {
      try {
        const token = this.cipher.decrypt(row.encryptedPageToken);
        inviteUrl = buildInviteUrl(publicBaseUrl, token);
      } catch {
        inviteUrl = null;
      }
    }
    return {
      id: row.id,
      label: row.label,
      status: row.status,
      inviteUrl,
      activationCodeHint: row.activationCodeHint,
      workflowId: row.workflowId,
      workflowName: row.workflowName,
      workflowBotNickname: row.workflowBotNickname,
      triggerId: row.triggerId,
      triggerName: row.triggerName,
      enableLongTermMemory: row.enableLongTermMemory,
      inviteeName: row.inviteeName,
      inviteeClaimedAt: row.inviteeClaimedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt.toISOString(),
      activatedAt: row.activatedAt?.toISOString() ?? null,
      activatedChatId: row.activatedChatId,
      activatedChatName: row.activatedChatName,
      welcomeDeliveryStatus: row.welcomeDeliveryStatus,
      welcomeErrorCode: row.welcomeErrorCode,
      welcomeSentAt: row.welcomeSentAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async createInvite(input: CreateInviteInput): Promise<InviteRecordView> {
    const settings = await this.repository.getSettings();
    if (!settings.enabled) {
      throw new ApplicationError(
        "INVITE_DISABLED",
        "Enable invite onboarding in settings before creating invites.",
        409,
      );
    }
    if (!settings.publicBaseUrl || !settings.botImessageAddress) {
      throw new ApplicationError(
        "INVITE_SETTINGS_INCOMPLETE",
        "Public base URL and Bot iMessage address must be configured before creating invites.",
        400,
      );
    }

    const pageToken = generatePageToken();
    const activationCode = generateActivationCode();
    const expiresInHours = input.expiresInHours ?? settings.defaultExpiryHours;
    const expiresAt = new Date(Date.now() + expiresInHours * HOUR_MS);

    const stored = await this.repository.createInvite({
      label: input.label ?? null,
      pageTokenHash: hashInviteSecret(pageToken),
      activationCodeHash: hashInviteSecret(activationCode),
      activationCodeHint: activationCodeHint(activationCode),
      encryptedPageToken: this.cipher.encrypt(pageToken),
      encryptedActivationCode: this.cipher.encrypt(activationCode),
      workflowId: input.workflowId,
      triggerId: input.triggerId ?? null,
      enableLongTermMemory: input.enableLongTermMemory ?? true,
      expiresAt,
    });
    return this.toView(stored, settings.publicBaseUrl);
  }

  async listInvites(options: {
    status?: InviteStatus;
    limit: number;
  }): Promise<readonly InviteRecordView[]> {
    const [settings, rows] = await Promise.all([
      this.repository.getSettings(),
      this.repository.listInvites(options),
    ]);
    return rows.map((row) => this.toView(row, settings.publicBaseUrl));
  }

  async revokeInvite(id: string): Promise<InviteRecordView> {
    const [settings, updated] = await Promise.all([
      this.repository.getSettings(),
      this.repository.revokeInvite(id),
    ]);
    if (!updated) {
      throw new ApplicationError("INVITE_NOT_FOUND", "Invite not found.", 404);
    }
    return this.toView(updated, settings.publicBaseUrl);
  }

  async deleteInvite(id: string): Promise<{ deleted: true; id: string }> {
    const outcome = await this.repository.deleteInvite(id);
    if (outcome === "not_found") {
      throw new ApplicationError("INVITE_NOT_FOUND", "Invite not found.", 404);
    }
    if (outcome === "not_deletable") {
      throw new ApplicationError(
        "INVITE_NOT_DELETABLE",
        "Only revoked or expired invites can be deleted.",
        409,
      );
    }
    return { deleted: true, id };
  }

  async retryWelcomeDelivery(
    id: string,
    correlationId: string,
  ): Promise<InviteRecordView> {
    const existing = await this.repository.getInviteById(id);
    if (!existing) {
      throw new ApplicationError("INVITE_NOT_FOUND", "Invite not found.", 404);
    }
    if (existing.status !== "activated") {
      throw new ApplicationError(
        "INVITE_NOT_ACTIVATED",
        "Welcome delivery can only be retried for an activated invite.",
        409,
      );
    }
    if (existing.welcomeDeliveryStatus === "unknown") {
      throw new ApplicationError(
        "INVITE_WELCOME_DELIVERY_UNKNOWN",
        "Previous welcome delivery status is unknown; verify in iMessage instead of resending.",
        409,
      );
    }
    if (existing.welcomeDeliveryStatus === "confirmed") {
      throw new ApplicationError(
        "INVITE_WELCOME_ALREADY_SENT",
        "Welcome message was already confirmed.",
        409,
      );
    }
    await this.deliverWelcomeMessage(id, correlationId, true);
    const [settings, refreshed] = await Promise.all([
      this.repository.getSettings(),
      this.repository.getInviteById(id),
    ]);
    if (!refreshed) {
      throw new ApplicationError("INVITE_NOT_FOUND", "Invite not found.", 404);
    }
    return this.toView(refreshed, settings.publicBaseUrl);
  }

  async resolvePublicPage(
    pageToken: string,
    requestBaseUrl: string | null,
  ): Promise<
    | {
        readonly active: true;
        readonly statusCode: 200;
        readonly pageToken: string;
        readonly botDisplayName: string;
        readonly vcardFilename: string;
        readonly botTagline: string;
        readonly botAvatarDataUrl: string | null;
        readonly privacyNotice: string;
        readonly brandFooterText: string;
        readonly brandFooterUrl: string | null;
        readonly ogImageUrl: string;
        readonly initialInviteeName: string | null;
        readonly expiresAtIso: string;
      }
    | {
        readonly active: false;
        readonly statusCode: 404 | 410;
        readonly botDisplayName: string;
        readonly botAvatarDataUrl: string | null;
        readonly brandFooterText: string;
        readonly brandFooterUrl: string | null;
      }
  > {
    const settings = await this.repository.getSettings();
    const row = settings.enabled
      ? await this.repository.getInviteByPageTokenHash(
          hashInviteSecret(pageToken),
        )
      : null;

    if (
      !settings.enabled ||
      !row ||
      row.status !== "pending" ||
      !settings.botImessageAddress
    ) {
      return {
        active: false,
        statusCode: row ? 410 : 404,
        botDisplayName: resolveInviteRoleName(
          row?.workflowBotNickname,
          settings.botDisplayName,
        ),
        botAvatarDataUrl: settings.botAvatarDataUrl,
        brandFooterText: settings.brandFooterText,
        brandFooterUrl: settings.brandFooterUrl,
      };
    }

    const effectiveBase = settings.publicBaseUrl ?? requestBaseUrl ?? "";
    const ogImageUrl = effectiveBase
      ? `${effectiveBase.replace(/\/+$/u, "")}/invite/og-cover.png`
      : "/invite/og-cover.png";
    const resolvedRoleName = resolveInviteRoleName(
      row.workflowBotNickname,
      settings.botDisplayName,
    );
    const resolvedVCardName = resolveInviteVCardName(
      settings.vcardName,
      row.workflowBotNickname,
      settings.botDisplayName,
    );

    return {
      active: true,
      statusCode: 200,
      pageToken,
      botDisplayName: resolvedRoleName,
      vcardFilename: buildVCardFilenames(resolvedVCardName).filename,
      botTagline: settings.botTagline,
      botAvatarDataUrl: settings.botAvatarDataUrl,
      privacyNotice: settings.privacyNotice,
      brandFooterText: settings.brandFooterText,
      brandFooterUrl: settings.brandFooterUrl,
      ogImageUrl,
      initialInviteeName: row.inviteeName,
      expiresAtIso: row.expiresAt.toISOString(),
    };
  }

  async renderPublicVCard(
    pageToken: string,
  ): Promise<{ filename: string; asciiFilename: string; vcard: string }> {
    const settings = await this.repository.getSettings();
    if (!settings.enabled || !settings.botImessageAddress) {
      throw new ApplicationError(
        "INVITE_UNAVAILABLE",
        "Invite contact card is unavailable.",
        404,
      );
    }
    const row = await this.repository.getInviteByPageTokenHash(
      hashInviteSecret(pageToken),
    );
    if (!row || (row.status !== "pending" && row.status !== "activated")) {
      throw new ApplicationError(
        "INVITE_UNAVAILABLE",
        "Invite contact card is unavailable.",
        404,
      );
    }
    const vcardName = resolveInviteVCardName(
      settings.vcardName,
      row.workflowBotNickname,
      settings.botDisplayName,
    );
    const vcard = renderInviteVCard({
      displayName: vcardName,
      imessageAddress: settings.botImessageAddress,
      note: settings.botTagline,
      avatarDataUrl: settings.botAvatarDataUrl,
    });
    const { filename, asciiFilename } = buildVCardFilenames(vcardName);
    return {
      filename,
      asciiFilename,
      vcard,
    };
  }

  async claimPublicInvite(
    pageToken: string,
    inviteeName: string,
  ): Promise<PublicInviteClaimResult> {
    const settings = await this.repository.getSettings();
    if (!settings.enabled || !settings.botImessageAddress) {
      throw new ApplicationError(
        "INVITE_UNAVAILABLE",
        "该邀请链接当前不可用。",
        410,
      );
    }
    const updated = await this.repository.claimInviteeName(
      hashInviteSecret(pageToken),
      inviteeName,
    );
    if (!updated) {
      throw new ApplicationError(
        "INVITE_UNAVAILABLE",
        "该邀请链接已失效或已被使用，请联系邀请人重新获取。",
        410,
      );
    }
    const activationCode = this.cipher.decrypt(updated.encryptedActivationCode);
    const resolvedRoleName = resolveInviteRoleName(
      updated.workflowBotNickname,
      settings.botDisplayName,
    );
    const prefillText = buildPrefillMessage(
      inviteeName,
      resolvedRoleName,
      activationCode,
    );
    const smsUrl = buildSmsLaunchUrl(settings.botImessageAddress, prefillText);
    return {
      inviteeName,
      botImessageAddress: settings.botImessageAddress,
      activationCode: `#${activationCode}`,
      prefillText,
      smsUrl,
    };
  }

  /**
   * Fast pre-check invoked by IngestionService only for incoming direct messages.
   */
  async hasPendingActivationMessage(
    body: string | null | undefined,
  ): Promise<boolean> {
    const code = extractActivationCodeFromMessage(body);
    if (!code) return false;
    return this.repository.hasPendingActivationCode(hashInviteSecret(code));
  }

  /**
   * Atomically activates a pending single-use invite from an archived direct message
   * and triggers idempotent fixed welcome delivery.
   */
  async activateFromDirectMessage(input: {
    provider: string;
    providerChatId: string;
    senderId: string | null;
    messageId: string;
    body: string | null | undefined;
    correlationId: string;
  }): Promise<InviteActivationResult> {
    const code = extractActivationCodeFromMessage(input.body);
    if (!code) return { activated: false };

    const activated = await this.repository.activateByCode({
      activationCodeHash: hashInviteSecret(code),
      provider: input.provider,
      providerChatId: input.providerChatId,
      senderId: input.senderId,
      messageId: input.messageId,
      correlationId: input.correlationId,
    });
    if (!activated) return { activated: false };

    const welcomeStatus = await this.deliverWelcomeMessage(
      activated.inviteId,
      input.correlationId,
      false,
    );
    return {
      activated: true,
      inviteId: activated.inviteId,
      chatId: activated.chatId,
      workflowId: activated.workflowId,
      ...(welcomeStatus ? { welcomeDeliveryStatus: welcomeStatus } : {}),
    };
  }

  private async deliverWelcomeMessage(
    inviteId: string,
    correlationId: string,
    allowFailedRetry: boolean,
  ): Promise<"confirmed" | "failed" | "unknown" | null> {
    if (!this.welcomeSender) return null;
    const claim = await this.repository.claimWelcomeDelivery(
      inviteId,
      allowFailedRetry,
    );
    if (!claim) return null;
    const text = renderWelcomeMessage(claim.welcomeMessageTemplate, {
      name: claim.inviteeName,
      botName: claim.botDisplayName,
    });
    try {
      const result = await this.welcomeSender.sendReply({
        providerChatId: claim.providerChatId,
        text,
        replyToProviderMessageId: null,
        idempotencyKey: `invite-welcome:${claim.inviteId}`,
        providerTempGuid: claim.welcomeTempGuid,
        correlationId,
      });
      if (result.status === "confirmed") {
        await this.repository.finishWelcomeDelivery(claim.inviteId, {
          status: "confirmed",
          providerMessageId: result.providerMessageId,
        });
        return "confirmed";
      }
      await this.repository.finishWelcomeDelivery(claim.inviteId, {
        status: result.status,
        errorCode: result.code,
      });
      return result.status;
    } catch {
      await this.repository
        .finishWelcomeDelivery(claim.inviteId, {
          status: "unknown",
          errorCode: "INVITE_WELCOME_SEND_EXCEPTION",
        })
        .catch(() => undefined);
      return "unknown";
    }
  }
}
