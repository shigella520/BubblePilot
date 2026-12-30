import type { Pool } from "pg";

import { chatDisplayNameSql } from "../archive/index.js";
import { ApplicationError } from "../shared/errors.js";
import { createPostgresPool } from "../shared/postgres-pool.js";
import {
  normalizeInteractionPolicyConfig,
  parseIdleCapabilityConfig,
  parseScheduledCapabilityConfig,
  resolveEffectiveInteractionEnabled,
  type IdleCapabilityConfig,
  type InteractionCapability,
  type InteractionChatScope,
  type InteractionChatType,
  type InteractionPolicyRule,
  type InteractionPolicyUpsertInput,
  type ScheduledCapabilityConfig,
} from "./interaction-policy-types.js";

interface RawPolicyRow {
  id: string;
  workflow_id: string;
  capability: InteractionCapability;
  chat_scope: InteractionChatScope;
  chat_id: string | null;
  enabled: boolean;
  config: unknown;
  created_at: Date;
  updated_at: Date;
  workflow_name?: string | null;
  chat_display_name?: string | null;
  provider_chat_id?: string | null;
}

function asConfigObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapPolicyRow(row: RawPolicyRow): InteractionPolicyRule {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    capability: row.capability,
    chatScope: row.chat_scope,
    chatId: row.chat_id,
    enabled: row.enabled,
    config: asConfigObject(row.config),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    ...(row.workflow_name !== undefined
      ? { workflowName: row.workflow_name }
      : {}),
    ...(row.chat_display_name !== undefined
      ? { chatDisplayName: row.chat_display_name }
      : {}),
    ...(row.provider_chat_id !== undefined
      ? { providerChatId: row.provider_chat_id }
      : {}),
  };
}

const SELECT_SQL = `
  SELECT
    p.id,
    p.workflow_id,
    p.capability,
    p.chat_scope,
    p.chat_id,
    p.enabled,
    p.config,
    p.created_at,
    p.updated_at,
    w.name AS workflow_name,
    ${chatDisplayNameSql("c")} AS chat_display_name,
    c.provider_chat_id
  FROM workflow_interaction_policies p
  JOIN workflows w ON w.id = p.workflow_id AND w.deleted_at IS NULL
  LEFT JOIN chats c ON c.id = p.chat_id AND c.deleted_at IS NULL
`;

export class PostgresInteractionPolicyRepository {
  readonly pool: Pool;
  private readonly ownsPool: boolean;

  constructor(databaseUrlOrPool: string | Pool, queryTimeoutMs?: number) {
    if (typeof databaseUrlOrPool === "string") {
      this.pool = createPostgresPool(databaseUrlOrPool, 4, queryTimeoutMs);
      this.ownsPool = true;
    } else {
      this.pool = databaseUrlOrPool;
      this.ownsPool = false;
    }
  }

  async isReady(): Promise<boolean> {
    try {
      await this.pool.query(
        "SELECT 1 FROM workflow_interaction_policies LIMIT 1",
      );
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.ownsPool) {
      await this.pool.end();
    }
  }

  async listPolicies(
    filters: {
      workflowId?: string;
      capability?: InteractionCapability;
      chatId?: string;
    } = {},
  ): Promise<InteractionPolicyRule[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filters.workflowId) {
      params.push(filters.workflowId);
      conditions.push(`p.workflow_id = $${params.length}`);
    }
    if (filters.capability) {
      params.push(filters.capability);
      conditions.push(`p.capability = $${params.length}`);
    }
    if (filters.chatId) {
      params.push(filters.chatId);
      conditions.push(
        `(p.chat_scope IN ('all', 'group', 'direct') OR p.chat_id = $${params.length})`,
      );
    }
    const whereSql =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await this.pool.query<RawPolicyRow>(
      `${SELECT_SQL} ${whereSql} ORDER BY p.workflow_id, p.capability, p.chat_scope, p.created_at`,
      params,
    );
    return result.rows.map(mapPolicyRow);
  }

  async getPolicyById(id: string): Promise<InteractionPolicyRule | null> {
    const result = await this.pool.query<RawPolicyRow>(
      `${SELECT_SQL} WHERE p.id = $1`,
      [id],
    );
    return result.rows[0] ? mapPolicyRow(result.rows[0]) : null;
  }

  async upsertPolicy(
    input: InteractionPolicyUpsertInput,
  ): Promise<InteractionPolicyRule> {
    const wf = await this.pool.query<{ id: string }>(
      "SELECT id FROM workflows WHERE id = $1 AND deleted_at IS NULL",
      [input.workflowId],
    );
    if (!wf.rows[0]) {
      throw new ApplicationError(
        "WORKFLOW_NOT_FOUND",
        "Target workflow was not found.",
        404,
      );
    }
    if (input.chatScope === "chat") {
      const chat = await this.pool.query<{ id: string }>(
        "SELECT id FROM chats WHERE id = $1 AND deleted_at IS NULL",
        [input.chatId],
      );
      if (!chat.rows[0]) {
        throw new ApplicationError(
          "CHAT_NOT_FOUND",
          "Target chat was not found.",
          404,
        );
      }
    }

    const existing = await this.pool.query<{ id: string; config: unknown }>(
      `SELECT id, config
       FROM workflow_interaction_policies
       WHERE workflow_id = $1
         AND capability = $2
         AND chat_scope = $3
         AND COALESCE(chat_id, '00000000-0000-0000-0000-000000000000'::uuid) =
             COALESCE($4::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
      [
        input.workflowId,
        input.capability,
        input.chatScope,
        input.chatScope === "chat" ? input.chatId : null,
      ],
    );

    const effectiveConfig =
      input.chatScope === "all"
        ? input.config !== undefined
          ? normalizeInteractionPolicyConfig(
              input.capability,
              "all",
              input.config,
            )
          : asConfigObject(existing.rows[0]?.config)
        : {};

    let savedId: string;
    if (existing.rows[0]) {
      const updated = await this.pool.query<{ id: string }>(
        `UPDATE workflow_interaction_policies
         SET enabled = $2,
             config = $3::jsonb,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id`,
        [existing.rows[0].id, input.enabled, JSON.stringify(effectiveConfig)],
      );
      savedId = updated.rows[0]!.id;
    } else {
      const inserted = await this.pool.query<{ id: string }>(
        `INSERT INTO workflow_interaction_policies (
           workflow_id, capability, chat_scope, chat_id, enabled, config
         )
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING id`,
        [
          input.workflowId,
          input.capability,
          input.chatScope,
          input.chatScope === "chat" ? input.chatId : null,
          input.enabled,
          JSON.stringify(effectiveConfig),
        ],
      );
      savedId = inserted.rows[0]!.id;
    }

    await this.syncTriggerFlags(input.workflowId, input.capability);

    const loaded = await this.getPolicyById(savedId);
    if (!loaded) {
      throw new ApplicationError(
        "INTERACTION_POLICY_NOT_FOUND",
        "Saved interaction policy could not be reloaded.",
        500,
      );
    }
    return loaded;
  }

  async deletePolicy(id: string): Promise<InteractionPolicyRule | null> {
    const existing = await this.getPolicyById(id);
    if (!existing) return null;
    await this.pool.query(
      "DELETE FROM workflow_interaction_policies WHERE id = $1",
      [id],
    );
    await this.syncTriggerFlags(existing.workflowId, existing.capability);
    return existing;
  }

  /**
   * Keeps bot_triggers.idle_enabled / scheduled_enabled flags aligned with
   * Model 2 policies so existing trigger status projections stay accurate.
   */
  private async syncTriggerFlags(
    workflowId: string,
    capability: InteractionCapability,
  ): Promise<void> {
    if (capability !== "idle" && capability !== "scheduled") return;
    const anyEnabled = (
      await this.pool.query<{ has_any: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM workflow_interaction_policies
           WHERE workflow_id = $1 AND capability = $2 AND enabled = TRUE
         ) AS has_any`,
        [workflowId, capability],
      )
    ).rows[0]?.has_any;
    const column = capability === "idle" ? "idle_enabled" : "scheduled_enabled";
    await this.pool.query(
      `UPDATE bot_triggers
       SET ${column} = $2,
           enabled = (message_enabled OR ${capability === "idle" ? "$2" : "idle_enabled"} OR ${capability === "scheduled" ? "$2" : "scheduled_enabled"}),
           updated_at = NOW()
       WHERE workflow_id = $1 AND deleted_at IS NULL`,
      [workflowId, Boolean(anyEnabled)],
    );
  }

  /**
   * Returns `null` when no policy rows exist yet for `(workflowId, capability)`
   * so callers can cleanly fall back to legacy workflow JSON during gradual rollout or unit tests.
   */
  async evaluateForProviderChat(
    workflowId: string,
    capability: InteractionCapability,
    providerChatId: string,
  ): Promise<{
    hasPolicies: boolean;
    enabled: boolean;
    config: Record<string, unknown>;
  }> {
    const rules = await this.listPolicies({ workflowId, capability });
    if (rules.length === 0) {
      return { hasPolicies: false, enabled: false, config: {} };
    }
    const chat = (
      await this.pool.query<{ id: string; type: InteractionChatType }>(
        "SELECT id, type FROM chats WHERE provider_chat_id = $1 AND deleted_at IS NULL LIMIT 1",
        [providerChatId],
      )
    ).rows[0];
    const resolved = resolveEffectiveInteractionEnabled(
      rules,
      workflowId,
      capability,
      chat?.id ?? null,
      false,
      chat?.type ?? null,
    );
    const allRule = rules.find((r) => r.chatScope === "all");
    return {
      hasPolicies: true,
      enabled: resolved.enabled,
      config: allRule?.config ?? {},
    };
  }

  async evaluateForChatId(
    workflowId: string,
    capability: InteractionCapability,
    chatId: string,
  ): Promise<{
    hasPolicies: boolean;
    enabled: boolean;
    config: Record<string, unknown>;
  }> {
    const rules = await this.listPolicies({ workflowId, capability });
    if (rules.length === 0) {
      return { hasPolicies: false, enabled: false, config: {} };
    }
    const chat = (
      await this.pool.query<{ type: InteractionChatType }>(
        "SELECT type FROM chats WHERE id = $1 AND deleted_at IS NULL LIMIT 1",
        [chatId],
      )
    ).rows[0];
    const resolved = resolveEffectiveInteractionEnabled(
      rules,
      workflowId,
      capability,
      chatId,
      false,
      chat?.type ?? null,
    );
    const allRule = rules.find((r) => r.chatScope === "all");
    return {
      hasPolicies: true,
      enabled: resolved.enabled,
      config: allRule?.config ?? {},
    };
  }

  /**
   * Resolves all currently monitored chats authorized for `(workflowId, capability)`.
   * Returns `null` when no policy rows exist yet for `(workflowId, capability)`.
   */
  async listEffectiveChats(
    workflowId: string,
    capability: InteractionCapability,
  ): Promise<{
    chatIds: string[];
    providerChatIds: string[];
    config: Record<string, unknown>;
  } | null> {
    const rules = await this.listPolicies({ workflowId, capability });
    if (rules.length === 0) return null;

    const chats = (
      await this.pool.query<{
        id: string;
        provider_chat_id: string;
        type: InteractionChatType;
      }>(
        `SELECT id, provider_chat_id, type
         FROM chats
         WHERE enabled = TRUE AND deleted_at IS NULL
         ORDER BY updated_at DESC, id`,
      )
    ).rows;
    const chatIds: string[] = [];
    const providerChatIds: string[] = [];
    for (const chat of chats) {
      const resolved = resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        capability,
        chat.id,
        false,
        chat.type,
      );
      if (resolved.enabled) {
        chatIds.push(chat.id);
        providerChatIds.push(chat.provider_chat_id);
      }
    }
    const allRule = rules.find((r) => r.chatScope === "all");
    return {
      chatIds,
      providerChatIds,
      config: allRule?.config ?? {},
    };
  }

  async resolveScheduledConfig(
    workflowId: string,
    providerChatId: string,
  ): Promise<{
    hasPolicies: boolean;
    allowed: boolean;
    config: ScheduledCapabilityConfig;
  }> {
    const evalResult = await this.evaluateForProviderChat(
      workflowId,
      "scheduled",
      providerChatId,
    );
    return {
      hasPolicies: evalResult.hasPolicies,
      allowed: evalResult.enabled,
      config: parseScheduledCapabilityConfig(evalResult.config),
    };
  }

  async resolveIdleEffectiveState(workflowId: string): Promise<{
    hasPolicies: boolean;
    providerChatIds: string[];
    config: IdleCapabilityConfig;
  }> {
    const effective = await this.listEffectiveChats(workflowId, "idle");
    if (!effective) {
      return {
        hasPolicies: false,
        providerChatIds: [],
        config: parseIdleCapabilityConfig(undefined),
      };
    }
    return {
      hasPolicies: true,
      providerChatIds: effective.providerChatIds,
      config: parseIdleCapabilityConfig(effective.config),
    };
  }
}
