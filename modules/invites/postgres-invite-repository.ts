import { sql, type Kysely } from "kysely";
import type { Pool } from "pg";

import { chatDisplayNameSql } from "../archive/index.js";
import { ApplicationError } from "../shared/errors.js";
import { createKysely, type Database } from "../shared/kysely.js";
import { createPostgresPool } from "../shared/postgres-pool.js";
import type {
  ActivateInviteByCodeInput,
  ActivatedInviteRecord,
  CreateInviteRecordInput,
  InviteRepository,
  StoredInviteRow,
  WelcomeDeliveryClaim,
} from "./invite-repository.js";
import {
  normalizePublicBaseUrl,
  type InviteSettingsUpdate,
  type InviteSettingsView,
  type InviteStatus,
  type InviteWelcomeDeliveryStatus,
} from "./invite-types.js";

interface InviteRawRow {
  id: string;
  label: string | null;
  status: string;
  activation_code_hint: string;
  encrypted_page_token: string;
  encrypted_activation_code: string;
  workflow_id: string;
  workflow_name: string | null;
  workflow_bot_nickname: string | null;
  trigger_id: string | null;
  trigger_name: string | null;
  enable_long_term_memory: boolean;
  invitee_name: string | null;
  invitee_claimed_at: Date | null;
  expires_at: Date;
  activated_at: Date | null;
  activated_chat_id: string | null;
  activated_chat_name: string | null;
  activated_provider_chat_id: string | null;
  activated_sender_id: string | null;
  activated_message_id: string | null;
  trigger_chat_added: boolean;
  welcome_temp_guid: string;
  welcome_delivery_status: string;
  welcome_provider_message_id: string | null;
  welcome_error_code: string | null;
  welcome_sent_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}

function effectiveStatus(status: string, expiresAt: Date): InviteStatus {
  if (status === "pending" && expiresAt.getTime() <= Date.now()) {
    return "expired";
  }
  return status as InviteStatus;
}

function mapInviteRow(row: InviteRawRow): StoredInviteRow {
  return {
    id: row.id,
    label: row.label,
    status: effectiveStatus(row.status, row.expires_at),
    activationCodeHint: row.activation_code_hint,
    encryptedPageToken: row.encrypted_page_token,
    encryptedActivationCode: row.encrypted_activation_code,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    workflowBotNickname: row.workflow_bot_nickname,
    triggerId: row.trigger_id,
    triggerName: row.trigger_name,
    enableLongTermMemory: row.enable_long_term_memory,
    inviteeName: row.invitee_name,
    inviteeClaimedAt: row.invitee_claimed_at,
    expiresAt: row.expires_at,
    activatedAt: row.activated_at,
    activatedChatId: row.activated_chat_id,
    activatedChatName: row.activated_chat_name,
    activatedProviderChatId: row.activated_provider_chat_id,
    activatedSenderId: row.activated_sender_id,
    activatedMessageId: row.activated_message_id,
    triggerChatAdded: row.trigger_chat_added,
    welcomeTempGuid: row.welcome_temp_guid,
    welcomeDeliveryStatus:
      row.welcome_delivery_status as InviteWelcomeDeliveryStatus,
    welcomeProviderMessageId: row.welcome_provider_message_id,
    welcomeErrorCode: row.welcome_error_code,
    welcomeSentAt: row.welcome_sent_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

const INVITE_SELECT_SQL = `
  SELECT
    i.id,
    i.label,
    i.status,
    i.activation_code_hint,
    i.encrypted_page_token,
    i.encrypted_activation_code,
    i.workflow_id,
    w.name AS workflow_name,
    wbi.nickname AS workflow_bot_nickname,
    i.trigger_id,
    t.name AS trigger_name,
    i.enable_long_term_memory,
    i.invitee_name,
    i.invitee_claimed_at,
    i.expires_at,
    i.activated_at,
    i.activated_chat_id,
    ${chatDisplayNameSql("c")} AS activated_chat_name,
    i.activated_provider_chat_id,
    i.activated_sender_id,
    i.activated_message_id,
    i.trigger_chat_added,
    i.welcome_temp_guid,
    i.welcome_delivery_status,
    i.welcome_provider_message_id,
    i.welcome_error_code,
    i.welcome_sent_at,
    i.revoked_at,
    i.created_at
  FROM chat_invites i
  LEFT JOIN workflows w ON w.id = i.workflow_id
  LEFT JOIN workflow_bot_identities wbi ON wbi.workflow_id = i.workflow_id
  LEFT JOIN bot_triggers t ON t.id = i.trigger_id
  LEFT JOIN chats c ON c.id = i.activated_chat_id
`;

const MAX_TRIGGER_CHAT_IDS = 100;

export class PostgresInviteRepository implements InviteRepository {
  readonly pool: Pool;
  private readonly db: Kysely<Database>;
  private readonly ownsPool: boolean;

  constructor(databaseUrlOrPool: string | Pool, queryTimeoutMs?: number) {
    if (typeof databaseUrlOrPool === "string") {
      this.pool = createPostgresPool(databaseUrlOrPool, 4, queryTimeoutMs);
      this.ownsPool = true;
    } else {
      this.pool = databaseUrlOrPool;
      this.ownsPool = false;
    }
    this.db = createKysely(this.pool);
  }

  async isReady(): Promise<boolean> {
    try {
      await this.pool.query("SELECT 1 FROM invite_settings WHERE id = 1");
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.ownsPool) {
      await this.db.destroy();
    }
  }

  async getSettings(): Promise<InviteSettingsView> {
    const row = await this.db
      .selectFrom("invite_settings")
      .selectAll()
      .where("id", "=", 1)
      .executeTakeFirst();
    if (!row) {
      await this.db
        .insertInto("invite_settings")
        .values({ id: 1 })
        .onConflict((oc) => oc.column("id").doNothing())
        .execute();
      return this.getSettings();
    }
    return {
      enabled: row.enabled,
      publicBaseUrl: row.public_base_url,
      botImessageAddress: row.bot_imessage_address,
      botDisplayName: row.bot_display_name,
      vcardName: row.vcard_name,
      botTagline: row.bot_tagline,
      botAvatarDataUrl: row.bot_avatar_data_url,
      privacyNotice: row.privacy_notice,
      welcomeMessageTemplate: row.welcome_message_template,
      brandFooterText: row.brand_footer_text,
      brandFooterUrl: row.brand_footer_url,
      defaultExpiryHours: row.default_expiry_hours,
      version: row.version,
      updatedAt: row.updated_at.toISOString(),
    };
  }

  async saveSettings(input: InviteSettingsUpdate): Promise<InviteSettingsView> {
    const normalizedBase = normalizePublicBaseUrl(input.publicBaseUrl);
    const updated = await this.db
      .updateTable("invite_settings")
      .set({
        enabled: input.enabled,
        public_base_url: normalizedBase,
        bot_imessage_address: input.botImessageAddress,
        bot_display_name: input.botDisplayName,
        vcard_name: input.vcardName ?? null,
        bot_tagline: input.botTagline,
        bot_avatar_data_url: input.botAvatarDataUrl,
        privacy_notice: input.privacyNotice,
        welcome_message_template: input.welcomeMessageTemplate,
        brand_footer_text: input.brandFooterText,
        brand_footer_url: input.brandFooterUrl,
        default_expiry_hours: input.defaultExpiryHours,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", 1)
      .where("version", "=", input.expectedVersion)
      .returningAll()
      .executeTakeFirst();

    if (!updated) {
      throw new ApplicationError(
        "INVITE_SETTINGS_CONFLICT",
        "Invite settings were modified by another request; refresh and try again.",
        409,
      );
    }

    return {
      enabled: updated.enabled,
      publicBaseUrl: updated.public_base_url,
      botImessageAddress: updated.bot_imessage_address,
      botDisplayName: updated.bot_display_name,
      vcardName: updated.vcard_name,
      botTagline: updated.bot_tagline,
      botAvatarDataUrl: updated.bot_avatar_data_url,
      privacyNotice: updated.privacy_notice,
      welcomeMessageTemplate: updated.welcome_message_template,
      brandFooterText: updated.brand_footer_text,
      brandFooterUrl: updated.brand_footer_url,
      defaultExpiryHours: updated.default_expiry_hours,
      version: updated.version,
      updatedAt: updated.updated_at.toISOString(),
    };
  }

  async createInvite(input: CreateInviteRecordInput): Promise<StoredInviteRow> {
    const workflow = await this.db
      .selectFrom("workflows")
      .select(["id", "status"])
      .where("id", "=", input.workflowId)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!workflow) {
      throw new ApplicationError(
        "WORKFLOW_NOT_FOUND",
        "Target workflow was not found.",
        404,
      );
    }
    if (input.triggerId !== null) {
      const trigger = await this.db
        .selectFrom("bot_triggers")
        .select(["id", "workflow_id"])
        .where("id", "=", input.triggerId)
        .executeTakeFirst();
      if (!trigger || trigger.workflow_id !== input.workflowId) {
        throw new ApplicationError(
          "TRIGGER_NOT_FOUND",
          "Target trigger was not found on the selected workflow.",
          404,
        );
      }
    }

    const inserted = await this.db
      .insertInto("chat_invites")
      .values({
        label: input.label,
        page_token_hash: input.pageTokenHash,
        activation_code_hash: input.activationCodeHash,
        activation_code_hint: input.activationCodeHint,
        encrypted_page_token: input.encryptedPageToken,
        encrypted_activation_code: input.encryptedActivationCode,
        workflow_id: input.workflowId,
        trigger_id: input.triggerId,
        enable_long_term_memory: input.enableLongTermMemory,
        expires_at: input.expiresAt,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const row = await this.getInviteById(inserted.id);
    if (!row) {
      throw new ApplicationError(
        "INVITE_NOT_FOUND",
        "Created invite could not be loaded.",
        500,
      );
    }
    return row;
  }

  async listInvites(options: {
    status?: InviteStatus;
    limit: number;
  }): Promise<readonly StoredInviteRow[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (options.status === "pending") {
      conditions.push("i.status = 'pending' AND i.expires_at > now()");
    } else if (options.status === "expired") {
      conditions.push(
        "(i.status = 'expired' OR (i.status = 'pending' AND i.expires_at <= now()))",
      );
    } else if (options.status !== undefined) {
      params.push(options.status);
      conditions.push(`i.status = $${params.length}`);
    }
    params.push(options.limit);
    const whereSql =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await this.pool.query<InviteRawRow>(
      `${INVITE_SELECT_SQL}
       ${whereSql}
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT $${params.length}`,
      params,
    );
    return result.rows.map(mapInviteRow);
  }

  async getInviteById(id: string): Promise<StoredInviteRow | null> {
    const result = await this.pool.query<InviteRawRow>(
      `${INVITE_SELECT_SQL} WHERE i.id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row ? mapInviteRow(row) : null;
  }

  async getInviteByPageTokenHash(
    pageTokenHash: string,
  ): Promise<StoredInviteRow | null> {
    const result = await this.pool.query<InviteRawRow>(
      `${INVITE_SELECT_SQL} WHERE i.page_token_hash = $1`,
      [pageTokenHash],
    );
    const row = result.rows[0];
    return row ? mapInviteRow(row) : null;
  }

  async claimInviteeName(
    pageTokenHash: string,
    inviteeName: string,
  ): Promise<StoredInviteRow | null> {
    const updated = await this.pool.query<{ id: string }>(
      `UPDATE chat_invites
       SET invitee_name = $2,
           invitee_claimed_at = now(),
           updated_at = now()
       WHERE page_token_hash = $1
         AND status = 'pending'
         AND expires_at > now()
       RETURNING id`,
      [pageTokenHash, inviteeName],
    );
    const id = updated.rows[0]?.id;
    return id ? this.getInviteById(id) : null;
  }

  async hasPendingActivationCode(activationCodeHash: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1
       FROM chat_invites i
       JOIN invite_settings s ON s.id = 1
       WHERE s.enabled = TRUE
         AND i.activation_code_hash = $1
         AND i.status = 'pending'
         AND i.expires_at > now()
       LIMIT 1`,
      [activationCodeHash],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async activateByCode(
    input: ActivateInviteByCodeInput,
  ): Promise<ActivatedInviteRecord | null> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const settings = (
        await db.query<{
          enabled: boolean;
          bot_display_name: string;
          welcome_message_template: string;
        }>(
          `SELECT enabled, bot_display_name, welcome_message_template
           FROM invite_settings
           WHERE id = 1
           FOR SHARE`,
        )
      ).rows[0];
      if (!settings || !settings.enabled) {
        await db.query("ROLLBACK");
        return null;
      }

      const invite = (
        await db.query<{
          id: string;
          workflow_id: string;
          workflow_bot_nickname: string | null;
          trigger_id: string | null;
          enable_long_term_memory: boolean;
          invitee_name: string | null;
          welcome_temp_guid: string;
        }>(
          `SELECT
             i.id,
             i.workflow_id,
             (SELECT wbi.nickname FROM workflow_bot_identities wbi WHERE wbi.workflow_id = i.workflow_id) AS workflow_bot_nickname,
             i.trigger_id,
             i.enable_long_term_memory,
             i.invitee_name,
             i.welcome_temp_guid
           FROM chat_invites i
           WHERE i.activation_code_hash = $1
             AND i.status = 'pending'
             AND i.expires_at > now()
           FOR UPDATE OF i`,
          [input.activationCodeHash],
        )
      ).rows[0];
      if (!invite) {
        await db.query("ROLLBACK");
        return null;
      }

      const chat = (
        await db.query<{ id: string }>(
          `SELECT id
           FROM chats
           WHERE provider = $1 AND provider_chat_id = $2
           FOR UPDATE`,
          [input.provider, input.providerChatId],
        )
      ).rows[0];
      if (!chat) {
        await db.query("ROLLBACK");
        return null;
      }

      await db.query(
        `UPDATE chats
         SET enabled = TRUE,
             display_name = CASE
               WHEN (display_name IS NULL OR btrim(display_name) = '') AND $2::text IS NOT NULL
                 THEN $2
               ELSE display_name
             END,
             version = version + 1,
             updated_at = now()
         WHERE id = $1`,
        [chat.id, invite.invitee_name],
      );

      if (invite.invitee_name && input.senderId) {
        await db.query(
          `INSERT INTO chat_participant_identities(id, chat_id, sender_id, nickname, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $3, now())
           ON CONFLICT (chat_id, sender_id)
           DO UPDATE SET
             nickname = COALESCE(chat_participant_identities.nickname, EXCLUDED.nickname),
             updated_at = now()`,
          [chat.id, input.senderId, invite.invitee_name],
        );
      }

      if (invite.enable_long_term_memory) {
        await db.query(
          `INSERT INTO memory_chats(chat_id, enabled, from_index)
           VALUES ($1, TRUE, 0)
           ON CONFLICT (chat_id)
           DO UPDATE SET
             enabled = TRUE,
             from_index = 0,
             version = memory_chats.version + 1`,
          [chat.id],
        );
        // Enqueue gap-only backfill for messages archived before memory_chats
        // was enabled (including the activation handshake message itself).
        await db.query(
          `INSERT INTO memory_jobs(chat_id, generation_id, reason, from_index, through_index, cursor_index)
           SELECT c.id, g.id, 'backfill', 1, c.next_message_index - 1, 0
           FROM chats c
           JOIN memory_generations g ON g.status = 'active'
           WHERE c.id = $1
             AND c.enabled = TRUE
             AND c.deleted_at IS NULL
             AND c.next_message_index > 1
             AND NOT EXISTS (
               SELECT 1
               FROM memory_jobs j
               WHERE j.chat_id = c.id
                 AND j.generation_id = g.id
                 AND j.reason <> 'incremental'
                 AND j.status IN ('queued', 'running')
                 AND j.range_from IS NULL
                 AND j.range_to IS NULL
             )`,
          [chat.id],
        );
      }

      let triggerChatAdded = false;
      const model2MsgPolicy = (
        await db.query<{
          has_policies: boolean;
          effective_enabled: boolean;
        }>(
          `SELECT
             EXISTS (
               SELECT 1 FROM workflow_interaction_policies
               WHERE workflow_id = $1 AND capability = 'message'
             ) AS has_policies,
             COALESCE(
               (SELECT enabled FROM workflow_interaction_policies
                WHERE workflow_id = $1 AND capability = 'message'
                  AND chat_scope = 'chat' AND chat_id = $2 LIMIT 1),
               (SELECT enabled FROM workflow_interaction_policies
                WHERE workflow_id = $1 AND capability = 'message'
                  AND chat_scope = 'direct' LIMIT 1),
               (SELECT enabled FROM workflow_interaction_policies
                WHERE workflow_id = $1 AND capability = 'message'
                  AND chat_scope = 'all' LIMIT 1),
               FALSE
             ) AS effective_enabled`,
          [invite.workflow_id, chat.id],
        )
      ).rows[0];

      if (model2MsgPolicy?.has_policies) {
        // When Model 2 message scope is active and default does not allow this
        // chat (e.g. a restricted role), grant an explicit chat override.
        if (!model2MsgPolicy.effective_enabled) {
          await db.query(
            `INSERT INTO workflow_interaction_policies (
               workflow_id, capability, chat_scope, chat_id, enabled, config
             )
             VALUES ($1, 'message', 'chat', $2, TRUE, '{}'::jsonb)
             ON CONFLICT (workflow_id, capability, chat_scope, COALESCE(chat_id, '00000000-0000-0000-0000-000000000000'::uuid))
             DO UPDATE SET enabled = TRUE, updated_at = NOW()`,
            [invite.workflow_id, chat.id],
          );
          triggerChatAdded = true;
        }
      } else if (invite.trigger_id) {
        const trigger = (
          await db.query<{ id: string; conditions: unknown }>(
            `SELECT id, conditions
             FROM bot_triggers
             WHERE id = $1 AND workflow_id = $2
             FOR UPDATE`,
            [invite.trigger_id, invite.workflow_id],
          )
        ).rows[0];
        if (
          trigger &&
          typeof trigger.conditions === "object" &&
          trigger.conditions !== null &&
          !Array.isArray(trigger.conditions)
        ) {
          const conditions = trigger.conditions as Record<string, unknown>;
          const chatIds = Array.isArray(conditions.chatIds)
            ? conditions.chatIds.filter(
                (item): item is string => typeof item === "string",
              )
            : [];
          if (
            chatIds.length > 0 &&
            !chatIds.includes(input.providerChatId) &&
            chatIds.length < MAX_TRIGGER_CHAT_IDS
          ) {
            const nextConditions = {
              ...conditions,
              chatIds: [...chatIds, input.providerChatId],
            };
            await db.query(
              `UPDATE bot_triggers
               SET conditions = $2::jsonb, updated_at = now()
               WHERE id = $1`,
              [trigger.id, JSON.stringify(nextConditions)],
            );
            triggerChatAdded = true;
          }
        }
      }

      await db.query(
        `UPDATE chat_invites
         SET status = 'activated',
             activated_at = now(),
             activated_chat_id = $2,
             activated_provider_chat_id = $3,
             activated_sender_id = $4,
             activated_message_id = $5,
             trigger_chat_added = $6,
             updated_at = now()
         WHERE id = $1`,
        [
          invite.id,
          chat.id,
          input.providerChatId,
          input.senderId,
          input.messageId,
          triggerChatAdded,
        ],
      );

      await db.query(
        `INSERT INTO audit_events(id, actor_type, actor_session_id, action, target_type, target_id, outcome, correlation_id, metadata)
         VALUES (gen_random_uuid(), 'system', NULL, 'invite.activated', 'invite', $1, 'succeeded', $2, $3::jsonb)`,
        [
          invite.id,
          input.correlationId,
          JSON.stringify({
            chatId: chat.id,
            workflowId: invite.workflow_id,
            triggerId: invite.trigger_id,
            triggerChatAdded,
            enableLongTermMemory: invite.enable_long_term_memory,
          }),
        ],
      );

      await db.query("COMMIT");
      return {
        inviteId: invite.id,
        chatId: chat.id,
        providerChatId: input.providerChatId,
        workflowId: invite.workflow_id,
        inviteeName: invite.invitee_name,
        welcomeTempGuid: invite.welcome_temp_guid,
        botDisplayName:
          invite.workflow_bot_nickname?.trim() || settings.bot_display_name,
        welcomeMessageTemplate: settings.welcome_message_template,
      };
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }

  async revokeInvite(id: string): Promise<StoredInviteRow | null> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const invite = (
        await db.query<{
          id: string;
          status: string;
          workflow_id: string;
          activated_chat_id: string | null;
          activated_provider_chat_id: string | null;
          trigger_id: string | null;
          trigger_chat_added: boolean;
        }>(
          `SELECT id, status, workflow_id, activated_chat_id, activated_provider_chat_id, trigger_id, trigger_chat_added
           FROM chat_invites
           WHERE id = $1
           FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!invite) {
        await db.query("ROLLBACK");
        return null;
      }

      if (invite.status !== "revoked") {
        if (invite.status === "activated") {
          if (invite.activated_chat_id) {
            await db.query(
              `UPDATE chats
               SET enabled = FALSE, version = version + 1, updated_at = now()
               WHERE id = $1 AND enabled = TRUE`,
              [invite.activated_chat_id],
            );
          }
          if (invite.trigger_chat_added && invite.activated_chat_id) {
            await db.query(
              `DELETE FROM workflow_interaction_policies
               WHERE workflow_id = $1
                 AND capability = 'message'
                 AND chat_scope = 'chat'
                 AND chat_id = $2`,
              [invite.workflow_id, invite.activated_chat_id],
            );
          }
          if (
            invite.trigger_chat_added &&
            invite.trigger_id &&
            invite.activated_provider_chat_id
          ) {
            const trigger = (
              await db.query<{ id: string; conditions: unknown }>(
                `SELECT id, conditions
                 FROM bot_triggers
                 WHERE id = $1
                 FOR UPDATE`,
                [invite.trigger_id],
              )
            ).rows[0];
            if (
              trigger &&
              typeof trigger.conditions === "object" &&
              trigger.conditions !== null &&
              !Array.isArray(trigger.conditions)
            ) {
              const conditions = trigger.conditions as Record<string, unknown>;
              const chatIds = Array.isArray(conditions.chatIds)
                ? conditions.chatIds.filter(
                    (item): item is string =>
                      typeof item === "string" &&
                      item !== invite.activated_provider_chat_id,
                  )
                : null;
              if (chatIds !== null) {
                await db.query(
                  `UPDATE bot_triggers
                   SET conditions = $2::jsonb, updated_at = now()
                   WHERE id = $1`,
                  [trigger.id, JSON.stringify({ ...conditions, chatIds })],
                );
              }
            }
          }
        }

        await db.query(
          `UPDATE chat_invites
           SET status = 'revoked',
               revoked_at = COALESCE(revoked_at, now()),
               updated_at = now()
           WHERE id = $1`,
          [id],
        );
      }

      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }

    return this.getInviteById(id);
  }

  async deleteInvite(
    id: string,
  ): Promise<"deleted" | "not_found" | "not_deletable"> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const invite = (
        await db.query<{ id: string; status: string; expires_at: Date }>(
          `SELECT id, status, expires_at
           FROM chat_invites
           WHERE id = $1
           FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!invite) {
        await db.query("ROLLBACK");
        return "not_found";
      }
      const currentStatus = effectiveStatus(invite.status, invite.expires_at);
      if (currentStatus !== "revoked" && currentStatus !== "expired") {
        await db.query("ROLLBACK");
        return "not_deletable";
      }
      await db.query("DELETE FROM chat_invites WHERE id = $1", [id]);
      await db.query("COMMIT");
      return "deleted";
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }

  async claimWelcomeDelivery(
    id: string,
    allowFailedRetry: boolean,
  ): Promise<WelcomeDeliveryClaim | null> {
    const allowedStatuses = allowFailedRetry
      ? ["pending", "failed"]
      : ["pending"];
    const result = await this.pool.query<{
      id: string;
      activated_provider_chat_id: string | null;
      invitee_name: string | null;
      welcome_temp_guid: string;
      bot_display_name: string;
      welcome_message_template: string;
    }>(
      `UPDATE chat_invites i
       SET welcome_delivery_status = 'sending',
           welcome_error_code = NULL,
           updated_at = now()
       FROM invite_settings s
       WHERE i.id = $1
         AND s.id = 1
         AND i.status = 'activated'
         AND i.activated_provider_chat_id IS NOT NULL
         AND i.welcome_delivery_status = ANY($2::text[])
       RETURNING
         i.id,
         i.activated_provider_chat_id,
         i.invitee_name,
         i.welcome_temp_guid,
         COALESCE(
           NULLIF(
             btrim(
               (SELECT wbi.nickname FROM workflow_bot_identities wbi WHERE wbi.workflow_id = i.workflow_id)
             ),
             ''
           ),
           s.bot_display_name
         ) AS bot_display_name,
         s.welcome_message_template`,
      [id, allowedStatuses],
    );
    const row = result.rows[0];
    if (!row || !row.activated_provider_chat_id) return null;
    return {
      inviteId: row.id,
      providerChatId: row.activated_provider_chat_id,
      inviteeName: row.invitee_name,
      welcomeTempGuid: row.welcome_temp_guid,
      botDisplayName: row.bot_display_name,
      welcomeMessageTemplate: row.welcome_message_template,
    };
  }

  async finishWelcomeDelivery(
    id: string,
    outcome:
      | { status: "confirmed"; providerMessageId: string | null }
      | { status: "failed" | "unknown"; errorCode: string },
  ): Promise<void> {
    if (outcome.status === "confirmed") {
      await this.pool.query(
        `UPDATE chat_invites
         SET welcome_delivery_status = 'confirmed',
             welcome_provider_message_id = $2,
             welcome_error_code = NULL,
             welcome_sent_at = now(),
             updated_at = now()
         WHERE id = $1 AND welcome_delivery_status = 'sending'`,
        [id, outcome.providerMessageId],
      );
      return;
    }

    await this.pool.query(
      `UPDATE chat_invites
       SET welcome_delivery_status = $2,
           welcome_error_code = $3,
           updated_at = now()
       WHERE id = $1 AND welcome_delivery_status = 'sending'`,
      [id, outcome.status, outcome.errorCode],
    );
  }
}
