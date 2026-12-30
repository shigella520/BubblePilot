import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

import {
  InviteService,
  PostgresInviteRepository,
  type InviteWelcomeSender,
} from "../modules/invites/index.js";
import { SettingsCipher } from "../modules/shared/settings-cipher.js";

const url = process.env.TEST_DATABASE_URL;

describe.runIf(Boolean(url))("Postgres iMessage invites lifecycle", () => {
  const repo = new PostgresInviteRepository(url ?? "");
  const db = repo.pool;
  const cipher = new SettingsCipher(
    "fictional-invite-test-encryption-key-32-chars",
  );

  afterAll(async () => {
    await repo.close();
  });

  async function seedWorkflowAndTrigger(
    chatIds: string[] = [],
    botNickname: string | null = "虚构工作流角色",
  ) {
    const workflowId = randomUUID();
    const triggerId = randomUUID();
    await db.query(
      `INSERT INTO workflows(id,name,status,revision,definition)
       VALUES($1,'Fictional Invite Role','active',1,'{}')`,
      [workflowId],
    );
    if (botNickname !== null) {
      await db.query(
        `INSERT INTO workflow_bot_identities(workflow_id,nickname,first_nickname)
         VALUES($1,$2,$2)`,
        [workflowId, botNickname],
      );
    }
    await db.query(
      `INSERT INTO bot_triggers(id,name,workflow_id,conditions)
       VALUES($1,'Fictional Allowlist Trigger',$2,$3::jsonb)`,
      [
        triggerId,
        workflowId,
        JSON.stringify({
          chatIds,
          senderIds: [],
          contentTypes: [],
          text: null,
          timeWindow: null,
        }),
      ],
    );
    return { workflowId, triggerId };
  }

  async function seedDirectMessage(providerChatId: string, senderId: string) {
    const chatId = randomUUID();
    const eventId = randomUUID();
    const messageId = randomUUID();
    await db.query(
      `INSERT INTO chats(id,provider,provider_chat_id,type,enabled,next_message_index)
       VALUES($1::uuid,'bluebubbles',$2,'direct',FALSE,2)`,
      [chatId, providerChatId],
    );
    await db.query(
      `INSERT INTO inbound_events(id,provider,external_event_id,correlation_id,event_type,status,payload_hash)
       VALUES($1::uuid,'bluebubbles',$1::text,$1,'new-message','completed','fixture')`,
      [eventId],
    );
    await db.query(
      `INSERT INTO messages(id,provider,provider_message_id,chat_id,sent_at,sender_id,body,content_type,is_from_me,content_hash,source_event_id,message_index)
       VALUES($1::uuid,'bluebubbles',$1::text,$2,'2026-12-29T14:00:00Z',$3,'fictional invite handshake','text',FALSE,'fixture',$4,1)`,
      [messageId, chatId, senderId, eventId],
    );
    return { chatId, eventId, messageId };
  }

  it("supports end-to-end single-use claim, atomic direct activation, welcome delivery, and revoke rollback", async () => {
    const sentReplies: Array<{
      providerChatId: string;
      text: string;
      idempotencyKey: string;
    }> = [];
    const sender: InviteWelcomeSender = {
      sendReply: vi.fn<InviteWelcomeSender["sendReply"]>((cmd) => {
        sentReplies.push({
          providerChatId: cmd.providerChatId,
          text: cmd.text,
          idempotencyKey: cmd.idempotencyKey,
        });
        return Promise.resolve({
          status: "confirmed" as const,
          providerMessageId: `bb-welcome-${randomUUID()}`,
        });
      }),
    };
    const service = new InviteService(repo, cipher, sender);

    const currentSettings = await service.getSettings();
    const updatedSettings = await service.saveSettings({
      enabled: true,
      publicBaseUrl: "https://bp.example.test",
      botImessageAddress: "bot@example.test",
      botDisplayName: "虚构兜底名",
      vcardName: null,
      botTagline: "你的私人 iMessage 助理",
      botAvatarDataUrl: null,
      privacyNotice: "消息仅保存在自托管实例。",
      welcomeMessageTemplate: "你好 {{name}}，我是 {{botName}}，欢迎！",
      brandFooterText: "Powered by BubblePilot",
      brandFooterUrl: "https://example.test",
      defaultExpiryHours: 72,
      expectedVersion: currentSettings.version,
    });
    expect(updatedSettings.enabled).toBe(true);

    // Optimistic lock conflict on stale version
    await expect(
      service.saveSettings({
        ...updatedSettings,
        expectedVersion: currentSettings.version,
      }),
    ).rejects.toMatchObject({ code: "INVITE_SETTINGS_CONFLICT" });

    const { workflowId, triggerId } = await seedWorkflowAndTrigger([
      "iMessage;-;existing@example.test",
    ]);
    const invite = await service.createInvite({
      label: "虚构朋友体验",
      workflowId,
      triggerId,
      enableLongTermMemory: true,
      expiresInHours: 48,
    });
    expect(invite.status).toBe("pending");
    expect(invite.inviteUrl).toMatch(
      /^https:\/\/bp\.example\.test\/invite\/[A-Za-z0-9_-]+$/u,
    );

    const pageToken = invite.inviteUrl!.split("/invite/")[1]!;
    const pageModel = await service.resolvePublicPage(pageToken, null);
    expect(pageModel.active).toBe(true);
    if (pageModel.active) {
      expect(pageModel.botDisplayName).toBe("虚构工作流角色");
      expect(pageModel.vcardFilename).toBe("虚构工作流角色.vcf");
    }

    const defaultCard = await service.renderPublicVCard(pageToken);
    expect(defaultCard.filename).toBe("虚构工作流角色.vcf");
    expect(defaultCard.vcard).toContain("FN:虚构工作流角色\r\n");

    const customVCardSettings = await service.saveSettings({
      ...updatedSettings,
      vcardName: "定制名片名",
      expectedVersion: updatedSettings.version,
    });
    const customCard = await service.renderPublicVCard(pageToken);
    expect(customCard.filename).toBe("定制名片名.vcf");
    expect(customCard.vcard).toContain("FN:定制名片名\r\n");
    await service.saveSettings({
      ...customVCardSettings,
      vcardName: null,
      expectedVersion: customVCardSettings.version,
    });

    // Claim invitee name on public page (does not enable chat yet)
    const claimed = await service.claimPublicInvite(pageToken, "虚构老张");
    expect(claimed.inviteeName).toBe("虚构老张");
    expect(claimed.prefillText).toContain("你好 虚构工作流角色，我是虚构老张");
    expect(claimed.activationCode).toMatch(/^#BP-[0-9A-HJKMNP-TV-Z]{8}$/u);
    expect(claimed.smsUrl).toContain("sms:");

    // Pre-check recognizes pending code
    expect(
      await service.hasPendingActivationMessage(
        `你好 ${claimed.activationCode}`,
      ),
    ).toBe(true);

    // Simulate direct inbound message carrying the activation code
    const providerChatId = `iMessage;-;invitee-${randomUUID()}@example.test`;
    const senderId = `invitee-${randomUUID()}@example.test`;
    const msg = await seedDirectMessage(providerChatId, senderId);
    const correlationId = randomUUID();

    // Ensure an active memory generation exists (concurrency-safe) so activation
    // also enqueues a backfill RAG job for the archived handshake message.
    await db.query(
      `INSERT INTO memory_generations(id, config, identity, status)
       VALUES ($1, '{"provider":"openai","model":"fictional-embed","dimensions":2,"precision":"float32"}'::jsonb, $2, 'active')
       ON CONFLICT DO NOTHING`,
      [randomUUID(), `fixture-invite-${randomUUID()}`],
    );

    const activation = await service.activateFromDirectMessage({
      provider: "bluebubbles",
      providerChatId,
      senderId,
      messageId: msg.messageId,
      body: claimed.prefillText,
      correlationId,
    });
    expect(activation).toMatchObject({
      activated: true,
      inviteId: invite.id,
      chatId: msg.chatId,
      workflowId,
      welcomeDeliveryStatus: "confirmed",
    });

    // Verify side effects: chat enabled + display name + participant identity + memory enabled + trigger allowlist updated
    const chatRow = (
      await db.query<{ enabled: boolean; display_name: string | null }>(
        "SELECT enabled, display_name FROM chats WHERE id = $1",
        [msg.chatId],
      )
    ).rows[0]!;
    expect(chatRow).toEqual({ enabled: true, display_name: "虚构老张" });

    const participantRow = (
      await db.query<{ nickname: string | null }>(
        "SELECT nickname FROM chat_participant_identities WHERE chat_id = $1 AND sender_id = $2",
        [msg.chatId, senderId],
      )
    ).rows[0]!;
    expect(participantRow.nickname).toBe("虚构老张");

    const memoryRow = (
      await db.query<{ enabled: boolean }>(
        "SELECT enabled FROM memory_chats WHERE chat_id = $1",
        [msg.chatId],
      )
    ).rows[0]!;
    expect(memoryRow.enabled).toBe(true);

    const memoryJobs = (
      await db.query<{
        reason: string;
        from_index: string;
        through_index: string;
        status: string;
      }>(
        `SELECT reason, from_index::text, through_index::text, status
         FROM memory_jobs
         WHERE chat_id = $1`,
        [msg.chatId],
      )
    ).rows;
    expect(memoryJobs).toEqual([
      {
        reason: "backfill",
        from_index: "1",
        through_index: "1",
        status: "queued",
      },
    ]);

    const triggerRow = (
      await db.query<{ conditions: { chatIds: string[] } }>(
        "SELECT conditions FROM bot_triggers WHERE id = $1",
        [triggerId],
      )
    ).rows[0]!;
    expect(triggerRow.conditions.chatIds).toContain(providerChatId);

    // Fixed welcome message sent once with rendered template
    expect(sentReplies).toHaveLength(1);
    expect(sentReplies[0]).toMatchObject({
      providerChatId,
      text: "你好 虚构老张，我是 虚构工作流角色，欢迎！",
      idempotencyKey: `invite-welcome:${invite.id}`,
    });

    // Audit event recorded
    const auditRow = (
      await db.query<{ action: string; outcome: string }>(
        "SELECT action, outcome FROM audit_events WHERE target_type = 'invite' AND target_id = $1",
        [invite.id],
      )
    ).rows[0];
    expect(auditRow).toEqual({
      action: "invite.activated",
      outcome: "succeeded",
    });

    // Single-use enforcement: second activation attempt returns activated=false & public page is 410
    const replay = await service.activateFromDirectMessage({
      provider: "bluebubbles",
      providerChatId,
      senderId,
      messageId: msg.messageId,
      body: claimed.prefillText,
      correlationId: randomUUID(),
    });
    expect(replay.activated).toBe(false);
    expect(sentReplies).toHaveLength(1);
    expect((await service.resolvePublicPage(pageToken, null)).statusCode).toBe(
      410,
    );

    // Active/pending invites cannot be deleted before revocation
    await expect(service.deleteInvite(invite.id)).rejects.toMatchObject({
      code: "INVITE_NOT_DELETABLE",
      statusCode: 409,
    });

    // Revoke activated invite -> disables chat monitoring & removes from trigger chatIds
    const revoked = await service.revokeInvite(invite.id);
    expect(revoked.status).toBe("revoked");
    const chatAfter = (
      await db.query<{ enabled: boolean }>(
        "SELECT enabled FROM chats WHERE id = $1",
        [msg.chatId],
      )
    ).rows[0]!;
    expect(chatAfter.enabled).toBe(false);
    const triggerAfter = (
      await db.query<{ conditions: { chatIds: string[] } }>(
        "SELECT conditions FROM bot_triggers WHERE id = $1",
        [triggerId],
      )
    ).rows[0]!;
    expect(triggerAfter.conditions.chatIds).not.toContain(providerChatId);

    // Revoked invite can be deleted cleanly
    expect(await service.deleteInvite(invite.id)).toEqual({
      deleted: true,
      id: invite.id,
    });
    expect(await repo.getInviteById(invite.id)).toBeNull();
    await expect(service.deleteInvite(invite.id)).rejects.toMatchObject({
      code: "INVITE_NOT_FOUND",
      statusCode: 404,
    });

    // Expired invite (stored as pending with expires_at in the past) can also be deleted
    const expiredInvite = await service.createInvite({
      label: "过期可删测试",
      workflowId,
      triggerId: null,
      enableLongTermMemory: false,
      expiresInHours: 1,
    });
    await db.query(
      "UPDATE chat_invites SET expires_at = now() - interval '5 minutes' WHERE id = $1",
      [expiredInvite.id],
    );
    expect(await service.deleteInvite(expiredInvite.id)).toEqual({
      deleted: true,
      id: expiredInvite.id,
    });
    expect(await repo.getInviteById(expiredInvite.id)).toBeNull();
  });

  it("allows retrying failed welcome delivery while blocking unknown or confirmed retries", async () => {
    let attempt = 0;
    const sender: InviteWelcomeSender = {
      sendReply: vi.fn<InviteWelcomeSender["sendReply"]>(() => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve({
            status: "failed" as const,
            code: "BLUEBUBBLES_RATE_LIMITED",
            summary: "rate limited",
            retryable: true,
          });
        }
        return Promise.resolve({
          status: "confirmed" as const,
          providerMessageId: `bb-welcome-retry-${randomUUID()}`,
        });
      }),
    };
    const service = new InviteService(repo, cipher, sender);
    const { workflowId } = await seedWorkflowAndTrigger();
    const invite = await service.createInvite({
      label: "重试测试",
      workflowId,
      triggerId: null,
      enableLongTermMemory: false,
      expiresInHours: 24,
    });
    const token = invite.inviteUrl!.split("/invite/")[1]!;
    const claimed = await service.claimPublicInvite(token, "重试用户");
    const providerChatId = `iMessage;-;retry-${randomUUID()}@example.test`;
    const msg = await seedDirectMessage(
      providerChatId,
      `retry-${randomUUID()}@example.test`,
    );

    const first = await service.activateFromDirectMessage({
      provider: "bluebubbles",
      providerChatId,
      senderId: "retry-sender",
      messageId: msg.messageId,
      body: claimed.prefillText,
      correlationId: randomUUID(),
    });
    expect(first.welcomeDeliveryStatus).toBe("failed");

    const retried = await service.retryWelcomeDelivery(invite.id, randomUUID());
    expect(retried.welcomeDeliveryStatus).toBe("confirmed");

    // Confirmed welcome delivery cannot be retried again
    await expect(
      service.retryWelcomeDelivery(invite.id, randomUUID()),
    ).rejects.toMatchObject({ code: "INVITE_WELCOME_ALREADY_SENT" });
  });
});
