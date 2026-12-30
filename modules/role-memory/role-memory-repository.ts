import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { chatDisplayNameSql } from "../archive/index.js";
import { sha256 } from "../shared/canonical-json.js";
import {
  personalLines,
  retainedBindings,
  type MemberBindings,
} from "./member-memory-policy.js";

import {
  hashMemoryMarkdown,
  normalizeMemoryMarkdown,
} from "./role-memory-guardrails.js";
import {
  BOT_MEMORY_SLOT_KEY,
  CHAT_MEMORY_SLOT_KEY,
  DEFAULT_ROLE_MEMORY_SETTINGS,
  RoleMemoryError,
  type CrossChatRedactionCatalog,
  type DueChatReflectionCandidate,
  type RecentChatMemoryChange,
  type ReflectionInputMessage,
  type ReflectionParticipantIdentity,
  type RoleMemoryDocumentRecord,
  type RoleMemoryDocumentSummary,
  type RoleMemoryJobStatus,
  type RoleMemoryPromptProjection,
  type RoleMemoryPromptReader,
  type RoleMemoryReflectionJobRecord,
  type RoleMemoryScopeType,
  type RoleMemorySettingsRecord,
  type RoleMemoryTriggerKind,
  type RoleMemoryVersionRecord,
  type RoleMemoryVersionSource,
} from "./role-memory-types.js";

interface SettingsRow {
  workflow_id: string;
  enabled: boolean;
  reflection_route_id: string | null;
  bot_memory_enabled: boolean;
  chat_memory_enabled: boolean;
  idle_threshold_minutes: number;
  min_delta_messages: number;
  max_batch_messages: number;
  chat_max_chars: number;
  bot_max_chars: number;
  daily_bot_reflection_hour: number;
  authorized_chat_ids: string[] | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface DocumentRow {
  id: string;
  workflow_id: string;
  scope_type: RoleMemoryScopeType;
  chat_id: string | null;
  chat_type: "direct" | "group" | "unknown" | null;
  chat_display_name: string | null;
  provider_chat_id: string | null;
  slot_type: "markdown_block" | "kv_entry";
  slot_key: string;
  active_version_id: string | null;
  active_version_number: number;
  content_markdown: string;
  content_hash: string;
  char_count: number;
  last_reflected_message_index: string | number;
  staging_notes: string | null;
  last_reflected_at: Date | null;
  updated_at: Date;
  max_chars: number;
}

interface VersionRow {
  id: string;
  document_id: string;
  version_number: number;
  status: "active" | "superseded";
  source: RoleMemoryVersionSource;
  content_markdown: string;
  content_hash: string;
  char_count: number;
  change_reason: string;
  source_from_message_index: string | number | null;
  source_to_message_index: string | number | null;
  evidence_message_indexes: Array<string | number> | null;
  reflection_job_id: string | null;
  created_by: string;
  created_at: Date;
}

interface JobRow {
  id: string;
  workflow_id: string;
  document_id: string;
  scope_type: RoleMemoryScopeType;
  chat_id: string | null;
  chat_display_name: string | null;
  trigger_kind: RoleMemoryTriggerKind;
  status: RoleMemoryJobStatus;
  rejection_code: string | null;
  from_message_index: string | number;
  to_message_index: string | number;
  input_message_count: number;
  result_version_id: string | null;
  change_reason: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  duration_ms: number | null;
  attempt_count: number;
  error_code: string | null;
  error_summary: string | null;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
}

function toNum(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return typeof value === "number" ? value : Number(value);
}

function toNullableNum(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  return typeof value === "number" ? value : Number(value);
}

function defaultSettings(workflowId: string): RoleMemorySettingsRecord {
  return {
    workflowId,
    enabled: DEFAULT_ROLE_MEMORY_SETTINGS.enabled,
    reflectionRouteId: DEFAULT_ROLE_MEMORY_SETTINGS.reflectionRouteId,
    botMemoryEnabled: DEFAULT_ROLE_MEMORY_SETTINGS.botMemoryEnabled,
    chatMemoryEnabled: DEFAULT_ROLE_MEMORY_SETTINGS.chatMemoryEnabled,
    idleThresholdMinutes: DEFAULT_ROLE_MEMORY_SETTINGS.idleThresholdMinutes,
    minDeltaMessages: DEFAULT_ROLE_MEMORY_SETTINGS.minDeltaMessages,
    maxBatchMessages: DEFAULT_ROLE_MEMORY_SETTINGS.maxBatchMessages,
    chatMaxChars: DEFAULT_ROLE_MEMORY_SETTINGS.chatMaxChars,
    botMaxChars: DEFAULT_ROLE_MEMORY_SETTINGS.botMaxChars,
    dailyBotReflectionHour: DEFAULT_ROLE_MEMORY_SETTINGS.dailyBotReflectionHour,
    authorizedChatIds: [],
    version: 0,
    createdAt: null,
    updatedAt: null,
  };
}

function mapSettings(row: SettingsRow): RoleMemorySettingsRecord {
  return {
    workflowId: row.workflow_id,
    enabled: row.enabled,
    reflectionRouteId: row.reflection_route_id,
    botMemoryEnabled: row.bot_memory_enabled,
    chatMemoryEnabled: row.chat_memory_enabled,
    idleThresholdMinutes: row.idle_threshold_minutes,
    minDeltaMessages: row.min_delta_messages,
    maxBatchMessages: row.max_batch_messages,
    chatMaxChars: row.chat_max_chars,
    botMaxChars: row.bot_max_chars,
    dailyBotReflectionHour: row.daily_bot_reflection_hour,
    authorizedChatIds: row.authorized_chat_ids ?? [],
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapDocumentSummary(row: DocumentRow): RoleMemoryDocumentSummary {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    scopeType: row.scope_type,
    chatId: row.chat_id,
    chatType: row.chat_type ?? null,
    chatDisplayName: row.chat_display_name,
    providerChatId: row.provider_chat_id,
    slotType: row.slot_type,
    slotKey: row.slot_key,
    activeVersionId: row.active_version_id,
    activeVersionNumber: row.active_version_number,
    contentHash: row.content_hash,
    charCount: row.char_count,
    maxChars: row.max_chars,
    lastReflectedMessageIndex: toNum(row.last_reflected_message_index),
    hasStagingNotes:
      row.staging_notes !== null && row.staging_notes.trim().length > 0,
    lastReflectedAt: row.last_reflected_at?.toISOString() ?? null,
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapDocument(row: DocumentRow): RoleMemoryDocumentRecord {
  return {
    ...mapDocumentSummary(row),
    contentMarkdown: row.content_markdown,
    stagingNotes: row.staging_notes,
  };
}

function mapVersion(row: VersionRow): RoleMemoryVersionRecord {
  return {
    id: row.id,
    documentId: row.document_id,
    versionNumber: row.version_number,
    status: row.status,
    source: row.source,
    contentMarkdown: row.content_markdown,
    contentHash: row.content_hash,
    charCount: row.char_count,
    changeReason: row.change_reason,
    sourceFromMessageIndex: toNullableNum(row.source_from_message_index),
    sourceToMessageIndex: toNullableNum(row.source_to_message_index),
    evidenceMessageIndexes: (row.evidence_message_indexes ?? []).map(toNum),
    reflectionJobId: row.reflection_job_id,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

function mapJob(row: JobRow): RoleMemoryReflectionJobRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    documentId: row.document_id,
    scopeType: row.scope_type,
    chatId: row.chat_id,
    chatDisplayName: row.chat_display_name,
    triggerKind: row.trigger_kind,
    status: row.status,
    rejectionCode: row.rejection_code,
    fromMessageIndex: toNum(row.from_message_index),
    toMessageIndex: toNum(row.to_message_index),
    inputMessageCount: row.input_message_count,
    resultVersionId: row.result_version_id,
    changeReason: row.change_reason,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    durationMs: row.duration_ms,
    attemptCount: row.attempt_count,
    errorCode: row.error_code,
    errorSummary: row.error_summary,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}

export interface SaveRoleMemorySettingsInput {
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
  expectedVersion: number;
}

export interface ApplyMemoryVersionInput {
  documentId: string;
  source: RoleMemoryVersionSource;
  contentMarkdown: string;
  changeReason: string;
  createdBy: string;
  expectedVersionNumber?: number;
  rollbackVersionId?: string;
  member?: {
    requestId: string;
    requestHash: string;
    added?: {
      line: string;
      owner: string;
      evidence: number;
      memberLocked?: boolean;
    };
    removedHash?: string;
  };
  sourceFromMessageIndex?: number | null;
  sourceToMessageIndex?: number | null;
  evidenceMessageIndexes?: readonly number[];
  reflectionJobId?: string | null;
  advanceCursorTo?: number | null;
  clearStagingNotes?: boolean;
  markReflectedAt?: boolean;
}

export interface RoleMemoryRepository extends RoleMemoryPromptReader {
  workflowExists(workflowId: string): Promise<boolean>;
  getSettings(workflowId: string): Promise<RoleMemorySettingsRecord>;
  saveSettings(
    input: SaveRoleMemorySettingsInput,
  ): Promise<RoleMemorySettingsRecord>;
  ensureDocument(input: {
    workflowId: string;
    scopeType: RoleMemoryScopeType;
    chatId: string | null;
  }): Promise<RoleMemoryDocumentRecord>;
  getDocumentById(documentId: string): Promise<RoleMemoryDocumentRecord | null>;
  listDocumentsForWorkflow(
    workflowId: string,
  ): Promise<RoleMemoryDocumentRecord[]>;
  listVersions(
    documentId: string,
    limit?: number,
  ): Promise<RoleMemoryVersionRecord[]>;
  getVersion(
    documentId: string,
    versionId: string,
  ): Promise<RoleMemoryVersionRecord | null>;
  applyNewVersion(input: ApplyMemoryVersionInput): Promise<{
    document: RoleMemoryDocumentRecord;
    version: RoleMemoryVersionRecord;
  }>;
  advanceCursorWithoutChange(input: {
    documentId: string;
    toMessageIndex: number | null;
    clearStagingNotes?: boolean;
  }): Promise<void>;
  saveStagingNotes(input: {
    documentId: string;
    stagingNotes: string;
    toMessageIndex: number;
  }): Promise<void>;
  findDueChatReflections(now: Date): Promise<DueChatReflectionCandidate[]>;
  findDueBotReflections(now: Date, localHour: number): Promise<string[]>;
  loadChatDeltaMessages(
    chatId: string,
    afterMessageIndex: number,
    limit: number,
  ): Promise<ReflectionInputMessage[]>;
  loadChatParticipantIdentities(
    chatId: string,
  ): Promise<ReflectionParticipantIdentity[]>;
  loadRecentChatMemoryChanges(
    workflowId: string,
    sinceHours: number,
  ): Promise<RecentChatMemoryChange[]>;
  loadCrossChatRedactionCatalog(
    workflowId: string,
  ): Promise<CrossChatRedactionCatalog>;
  getLastRejectedBotReflectionHint(workflowId: string): Promise<string | null>;
  claimReflectionJob(input: {
    workflowId: string;
    documentId: string;
    scopeType: RoleMemoryScopeType;
    chatId: string | null;
    triggerKind: RoleMemoryTriggerKind;
    fromMessageIndex: number;
    toMessageIndex: number;
    inputMessageCount: number;
    leaseOwner: string;
    leaseMs: number;
  }): Promise<string | null>;
  finishReflectionJob(input: {
    jobId: string;
    status: Exclude<RoleMemoryJobStatus, "queued" | "running">;
    rejectionCode?: string | null;
    toMessageIndex?: number;
    inputMessageCount?: number;
    resultVersionId?: string | null;
    changeReason?: string | null;
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
    durationMs?: number | null;
    errorCode?: string | null;
    errorSummary?: string | null;
  }): Promise<void>;
  listReflectionJobs(
    workflowId: string,
    limit?: number,
  ): Promise<RoleMemoryReflectionJobRecord[]>;
  close(): Promise<void>;
}

const documentSelect = `
  SELECT
    d.id, d.workflow_id, d.scope_type, d.chat_id,
    c.type AS chat_type,
    ${chatDisplayNameSql("c")} AS chat_display_name, c.provider_chat_id,
    d.slot_type, d.slot_key, d.active_version_id, d.active_version_number,
    d.content_markdown, d.content_hash, d.char_count,
    d.last_reflected_message_index, d.staging_notes, d.last_reflected_at, d.updated_at,
    CASE
      WHEN d.scope_type = 'bot' THEN COALESCE(s.bot_max_chars, 800)
      ELSE COALESCE(s.chat_max_chars, 2000)
    END AS max_chars
  FROM role_memory_documents d
  LEFT JOIN chats c ON c.id = d.chat_id
  LEFT JOIN role_memory_settings s ON s.workflow_id = d.workflow_id
`;

export class PostgresRoleMemoryRepository implements RoleMemoryRepository {
  constructor(readonly pool: Pool) {}

  async close(): Promise<void> {
    await this.pool.end();
  }

  async workflowExists(workflowId: string): Promise<boolean> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT id FROM workflows WHERE id = $1 AND deleted_at IS NULL`,
      [workflowId],
    );
    return result.rows.length > 0;
  }

  async getSettings(workflowId: string): Promise<RoleMemorySettingsRecord> {
    const result = await this.pool.query<SettingsRow>(
      `SELECT * FROM role_memory_settings WHERE workflow_id = $1`,
      [workflowId],
    );
    const row = result.rows[0];
    const settings = row ? mapSettings(row) : defaultSettings(workflowId);
    const policyCheck = await this.pool.query<{ has_policies: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM workflow_interaction_policies
         WHERE workflow_id = $1 AND capability = 'role-memory'
       ) AS has_policies`,
      [workflowId],
    );
    if (policyCheck.rows[0]?.has_policies) {
      const effectiveChats = await this.pool.query<{ id: string }>(
        `SELECT c.id
         FROM chats c
         WHERE c.enabled = TRUE
           AND c.deleted_at IS NULL
           AND COALESCE(
             (SELECT wip.enabled FROM workflow_interaction_policies wip
              WHERE wip.workflow_id = $1 AND wip.capability = 'role-memory'
                AND wip.chat_scope = 'chat' AND wip.chat_id = c.id LIMIT 1),
             (SELECT wip.enabled FROM workflow_interaction_policies wip
              WHERE wip.workflow_id = $1 AND wip.capability = 'role-memory'
                AND wip.chat_scope = c.type AND c.type IN ('group', 'direct') LIMIT 1),
             (SELECT wip.enabled FROM workflow_interaction_policies wip
              WHERE wip.workflow_id = $1 AND wip.capability = 'role-memory'
                AND wip.chat_scope = 'all' LIMIT 1),
             FALSE
           ) = TRUE
         ORDER BY c.updated_at DESC, c.id`,
        [workflowId],
      );
      return {
        ...settings,
        authorizedChatIds: effectiveChats.rows.map((item) => item.id),
      };
    }
    return settings;
  }

  async saveSettings(
    input: SaveRoleMemorySettingsInput,
  ): Promise<RoleMemorySettingsRecord> {
    const uniqueChats = [...new Set(input.authorizedChatIds)];
    if (input.expectedVersion === 0) {
      const inserted = await this.pool.query<SettingsRow>(
        `INSERT INTO role_memory_settings (
           workflow_id, enabled, reflection_route_id, bot_memory_enabled,
           chat_memory_enabled, idle_threshold_minutes, min_delta_messages,
           max_batch_messages, chat_max_chars, bot_max_chars,
           daily_bot_reflection_hour, authorized_chat_ids, version
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::uuid[],1)
         ON CONFLICT (workflow_id) DO NOTHING
         RETURNING *`,
        [
          input.workflowId,
          input.enabled,
          input.reflectionRouteId,
          input.botMemoryEnabled,
          input.chatMemoryEnabled,
          input.idleThresholdMinutes,
          input.minDeltaMessages,
          input.maxBatchMessages,
          input.chatMaxChars,
          input.botMaxChars,
          input.dailyBotReflectionHour,
          uniqueChats,
        ],
      );
      if (inserted.rows[0]) return mapSettings(inserted.rows[0]);
      throw new RoleMemoryError(
        "ROLE_MEMORY_SETTINGS_CONFLICT",
        "角色记忆配置已被其他操作修改，请刷新后重试。",
        409,
      );
    }

    const updated = await this.pool.query<SettingsRow>(
      `UPDATE role_memory_settings SET
         enabled = $2,
         reflection_route_id = $3,
         bot_memory_enabled = $4,
         chat_memory_enabled = $5,
         idle_threshold_minutes = $6,
         min_delta_messages = $7,
         max_batch_messages = $8,
         chat_max_chars = $9,
         bot_max_chars = $10,
         daily_bot_reflection_hour = $11,
         authorized_chat_ids = $12::uuid[],
         version = version + 1,
         updated_at = NOW()
       WHERE workflow_id = $1 AND version = $13
       RETURNING *`,
      [
        input.workflowId,
        input.enabled,
        input.reflectionRouteId,
        input.botMemoryEnabled,
        input.chatMemoryEnabled,
        input.idleThresholdMinutes,
        input.minDeltaMessages,
        input.maxBatchMessages,
        input.chatMaxChars,
        input.botMaxChars,
        input.dailyBotReflectionHour,
        uniqueChats,
        input.expectedVersion,
      ],
    );
    if (updated.rows[0]) return mapSettings(updated.rows[0]);
    throw new RoleMemoryError(
      "ROLE_MEMORY_SETTINGS_CONFLICT",
      "角色记忆配置已被其他操作修改，请刷新后重试。",
      409,
    );
  }

  async ensureDocument(input: {
    workflowId: string;
    scopeType: RoleMemoryScopeType;
    chatId: string | null;
  }): Promise<RoleMemoryDocumentRecord> {
    const slotKey =
      input.scopeType === "bot" ? BOT_MEMORY_SLOT_KEY : CHAT_MEMORY_SLOT_KEY;
    await this.pool.query(
      `INSERT INTO role_memory_documents (
         id, workflow_id, scope_type, chat_id, slot_type, slot_key,
         last_reflected_message_index
       )
       VALUES (
         $1, $2, $3, $4, 'markdown_block', $5,
         CASE
           WHEN $3 = 'chat' AND $4::uuid IS NOT NULL THEN
             COALESCE((SELECT MAX(message_index) FROM messages WHERE chat_id = $4::uuid), 0)
           ELSE 0
         END
       )
       ON CONFLICT (
         workflow_id,
         scope_type,
         COALESCE(chat_id, '00000000-0000-0000-0000-000000000000'::uuid),
         slot_key
       ) DO NOTHING`,
      [randomUUID(), input.workflowId, input.scopeType, input.chatId, slotKey],
    );
    const result = await this.pool.query<DocumentRow>(
      `${documentSelect}
       WHERE d.workflow_id = $1 AND d.scope_type = $2
         AND d.slot_key = $3
         AND (($4::uuid IS NULL AND d.chat_id IS NULL) OR d.chat_id = $4::uuid)`,
      [input.workflowId, input.scopeType, slotKey, input.chatId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_DOCUMENT_NOT_FOUND",
        "无法初始化角色记忆文档。",
        404,
      );
    }
    return mapDocument(row);
  }

  async getDocumentById(
    documentId: string,
  ): Promise<RoleMemoryDocumentRecord | null> {
    const result = await this.pool.query<DocumentRow>(
      `${documentSelect} WHERE d.id = $1`,
      [documentId],
    );
    return result.rows[0] ? mapDocument(result.rows[0]) : null;
  }

  async listDocumentsForWorkflow(
    workflowId: string,
  ): Promise<RoleMemoryDocumentRecord[]> {
    const settings = await this.getSettings(workflowId);
    if (settings.botMemoryEnabled) {
      await this.ensureDocument({
        workflowId,
        scopeType: "bot",
        chatId: null,
      });
    }
    if (settings.chatMemoryEnabled) {
      for (const chatId of settings.authorizedChatIds) {
        const chatOk = await this.pool.query<{ id: string }>(
          `SELECT id FROM chats WHERE id = $1 AND deleted_at IS NULL`,
          [chatId],
        );
        if (chatOk.rows.length > 0) {
          await this.ensureDocument({
            workflowId,
            scopeType: "chat",
            chatId,
          });
        }
      }
    }
    const result = await this.pool.query<DocumentRow>(
      `${documentSelect}
       WHERE d.workflow_id = $1 AND d.slot_type = 'markdown_block'
       ORDER BY (d.scope_type = 'bot') DESC, COALESCE(${chatDisplayNameSql("c")}, c.provider_chat_id, '') ASC`,
      [workflowId],
    );
    return result.rows.map(mapDocument);
  }

  async listVersions(
    documentId: string,
    limit = 30,
  ): Promise<RoleMemoryVersionRecord[]> {
    const result = await this.pool.query<VersionRow>(
      `SELECT * FROM role_memory_document_versions
       WHERE document_id = $1
       ORDER BY version_number DESC
       LIMIT $2`,
      [documentId, limit],
    );
    return result.rows.map(mapVersion);
  }

  async getVersion(
    documentId: string,
    versionId: string,
  ): Promise<RoleMemoryVersionRecord | null> {
    const result = await this.pool.query<VersionRow>(
      `SELECT * FROM role_memory_document_versions
       WHERE document_id = $1 AND id = $2`,
      [documentId, versionId],
    );
    return result.rows[0] ? mapVersion(result.rows[0]) : null;
  }

  async applyNewVersion(input: ApplyMemoryVersionInput): Promise<{
    document: RoleMemoryDocumentRecord;
    version: RoleMemoryVersionRecord;
  }> {
    return this.withTransaction((client) =>
      this.applyVersionInTransaction(client, input),
    );
  }

  async applyVersionInTransaction(
    client: PoolClient,
    input: ApplyMemoryVersionInput,
  ) {
    const normalized = normalizeMemoryMarkdown(input.contentMarkdown);
    const contentHash = hashMemoryMarkdown(normalized);
    const charCount = normalized.length;

    const currentRes = await client.query<{
      id: string;
      active_version_id: string | null;
      active_version_number: number;
      last_reflected_message_index: string | number;
    }>(
      `SELECT id, active_version_id, active_version_number, last_reflected_message_index
         FROM role_memory_documents WHERE id = $1 FOR UPDATE`,
      [input.documentId],
    );
    const current = currentRes.rows[0];
    if (!current) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_DOCUMENT_NOT_FOUND",
        "角色记忆文档不存在。",
        404,
      );
    }
    if (
      input.expectedVersionNumber !== undefined &&
      current.active_version_number !== input.expectedVersionNumber
    ) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_VERSION_CONFLICT",
        "该记忆文档已被其他操作更新，请刷新后重试。",
        409,
      );
    }

    // An administrator rollback restores the target's bindings. A copied
    // label in arbitrary Markdown cannot create a binding.
    const baseId = input.rollbackVersionId ?? current.active_version_id;
    const previous = baseId
      ? ((
          await client.query<{ member_entries: MemberBindings }>(
            "SELECT member_entries FROM role_memory_document_versions WHERE document_id=$1 AND id=$2",
            [input.documentId, baseId],
          )
        ).rows[0]?.member_entries ?? {})
      : {};
    const bindings = retainedBindings(normalized, previous);
    if (input.source === "reflection") {
      const hashes = personalLines(normalized).map((entry) =>
        sha256(entry.line),
      );
      const resurrected =
        hashes.length &&
        (
          await client.query(
            `SELECT 1 FROM role_memory_document_versions WHERE document_id=$1
             AND source='member' AND source_to_message_index > $2
             AND removed_entry_hash = ANY($3::text[]) LIMIT 1`,
            [input.documentId, current.last_reflected_message_index, hashes],
          )
        ).rowCount;
      if (resurrected) {
        throw new RoleMemoryError(
          "ROLE_MEMORY_MEMBER_PROTECTED",
          "反思不能恢复本批已由本人移除或更正的条目。",
          409,
        );
      }
    }
    const added = input.member?.added;
    if (added)
      bindings[sha256(added.line)] = {
        owner: added.owner,
        evidence: added.evidence,
        ...(added.memberLocked ? { memberLocked: true } : {}),
      };
    const nextVersionNumber = current.active_version_number + 1;
    const versionId = randomUUID();

    await client.query(
      `UPDATE role_memory_document_versions
         SET status = 'superseded'
         WHERE document_id = $1 AND status = 'active'`,
      [input.documentId],
    );

    const insertedVersion = await client.query<VersionRow>(
      `INSERT INTO role_memory_document_versions (
           id, document_id, version_number, status, source,
           content_markdown, content_hash, char_count, change_reason,
           source_from_message_index, source_to_message_index,
           evidence_message_indexes, reflection_job_id, created_by,
           member_entries,member_request_id,member_request_hash,removed_entry_hash
         )
         VALUES ($1,$2,$3,'active',$4,$5,$6,$7,$8,$9,$10,$11::bigint[],$12,$13,$14,$15,$16,$17)
         RETURNING *`,
      [
        versionId,
        input.documentId,
        nextVersionNumber,
        input.source,
        normalized,
        contentHash,
        charCount,
        input.changeReason.slice(0, 300),
        input.sourceFromMessageIndex ?? null,
        input.sourceToMessageIndex ?? null,
        input.evidenceMessageIndexes ?? [],
        input.reflectionJobId ?? null,
        input.createdBy,
        bindings,
        input.member?.requestId ?? null,
        input.member?.requestHash ?? null,
        input.member?.removedHash ?? null,
      ],
    );

    const currentCursor = toNum(current.last_reflected_message_index);
    const nextCursor =
      input.advanceCursorTo !== undefined && input.advanceCursorTo !== null
        ? Math.max(currentCursor, input.advanceCursorTo)
        : currentCursor;

    await client.query(
      `UPDATE role_memory_documents SET
           active_version_id = $2,
           active_version_number = $3,
           content_markdown = $4,
           content_hash = $5,
           char_count = $6,
           last_reflected_message_index = $7,
           staging_notes = CASE WHEN $8::boolean THEN NULL ELSE staging_notes END,
           last_reflected_at = CASE WHEN $9::boolean THEN NOW() ELSE last_reflected_at END,
           updated_at = NOW()
         WHERE id = $1`,
      [
        input.documentId,
        versionId,
        nextVersionNumber,
        normalized,
        contentHash,
        charCount,
        nextCursor,
        Boolean(input.clearStagingNotes),
        Boolean(input.markReflectedAt),
      ],
    );

    const docRes = await client.query<DocumentRow>(
      `${documentSelect} WHERE d.id = $1`,
      [input.documentId],
    );
    return {
      document: mapDocument(docRes.rows[0]!),
      version: mapVersion(insertedVersion.rows[0]!),
    };
  }

  async advanceCursorWithoutChange(input: {
    documentId: string;
    toMessageIndex: number | null;
    clearStagingNotes?: boolean;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE role_memory_documents SET
         last_reflected_message_index = CASE
           WHEN $2::bigint IS NOT NULL THEN GREATEST(last_reflected_message_index, $2::bigint)
           ELSE last_reflected_message_index
         END,
         staging_notes = CASE WHEN $3::boolean THEN NULL ELSE staging_notes END,
         last_reflected_at = NOW(),
         updated_at = NOW()
       WHERE id = $1`,
      [
        input.documentId,
        input.toMessageIndex,
        Boolean(input.clearStagingNotes),
      ],
    );
  }

  async saveStagingNotes(input: {
    documentId: string;
    stagingNotes: string;
    toMessageIndex: number;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE role_memory_documents SET
         staging_notes = $2,
         last_reflected_message_index = GREATEST(last_reflected_message_index, $3::bigint),
         updated_at = NOW()
       WHERE id = $1`,
      [input.documentId, input.stagingNotes, input.toMessageIndex],
    );
  }

  async readPromptProjection(
    workflowId: string,
    providerChatId: string,
  ): Promise<RoleMemoryPromptProjection | null> {
    const result = await this.pool.query<{
      bot_doc_id: string | null;
      bot_version: number | null;
      bot_hash: string | null;
      bot_chars: number | null;
      bot_markdown: string | null;
      chat_doc_id: string | null;
      chat_version: number | null;
      chat_hash: string | null;
      chat_chars: number | null;
      chat_markdown: string | null;
    }>(
      `SELECT
         CASE WHEN s.bot_memory_enabled AND bd.char_count > 0 THEN bd.id END AS bot_doc_id,
         CASE WHEN s.bot_memory_enabled AND bd.char_count > 0 THEN bd.active_version_number END AS bot_version,
         CASE WHEN s.bot_memory_enabled AND bd.char_count > 0 THEN bd.content_hash END AS bot_hash,
         CASE WHEN s.bot_memory_enabled AND bd.char_count > 0 THEN bd.char_count END AS bot_chars,
         CASE WHEN s.bot_memory_enabled AND bd.char_count > 0 THEN bd.content_markdown END AS bot_markdown,
         CASE WHEN s.chat_memory_enabled AND cd.char_count > 0 THEN cd.id END AS chat_doc_id,
         CASE WHEN s.chat_memory_enabled AND cd.char_count > 0 THEN cd.active_version_number END AS chat_version,
         CASE WHEN s.chat_memory_enabled AND cd.char_count > 0 THEN cd.content_hash END AS chat_hash,
         CASE WHEN s.chat_memory_enabled AND cd.char_count > 0 THEN cd.char_count END AS chat_chars,
         CASE WHEN s.chat_memory_enabled AND cd.char_count > 0 THEN cd.content_markdown END AS chat_markdown
       FROM role_memory_settings s
       JOIN workflows w ON w.id = s.workflow_id AND w.deleted_at IS NULL
       JOIN chats c ON c.provider_chat_id = $2 AND c.enabled = TRUE AND c.deleted_at IS NULL
       LEFT JOIN role_memory_documents bd
         ON bd.workflow_id = s.workflow_id AND bd.scope_type = 'bot'
         AND bd.chat_id IS NULL AND bd.slot_key = $3
       LEFT JOIN role_memory_documents cd
         ON cd.workflow_id = s.workflow_id AND cd.scope_type = 'chat'
         AND cd.chat_id = c.id AND cd.slot_key = $4
       WHERE s.workflow_id = $1
         AND s.enabled = TRUE
         AND (
           CASE
             WHEN EXISTS (
               SELECT 1 FROM workflow_interaction_policies wip
               WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
             ) THEN COALESCE(
               (SELECT wip.enabled FROM workflow_interaction_policies wip
                WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
                  AND wip.chat_scope = 'chat' AND wip.chat_id = c.id LIMIT 1),
               (SELECT wip.enabled FROM workflow_interaction_policies wip
                WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
                  AND wip.chat_scope = 'all' LIMIT 1),
               FALSE
             )
             ELSE c.id = ANY(s.authorized_chat_ids)
           END
         )`,
      [workflowId, providerChatId, BOT_MEMORY_SLOT_KEY, CHAT_MEMORY_SLOT_KEY],
    );
    const row = result.rows[0];
    if (!row) return null;
    const botMemory =
      row.bot_doc_id && row.bot_markdown
        ? {
            documentId: row.bot_doc_id,
            versionNumber: row.bot_version ?? 0,
            contentHash: row.bot_hash ?? "",
            charCount: row.bot_chars ?? row.bot_markdown.length,
            contentMarkdown: row.bot_markdown,
          }
        : null;
    const chatMemory =
      row.chat_doc_id && row.chat_markdown
        ? {
            documentId: row.chat_doc_id,
            versionNumber: row.chat_version ?? 0,
            contentHash: row.chat_hash ?? "",
            charCount: row.chat_chars ?? row.chat_markdown.length,
            contentMarkdown: row.chat_markdown,
          }
        : null;
    if (botMemory === null && chatMemory === null) return null;
    return { botMemory, chatMemory };
  }

  async findDueChatReflections(
    now: Date,
  ): Promise<DueChatReflectionCandidate[]> {
    const result = await this.pool.query<{
      workflow_id: string;
      chat_id: string;
      trigger_kind: "idle" | "burst_stage";
    }>(
      `WITH scope_pairs AS (
         SELECT
           s.workflow_id,
           c.id AS chat_id,
           d.id AS document_id,
           s.idle_threshold_minutes,
           s.min_delta_messages,
           s.max_batch_messages,
           COALESCE(d.last_reflected_message_index, 0) AS cursor_idx,
           (d.staging_notes IS NOT NULL AND LENGTH(TRIM(d.staging_notes)) > 0) AS has_staging
         FROM role_memory_settings s
         JOIN workflows w ON w.id = s.workflow_id AND w.deleted_at IS NULL AND w.status = 'active'
         JOIN chats c ON c.enabled = TRUE AND c.deleted_at IS NULL
           AND (
             CASE
               WHEN EXISTS (
                 SELECT 1 FROM workflow_interaction_policies wip
                 WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
               ) THEN COALESCE(
                 (SELECT wip.enabled FROM workflow_interaction_policies wip
                  WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
                    AND wip.chat_scope = 'chat' AND wip.chat_id = c.id LIMIT 1),
                 (SELECT wip.enabled FROM workflow_interaction_policies wip
                  WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
                    AND wip.chat_scope = 'all' LIMIT 1),
                 FALSE
               )
               ELSE c.id = ANY(s.authorized_chat_ids)
             END
           )
         LEFT JOIN role_memory_documents d
           ON d.workflow_id = s.workflow_id
           AND d.scope_type = 'chat'
           AND d.chat_id = c.id
           AND d.slot_key = $2
         WHERE s.enabled = TRUE
           AND s.chat_memory_enabled = TRUE
           AND s.reflection_route_id IS NOT NULL
           AND (
             d.id IS NULL
             OR NOT EXISTS (
               SELECT 1
               FROM role_memory_reflection_jobs j
               WHERE j.document_id = d.id
                 AND j.status IN ('rejected', 'failed')
                 AND j.completed_at > $1::timestamptz - (GREATEST(s.idle_threshold_minutes, 30) * interval '1 minute')
             )
           )
       ),
       stats AS (
         SELECT
           p.workflow_id,
           p.chat_id,
           p.idle_threshold_minutes,
           p.min_delta_messages,
           p.max_batch_messages,
           p.has_staging,
           COUNT(m.id)::int AS delta_count,
           MAX(m.sent_at) AS last_sent_at
         FROM scope_pairs p
         LEFT JOIN messages m
           ON m.chat_id = p.chat_id
           AND m.message_index > p.cursor_idx
           AND m.content_redacted_at IS NULL
           AND m.revision_state = 'active'
         GROUP BY 1,2,3,4,5,6
       )
       SELECT
         workflow_id,
         chat_id,
         CASE
           WHEN (delta_count >= min_delta_messages OR has_staging)
                AND (last_sent_at IS NULL OR last_sent_at <= $1::timestamptz - (idle_threshold_minutes * interval '1 minute'))
             THEN 'idle'
           WHEN delta_count >= max_batch_messages
             THEN 'burst_stage'
           ELSE NULL
         END AS trigger_kind
       FROM stats
       WHERE (
         (delta_count >= min_delta_messages OR has_staging)
         AND (last_sent_at IS NULL OR last_sent_at <= $1::timestamptz - (idle_threshold_minutes * interval '1 minute'))
       ) OR delta_count >= max_batch_messages`,
      [now.toISOString(), CHAT_MEMORY_SLOT_KEY],
    );
    return result.rows.map((row) => ({
      workflowId: row.workflow_id,
      chatId: row.chat_id,
      triggerKind: row.trigger_kind,
    }));
  }

  async findDueBotReflections(now: Date, localHour: number): Promise<string[]> {
    const result = await this.pool.query<{ workflow_id: string }>(
      `SELECT s.workflow_id
       FROM role_memory_settings s
       JOIN workflows w ON w.id = s.workflow_id AND w.deleted_at IS NULL AND w.status = 'active'
       LEFT JOIN role_memory_documents d
         ON d.workflow_id = s.workflow_id
         AND d.scope_type = 'bot'
         AND d.chat_id IS NULL
         AND d.slot_key = $3
       WHERE s.enabled = TRUE
         AND s.bot_memory_enabled = TRUE
         AND s.reflection_route_id IS NOT NULL
         AND s.daily_bot_reflection_hour = $2
         AND (d.last_reflected_at IS NULL OR d.last_reflected_at <= $1::timestamptz - interval '12 hours')
         AND EXISTS (
           SELECT 1
           FROM role_memory_documents cd
           JOIN role_memory_document_versions v ON v.document_id = cd.id
           WHERE cd.workflow_id = s.workflow_id
             AND cd.scope_type = 'chat'
             AND v.created_at >= $1::timestamptz - interval '24 hours'
         )`,
      [now.toISOString(), localHour, BOT_MEMORY_SLOT_KEY],
    );
    return result.rows.map((row) => row.workflow_id);
  }

  async loadChatDeltaMessages(
    chatId: string,
    afterMessageIndex: number,
    limit: number,
  ): Promise<ReflectionInputMessage[]> {
    const result = await this.pool.query<{
      message_index: string | number;
      sent_at: Date;
      sender_id: string | null;
      sender_real_name: string | null;
      sender_nickname: string | null;
      is_from_me: boolean;
      bot_workflow_id: string | null;
      bot_nickname: string | null;
      body: string | null;
      voice_transcript: string | null;
      image_summary: string | null;
    }>(
      `SELECT
         m.message_index,
         m.sent_at,
         m.sender_id,
         p.real_name AS sender_real_name,
         p.nickname AS sender_nickname,
         m.is_from_me,
         ba.workflow_id AS bot_workflow_id,
         ba.nickname AS bot_nickname,
         m.body,
         (
           SELECT t.text
           FROM message_audio_transcripts t
           WHERE t.message_id = m.id
             AND t.status = 'succeeded'
             AND t.text_kind = 'polished'
           ORDER BY t.completed_at DESC NULLS LAST
           LIMIT 1
         ) AS voice_transcript,
         (
           SELECT isum.summary
           FROM message_image_summaries isum
           WHERE isum.message_id = m.id
             AND isum.status = 'succeeded'
           ORDER BY isum.generated_at DESC NULLS LAST
           LIMIT 1
         ) AS image_summary
       FROM messages m
       JOIN chats c ON c.id = m.chat_id AND c.enabled = TRUE AND c.deleted_at IS NULL
       LEFT JOIN message_bot_attributions ba ON ba.message_id = m.id
       LEFT JOIN chat_participant_identities p
         ON p.chat_id = m.chat_id AND p.sender_id = m.sender_id
       WHERE m.chat_id = $1
         AND m.message_index > $2::bigint
         AND m.content_redacted_at IS NULL
         AND m.revision_state = 'active'
       ORDER BY m.message_index ASC
       LIMIT $3`,
      [chatId, afterMessageIndex, limit],
    );
    return result.rows
      .map((row) => ({
        messageIndex: toNum(row.message_index),
        sentAt: row.sent_at.toISOString(),
        senderId: row.sender_id,
        senderRealName: row.sender_real_name,
        senderNickname: row.sender_nickname,
        isFromMe: row.is_from_me,
        botWorkflowId: row.bot_workflow_id,
        botNickname: row.bot_nickname,
        body: row.body,
        voiceTranscript: row.voice_transcript,
        imageSummary: row.image_summary,
      }))
      .filter(
        (msg) =>
          (msg.body && msg.body.trim().length > 0) ||
          (msg.voiceTranscript && msg.voiceTranscript.trim().length > 0) ||
          (msg.imageSummary && msg.imageSummary.trim().length > 0),
      );
  }

  async loadChatParticipantIdentities(
    chatId: string,
  ): Promise<ReflectionParticipantIdentity[]> {
    const result = await this.pool.query<{
      sender_id: string;
      real_name: string | null;
      nickname: string | null;
    }>(
      `SELECT sender_id, real_name, nickname
       FROM chat_participant_identities
       WHERE chat_id = $1
       ORDER BY sender_id ASC`,
      [chatId],
    );
    return result.rows.map((row) => ({
      senderId: row.sender_id,
      realName: row.real_name,
      nickname: row.nickname,
    }));
  }

  async loadRecentChatMemoryChanges(
    workflowId: string,
    sinceHours: number,
  ): Promise<RecentChatMemoryChange[]> {
    const result = await this.pool.query<{
      chat_id: string;
      version_number: number;
      change_reason: string;
      char_count: number;
      created_at: Date;
    }>(
      `SELECT
         d.chat_id,
         v.version_number,
         v.change_reason,
         v.char_count,
         v.created_at
       FROM role_memory_documents d
       JOIN role_memory_document_versions v ON v.document_id = d.id
       WHERE d.workflow_id = $1
         AND d.scope_type = 'chat'
         AND d.chat_id IS NOT NULL
         AND v.created_at >= NOW() - ($2::int * interval '1 hour')
       ORDER BY v.created_at DESC
       LIMIT 30`,
      [workflowId, sinceHours],
    );
    return result.rows.map((row) => ({
      chatId: row.chat_id,
      versionNumber: row.version_number,
      changeReason: row.change_reason,
      charCount: row.char_count,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async loadCrossChatRedactionCatalog(
    workflowId: string,
  ): Promise<CrossChatRedactionCatalog> {
    const [chatsRes, participantsRes, botRes] = await Promise.all([
      this.pool.query<{ display_name: string | null }>(
        `SELECT DISTINCT c.display_name
         FROM chats c
         WHERE c.deleted_at IS NULL
           AND c.display_name IS NOT NULL
           AND LENGTH(BTRIM(c.display_name)) >= 2`,
      ),
      this.pool.query<{
        real_name: string | null;
        nickname: string | null;
      }>(
        `SELECT DISTINCT p.real_name, p.nickname
         FROM chat_participant_identities p
         JOIN chats c ON c.id = p.chat_id AND c.deleted_at IS NULL`,
      ),
      this.pool.query<{ nickname: string; first_nickname: string }>(
        `SELECT nickname, first_nickname
         FROM workflow_bot_identities
         WHERE workflow_id = $1`,
        [workflowId],
      ),
    ]);

    const chatNames: string[] = [];
    for (const row of chatsRes.rows) {
      if (row.display_name) chatNames.push(row.display_name);
    }
    const participantNames: string[] = [];
    for (const row of participantsRes.rows) {
      if (row.real_name) participantNames.push(row.real_name);
      if (row.nickname) participantNames.push(row.nickname);
    }
    const botSelfNames: string[] = [];
    for (const row of botRes.rows) {
      if (row.nickname) botSelfNames.push(row.nickname);
      if (row.first_nickname) botSelfNames.push(row.first_nickname);
    }
    return { chatNames, participantNames, botSelfNames };
  }

  async getLastRejectedBotReflectionHint(
    workflowId: string,
  ): Promise<string | null> {
    const result = await this.pool.query<{
      status: RoleMemoryJobStatus;
      rejection_code: string | null;
      change_reason: string | null;
    }>(
      `SELECT status, rejection_code, change_reason
       FROM role_memory_reflection_jobs
       WHERE workflow_id = $1
         AND scope_type = 'bot'
         AND status NOT IN ('queued', 'running')
       ORDER BY created_at DESC
       LIMIT 1`,
      [workflowId],
    );
    const latest = result.rows[0];
    if (!latest || latest.status !== "rejected") return null;
    const code = latest.rejection_code ?? "guardrail";
    const reason = latest.change_reason ?? "触发程序安全护栏";
    return `上次全局反思因 ${code} 被护栏拦截（${reason}）。本次请务必仅输出去身份化的跨群通用沟通原则，严禁出现任何群名、成员姓名/昵称或联系方式；若无合适内容，请返回 decision="no_change"。`;
  }

  async claimReflectionJob(input: {
    workflowId: string;
    documentId: string;
    scopeType: RoleMemoryScopeType;
    chatId: string | null;
    triggerKind: RoleMemoryTriggerKind;
    fromMessageIndex: number;
    toMessageIndex: number;
    inputMessageCount: number;
    leaseOwner: string;
    leaseMs: number;
  }): Promise<string | null> {
    // Expire any stale running lease first so a crashed worker never locks a document forever.
    await this.pool.query(
      `UPDATE role_memory_reflection_jobs
       SET status = 'failed',
           error_code = 'ROLE_MEMORY_LEASE_EXPIRED',
           error_summary = '反思任务租约超时，已自动释放。',
           completed_at = NOW()
       WHERE document_id = $1
         AND status IN ('queued', 'running')
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at < NOW()`,
      [input.documentId],
    );
    const id = randomUUID();
    try {
      await this.pool.query(
        `INSERT INTO role_memory_reflection_jobs (
           id, workflow_id, document_id, scope_type, chat_id,
           trigger_kind, status, from_message_index, to_message_index,
           input_message_count, lease_owner, lease_expires_at,
           attempt_count, started_at
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, 'running', $7::bigint, $8::bigint,
           $9, $10, NOW() + ($11::int * interval '1 millisecond'),
           1, NOW()
         )`,
        [
          id,
          input.workflowId,
          input.documentId,
          input.scopeType,
          input.chatId,
          input.triggerKind,
          input.fromMessageIndex,
          input.toMessageIndex,
          input.inputMessageCount,
          input.leaseOwner,
          input.leaseMs,
        ],
      );
      return id;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: unknown }).code === "23505"
      ) {
        return null;
      }
      throw error;
    }
  }

  async finishReflectionJob(input: {
    jobId: string;
    status: Exclude<RoleMemoryJobStatus, "queued" | "running">;
    rejectionCode?: string | null;
    toMessageIndex?: number;
    inputMessageCount?: number;
    resultVersionId?: string | null;
    changeReason?: string | null;
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
    durationMs?: number | null;
    errorCode?: string | null;
    errorSummary?: string | null;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE role_memory_reflection_jobs SET
         status = $2,
         rejection_code = $3,
         to_message_index = COALESCE($4::bigint, to_message_index),
         input_message_count = COALESCE($5, input_message_count),
         result_version_id = $6,
         change_reason = $7,
         prompt_tokens = $8,
         completion_tokens = $9,
         total_tokens = $10,
         duration_ms = $11,
         error_code = $12,
         error_summary = $13,
         lease_owner = NULL,
         lease_expires_at = NULL,
         completed_at = NOW()
       WHERE id = $1`,
      [
        input.jobId,
        input.status,
        input.rejectionCode ?? null,
        input.toMessageIndex ?? null,
        input.inputMessageCount ?? null,
        input.resultVersionId ?? null,
        input.changeReason?.slice(0, 300) ?? null,
        input.promptTokens ?? null,
        input.completionTokens ?? null,
        input.totalTokens ?? null,
        input.durationMs ?? null,
        input.errorCode ?? null,
        input.errorSummary?.slice(0, 300) ?? null,
      ],
    );
  }

  async listReflectionJobs(
    workflowId: string,
    limit = 30,
  ): Promise<RoleMemoryReflectionJobRecord[]> {
    const result = await this.pool.query<JobRow>(
      `SELECT j.*, ${chatDisplayNameSql("c")} AS chat_display_name
       FROM role_memory_reflection_jobs j
       LEFT JOIN chats c ON c.id = j.chat_id
       WHERE j.workflow_id = $1
       ORDER BY j.created_at DESC
       LIMIT $2`,
      [workflowId, limit],
    );
    return result.rows.map(mapJob);
  }

  async withTransaction<T>(
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const value = await run(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
