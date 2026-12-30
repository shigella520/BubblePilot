import type {
  InviteSettingsUpdate,
  InviteSettingsView,
  InviteStatus,
  InviteWelcomeDeliveryStatus,
} from "./invite-types.js";

export interface StoredInviteRow {
  readonly id: string;
  readonly label: string | null;
  readonly status: InviteStatus;
  readonly activationCodeHint: string;
  readonly encryptedPageToken: string;
  readonly encryptedActivationCode: string;
  readonly workflowId: string;
  readonly workflowName: string | null;
  readonly workflowBotNickname: string | null;
  readonly triggerId: string | null;
  readonly triggerName: string | null;
  readonly enableLongTermMemory: boolean;
  readonly inviteeName: string | null;
  readonly inviteeClaimedAt: Date | null;
  readonly expiresAt: Date;
  readonly activatedAt: Date | null;
  readonly activatedChatId: string | null;
  readonly activatedChatName: string | null;
  readonly activatedProviderChatId: string | null;
  readonly activatedSenderId: string | null;
  readonly activatedMessageId: string | null;
  readonly triggerChatAdded: boolean;
  readonly welcomeTempGuid: string;
  readonly welcomeDeliveryStatus: InviteWelcomeDeliveryStatus;
  readonly welcomeProviderMessageId: string | null;
  readonly welcomeErrorCode: string | null;
  readonly welcomeSentAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface CreateInviteRecordInput {
  readonly label: string | null;
  readonly pageTokenHash: string;
  readonly activationCodeHash: string;
  readonly activationCodeHint: string;
  readonly encryptedPageToken: string;
  readonly encryptedActivationCode: string;
  readonly workflowId: string;
  readonly triggerId: string | null;
  readonly enableLongTermMemory: boolean;
  readonly expiresAt: Date;
}

export interface ActivateInviteByCodeInput {
  readonly activationCodeHash: string;
  readonly provider: string;
  readonly providerChatId: string;
  readonly senderId: string | null;
  readonly messageId: string;
  readonly correlationId: string;
}

export interface ActivatedInviteRecord {
  readonly inviteId: string;
  readonly chatId: string;
  readonly providerChatId: string;
  readonly workflowId: string;
  readonly inviteeName: string | null;
  readonly welcomeTempGuid: string;
  readonly botDisplayName: string;
  readonly welcomeMessageTemplate: string;
}

export interface WelcomeDeliveryClaim {
  readonly inviteId: string;
  readonly providerChatId: string;
  readonly inviteeName: string | null;
  readonly welcomeTempGuid: string;
  readonly botDisplayName: string;
  readonly welcomeMessageTemplate: string;
}

export interface InviteRepository {
  isReady(): Promise<boolean>;
  close(): Promise<void>;
  getSettings(): Promise<InviteSettingsView>;
  saveSettings(input: InviteSettingsUpdate): Promise<InviteSettingsView>;
  createInvite(input: CreateInviteRecordInput): Promise<StoredInviteRow>;
  listInvites(options: {
    status?: InviteStatus;
    limit: number;
  }): Promise<readonly StoredInviteRow[]>;
  getInviteById(id: string): Promise<StoredInviteRow | null>;
  getInviteByPageTokenHash(
    pageTokenHash: string,
  ): Promise<StoredInviteRow | null>;
  claimInviteeName(
    pageTokenHash: string,
    inviteeName: string,
  ): Promise<StoredInviteRow | null>;
  hasPendingActivationCode(activationCodeHash: string): Promise<boolean>;
  activateByCode(
    input: ActivateInviteByCodeInput,
  ): Promise<ActivatedInviteRecord | null>;
  revokeInvite(id: string): Promise<StoredInviteRow | null>;
  deleteInvite(id: string): Promise<"deleted" | "not_found" | "not_deletable">;
  claimWelcomeDelivery(
    id: string,
    allowFailedRetry: boolean,
  ): Promise<WelcomeDeliveryClaim | null>;
  finishWelcomeDelivery(
    id: string,
    outcome:
      | { status: "confirmed"; providerMessageId: string | null }
      | { status: "failed" | "unknown"; errorCode: string },
  ): Promise<void>;
}
