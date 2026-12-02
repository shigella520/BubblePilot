import { chatDisplayNameSql } from "../archive/chat-display-name-sql.js";
import { backgroundMetadata } from "./workflow-event.js";
import {
  executionTiming,
  type ExecutionTiming,
  type ExecutionTimingCategory,
} from "./execution-timing.js";
import type {
  BackgroundWorkflowEvent,
  WorkflowEvent,
} from "./workflow-event.js";
import type { BotIdentity } from "../identity/bot-identity.js";
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import { createPostgresPool } from "../shared/postgres-pool.js";

import { parseTriggerConditions } from "./trigger-matcher.js";
import { parseWorkflowDefinition } from "./workflow-definition.js";
import type {
  ExecutionCloseResult,
  ExecutionDetail,
  ExecutionRecoveryClaim,
  MessageExecutionLink,
  NodeExecutionRecord,
  OutboundDeliveryRecord,
  TriggerBinding,
  TriggerRecord,
  WorkflowExecutionRecord,
  WorkflowExecutionStatus,
  WorkflowRecord,
  WorkflowRepository,
  WorkflowRuntimeSummary,
  WorkflowVersionRecord,
  WorkflowVersionStatus,
} from "./workflow-repository.js";
import type { MessageEnvelope } from "../ingestion/message-envelope.js";
import type { ConversationContextTrigger } from "./conversation-context-service.js";
import type {
  MessageMatchSource,
  ReplyWakeChoice,
  ReplyWakeDecision,
  ReplyWakeSnapshot,
  ReplyWakeStatus,
} from "../ingestion/reply-wakeup.js";
import {
  linkPreviewItemSchema,
  linkPreviewStatusSchema,
} from "../ingestion/link-preview.js";
import type { TriggerConditions } from "./trigger-matcher.js";
import type {
  WorkflowDefinition,
  WorkflowNode,
} from "./workflow-definition.js";

interface IdentifierRow {
  id: string;
}

interface WorkflowVersionRow {
  id: string;
  workflow_id: string;
  workflow_name: string;
  version: number;
  status: WorkflowVersionStatus;
  definition: unknown;
  created_at: Date;
  published_at: Date | null;
}

interface WorkflowRow {
  id: string;
  name: string;
  status: "draft" | "active" | "inactive";
  published_version: number | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

interface TriggerRow {
  id: string;
  name: string;
  workflow_id: string;
  workflow_version_id: string;
  workflow_version: number;
  conditions: unknown;
  include_from_me: boolean;
  enabled: boolean;
  definition?: unknown;
  created_at: Date;
  updated_at: Date;
}

interface ExecutionRow {
  source_message_id: string | null;
  reconciled: boolean | null;
  message_match_source: MessageMatchSource | null;
  trigger_event: BackgroundWorkflowEvent | null;
  bot_identity: BotIdentity | null;
  id: string;
  provider: string;
  external_event_id: string;
  source_provider_message_id: string | null;
  provider_chat_id: string | null;
  chat_display_name: string | null;
  trigger_id: string;
  trigger_name: string;
  workflow_id: string;
  workflow_name: string;
  workflow_version_id: string;
  workflow_version: number;
  retry_of_execution_id: string | null;
  recovery_attempt: number;
  startup_closure: WorkflowExecutionRecord["startupClosure"];
  correlation_id: string;
  status: WorkflowExecutionRecord["status"];
  current_node_id: string | null;
  error_code: string | null;
  error_summary: string | null;
  next_retry_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  cached_prompt_tokens: string | null;
  cache_eligible_prompt_tokens: string | null;
  trigger_message_index: string | null;
  context_snapshot: Record<string, unknown> | null;
  details_purged_at?: Date | null;
}

interface RecoveryEnvelopeRow {
  provider_message_id: string;
  sender_id: string | null;
  sent_at: Date;
  body: string | null;
  content_type: MessageEnvelope["message"]["contentType"];
  is_from_me: boolean;
  content_hash: string;
  attachments: unknown;
  link_preview_status: string;
  link_previews: unknown;
  link_preview_error_code: string | null;
  provider_chat_id: string;
  chat_type: MessageEnvelope["chat"]["type"];
  display_name: string | null;
  payload_hash: string;
  event_type: string;
  trigger_name: string;
  workflow_id: string;
  workflow_version_id: string;
  workflow_version: number;
  conditions: unknown;
  include_from_me: boolean;
  trigger_enabled: boolean;
  trigger_created_at: Date;
  trigger_updated_at: Date;
  definition: unknown;
}

interface NodeExecutionRow {
  id: string;
  node_id: string;
  node_type: string;
  node_version: number;
  attempt: number;
  status: NodeExecutionRecord["status"];
  input_summary: Record<string, unknown>;
  output_summary: Record<string, unknown>;
  error_code: string | null;
  error_summary: string | null;
  retryable: boolean | null;
  started_at: Date;
  completed_at: Date | null;
  duration_ms: number | null;
}

interface DeliveryRow {
  kind: "text" | "meme" | "generated_image";
  closed_at: Date | null;
  id: string;
  execution_id: string;
  node_id: string;
  idempotency_key: string;
  provider_chat_id: string;
  reply_to_provider_message_id: string | null;
  body_hash: string;
  provider_temp_guid: string;
  provider_message_id: string | null;
  status: OutboundDeliveryRecord["status"];
  attempt_count: number;
  error_code: string | null;
  error_summary: string | null;
  retryable: boolean | null;
  created_at: Date;
  updated_at: Date;
  confirmed_at: Date | null;
}

const versionSelect = `SELECT
  v.id, v.workflow_id, w.name AS workflow_name, v.version, v.status,
  v.definition, v.created_at, v.published_at
FROM workflow_versions v
INNER JOIN workflows w ON w.id = v.workflow_id`;

const triggerSelect = `SELECT
  t.id, t.name, v.workflow_id, t.workflow_version_id,
  v.version AS workflow_version, t.conditions, t.include_from_me, t.enabled,
  t.created_at, t.updated_at, t.deleted_at`;

const executionSelect = `SELECT
  e.id, e.trigger_event, e.bot_identity, e.startup_closure, e.message_match_source, e.provider, e.external_event_id,
  source_message.id AS source_message_id,
  source_message.provider_message_id AS source_provider_message_id,
  (SELECT reconcile_event.source = 'reconcile'
   FROM inbound_events reconcile_event
   WHERE reconcile_event.provider = e.provider
     AND reconcile_event.external_event_id = e.external_event_id) AS reconciled,
  source_chat.provider_chat_id, ${chatDisplayNameSql("source_chat")} AS chat_display_name,
  e.trigger_id,
  t.name AS trigger_name, v.workflow_id, w.name AS workflow_name,
  e.workflow_version_id, v.version AS workflow_version,
  e.retry_of_execution_id, e.recovery_attempt, e.correlation_id,
  e.status, e.current_node_id, e.error_code, e.error_summary, e.next_retry_at,
  e.started_at, e.completed_at, e.created_at,
  cache_usage.cached_prompt_tokens, cache_usage.cache_eligible_prompt_tokens,
  e.trigger_message_index, e.context_snapshot, e.details_purged_at
FROM workflow_executions e
INNER JOIN bot_triggers t ON t.id = e.trigger_id
INNER JOIN workflow_versions v ON v.id = e.workflow_version_id
INNER JOIN workflows w ON w.id = v.workflow_id
LEFT JOIN messages source_message ON source_message.id = COALESCE(
  e.source_message_id,
  (SELECT event_message.id
   FROM inbound_events source_event
   INNER JOIN messages event_message ON event_message.source_event_id = source_event.id
   WHERE source_event.provider = e.provider
     AND source_event.external_event_id = e.external_event_id)
)
LEFT JOIN chats source_chat ON source_chat.id = COALESCE(e.target_chat_id, source_message.chat_id)
LEFT JOIN LATERAL (
  SELECT
    COALESCE(SUM(attempt.cached_prompt_tokens), 0)::text
      AS cached_prompt_tokens,
    SUM(attempt.prompt_tokens)::text AS cache_eligible_prompt_tokens
  FROM ai_provider_attempts attempt
  WHERE attempt.execution_id = e.id
    AND attempt.cached_prompt_tokens IS NOT NULL
    AND attempt.prompt_tokens IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v.definition -> 'nodes') AS node
      WHERE node ->> 'id' = attempt.node_id
        AND node ->> 'type' = 'ai-chat'
    )
) cache_usage ON TRUE
`;

function versionRecord(row: WorkflowVersionRow): WorkflowVersionRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    version: row.version,
    status: row.status,
    definition: parseWorkflowDefinition(row.definition),
    createdAt: row.created_at.toISOString(),
    publishedAt: row.published_at?.toISOString() ?? null,
  };
}

function triggerRecord(row: TriggerRow): TriggerRecord {
  return {
    id: row.id,
    name: row.name,
    workflowId: row.workflow_id,
    workflowVersionId: row.workflow_version_id,
    workflowVersion: row.workflow_version,
    conditions: parseTriggerConditions(row.conditions),
    includeFromMe: row.include_from_me,
    enabled: row.enabled,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function executionRecord(row: ExecutionRow): WorkflowExecutionRecord {
  const cacheEligiblePromptTokens = Number(
    row.cache_eligible_prompt_tokens ?? 0,
  );
  const cachedPromptTokens =
    row.cache_eligible_prompt_tokens === null
      ? null
      : Number(row.cached_prompt_tokens ?? 0);
  return {
    sourceMessageId: row.source_message_id,
    ...(row.reconciled ? { reconciled: true } : {}),
    messageMatchSource: row.message_match_source,
    triggerEvent: row.trigger_event,
    startupClosure: row.startup_closure ?? null,
    id: row.id,
    provider: row.provider,
    externalEventId: row.external_event_id,
    providerChatId: row.provider_chat_id,
    chatDisplayName: row.chat_display_name,
    triggerId: row.trigger_id,
    triggerName: row.trigger_name,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    workflowVersionId: row.workflow_version_id,
    workflowVersion: row.workflow_version,
    retryOfExecutionId: row.retry_of_execution_id,
    recoveryAttempt: row.recovery_attempt,
    correlationId: row.correlation_id,
    status: row.status,
    currentNodeId: row.current_node_id,
    errorCode: row.error_code,
    errorSummary: row.error_summary,
    nextRetryAt: row.next_retry_at?.toISOString() ?? null,
    startedAt: row.started_at?.toISOString() ?? null,
    completedAt: row.completed_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    detailsPurgedAt: row.details_purged_at?.toISOString() ?? null,
    cachedPromptTokens,
    cacheEligiblePromptTokens,
    cacheHitRate:
      cachedPromptTokens === null || cacheEligiblePromptTokens === 0
        ? null
        : cachedPromptTokens / cacheEligiblePromptTokens,
    botIdentity: row.bot_identity,
    contextSnapshot:
      row.context_snapshot === null && row.trigger_message_index === null
        ? null
        : {
            ...(row.context_snapshot ?? {}),
            triggerMessageIndex: row.trigger_message_index,
          },
  };
}

function workflowRecord(row: WorkflowRow): WorkflowRecord {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    publishedVersion: row.published_version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function nodeExecutionRecord(row: NodeExecutionRow): NodeExecutionRecord {
  return {
    id: row.id,
    nodeId: row.node_id,
    nodeType: row.node_type,
    nodeVersion: row.node_version,
    attempt: row.attempt,
    status: row.status,
    inputSummary: row.input_summary,
    outputSummary: row.output_summary,
    errorCode: row.error_code,
    errorSummary: row.error_summary,
    retryable: row.retryable,
    startedAt: row.started_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
    durationMs: row.duration_ms,
  };
}

function deliveryRecord(row: DeliveryRow): OutboundDeliveryRecord {
  return {
    kind: row.kind ?? "text",
    closedAt: row.closed_at?.toISOString() ?? null,
    id: row.id,
    executionId: row.execution_id,
    nodeId: row.node_id,
    idempotencyKey: row.idempotency_key,
    providerChatId: row.provider_chat_id,
    replyToProviderMessageId: row.reply_to_provider_message_id,
    providerTempGuid: row.provider_temp_guid,
    providerMessageId: row.provider_message_id,
    status: row.status,
    attemptCount: row.attempt_count,
    errorCode: row.error_code,
    errorSummary: row.error_summary,
    retryable: row.retryable,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    confirmedAt: row.confirmed_at?.toISOString() ?? null,
  };
}

function summary(value: string): string {
  return value.slice(0, 500);
}

export class PostgresWorkflowRepository implements WorkflowRepository {
  private readonly pool: Pool;
  private readonly replyWakePool: Pool;

  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    this.pool = createPostgresPool(databaseUrl, 10, queryTimeoutMs);
    // A slow provenance lookup must not hold up ordinary message matching.
    this.replyWakePool = createPostgresPool(
      databaseUrl,
      3,
      Math.min(queryTimeoutMs ?? 250, 250),
    );
  }

  async createWorkflow(
    name: string,
    definition: WorkflowDefinition,
  ): Promise<WorkflowVersionRecord> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const workflowId = randomUUID();
      const versionId = randomUUID();
      await client.query(
        `INSERT INTO workflows (id, name, status) VALUES ($1, $2, 'draft')`,
        [workflowId, name],
      );
      await client.query(
        `INSERT INTO workflow_versions (
           id, workflow_id, version, status, definition
         ) VALUES ($1, $2, 1, 'validated', $3::jsonb)`,
        [versionId, workflowId, JSON.stringify(definition)],
      );
      const result = await client.query<WorkflowVersionRow>(
        `${versionSelect} WHERE v.id = $1`,
        [versionId],
      );
      await client.query("COMMIT");
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("The created workflow version could not be read.");
      }
      return versionRecord(row);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async createWorkflowVersion(
    workflowId: string,
    definition: WorkflowDefinition,
    name?: string,
  ): Promise<WorkflowVersionRecord | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const workflow = await client.query<IdentifierRow>(
        "SELECT id FROM workflows WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
        [workflowId],
      );
      if (workflow.rowCount === 0) {
        await client.query("ROLLBACK");
        return null;
      }
      if (name !== undefined) {
        await client.query(
          "UPDATE workflows SET name = $2, updated_at = NOW() WHERE id = $1",
          [workflowId, name],
        );
      }
      const next = await client.query<{ version: number }>(
        `SELECT COALESCE(MAX(version), 0) + 1 AS version
         FROM workflow_versions WHERE workflow_id = $1`,
        [workflowId],
      );
      const version = next.rows[0]?.version;
      if (version === undefined) {
        throw new Error("The next workflow version could not be allocated.");
      }
      const versionId = randomUUID();
      await client.query(
        `INSERT INTO workflow_versions (
           id, workflow_id, version, status, definition
         ) VALUES ($1, $2, $3, 'validated', $4::jsonb)`,
        [versionId, workflowId, version, JSON.stringify(definition)],
      );
      const result = await client.query<WorkflowVersionRow>(
        `${versionSelect} WHERE v.id = $1`,
        [versionId],
      );
      await client.query("COMMIT");
      const row = result.rows[0];
      return row === undefined ? null : versionRecord(row);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async publishWorkflowVersion(
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersionRecord | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<IdentifierRow>(
        `SELECT id FROM workflow_versions
         WHERE workflow_id = $1 AND version = $2
           AND status IN ('validated', 'published')
           AND EXISTS (SELECT 1 FROM workflows w WHERE w.id = workflow_versions.workflow_id AND w.deleted_at IS NULL)
         FOR UPDATE`,
        [workflowId, version],
      );
      const selectedId = selected.rows[0]?.id;
      if (selectedId === undefined) {
        await client.query("ROLLBACK");
        return null;
      }
      const previous = await client.query<IdentifierRow>(
        `SELECT id FROM workflow_versions
         WHERE workflow_id = $1 AND status = 'published' AND id <> $2
         FOR UPDATE`,
        [workflowId, selectedId],
      );
      await client.query(
        `UPDATE workflow_versions
         SET status = 'superseded'
         WHERE workflow_id = $1 AND status = 'published' AND id <> $2`,
        [workflowId, selectedId],
      );
      await client.query(
        `UPDATE workflow_versions
         SET status = 'published', published_at = COALESCE(published_at, NOW())
         WHERE id = $1`,
        [selectedId],
      );
      await client.query(
        `UPDATE workflows
         SET status = 'active', published_version_id = $2, updated_at = NOW()
         WHERE id = $1`,
        [workflowId, selectedId],
      );
      for (const row of previous.rows) {
        await client.query(
          `UPDATE bot_triggers
           SET workflow_version_id = $2, updated_at = NOW()
           WHERE workflow_version_id = $1 AND deleted_at IS NULL`,
          [row.id, selectedId],
        );
      }
      const result = await client.query<WorkflowVersionRow>(
        `${versionSelect} WHERE v.id = $1`,
        [selectedId],
      );
      await client.query("COMMIT");
      const row = result.rows[0];
      return row === undefined ? null : versionRecord(row);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getWorkflowVersion(
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersionRecord | null> {
    const result = await this.pool.query<WorkflowVersionRow>(
      `${versionSelect} WHERE v.workflow_id = $1 AND v.version = $2 AND w.deleted_at IS NULL`,
      [workflowId, version],
    );
    const row = result.rows[0];
    return row === undefined ? null : versionRecord(row);
  }

  async listWorkflowVersions(
    workflowId: string,
  ): Promise<readonly WorkflowVersionRecord[]> {
    const result = await this.pool.query<WorkflowVersionRow>(
      `${versionSelect}
       WHERE v.workflow_id = $1 AND w.deleted_at IS NULL
       ORDER BY v.version DESC`,
      [workflowId],
    );
    return result.rows.map(versionRecord);
  }

  async listWorkflows(): Promise<readonly WorkflowRecord[]> {
    const result = await this.pool.query<WorkflowRow>(
      `SELECT w.id, w.name, w.status, v.version AS published_version,
              w.created_at, w.updated_at
       FROM workflows w
       LEFT JOIN workflow_versions v ON v.id = w.published_version_id
       WHERE w.deleted_at IS NULL
       ORDER BY w.updated_at DESC, w.id DESC`,
    );
    return result.rows.map(workflowRecord);
  }

  async setWorkflowEnabled(
    workflowId: string,
    enabled: boolean,
  ): Promise<WorkflowRecord | null> {
    const result = await this.pool.query<WorkflowRow>(
      `UPDATE workflows w
       SET status = CASE WHEN $2 THEN 'active' ELSE 'inactive' END,
           updated_at = NOW()
       FROM workflow_versions v
       WHERE w.id = $1 AND w.deleted_at IS NULL AND w.published_version_id = v.id
       RETURNING w.id, w.name, w.status, v.version AS published_version,
                 w.created_at, w.updated_at`,
      [workflowId, enabled],
    );
    const row = result.rows[0];
    return row === undefined ? null : workflowRecord(row);
  }

  async deleteWorkflow(
    workflowId: string,
  ): Promise<"deleted" | "not-found" | "referenced"> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const exists = await client.query(
        "SELECT 1 FROM workflows WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
        [workflowId],
      );
      if (exists.rowCount === 0) {
        await client.query("ROLLBACK");
        return "not-found";
      }
      await client.query(
        `UPDATE bot_triggers t
         SET enabled = FALSE, deleted_at = COALESCE(t.deleted_at, NOW()), updated_at = NOW()
         FROM workflow_versions v
         WHERE t.workflow_version_id = v.id
           AND v.workflow_id = $1
           AND t.deleted_at IS NULL`,
        [workflowId],
      );
      await client.query(
        "UPDATE workflows SET status = 'inactive', published_version_id = NULL, deleted_at = NOW(), updated_at = NOW() WHERE id = $1",
        [workflowId],
      );
      await client.query("COMMIT");
      return "deleted";
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async createTrigger(input: {
    name: string;
    workflowId: string;
    workflowVersion: number;
    conditions: TriggerConditions;
    includeFromMe: boolean;
    enabled: boolean;
  }): Promise<TriggerRecord | null> {
    const result = await this.pool.query<IdentifierRow>(
      `INSERT INTO bot_triggers (
         id, name, workflow_version_id, conditions, include_from_me, enabled
       )
       SELECT $1, $2, v.id, $5::jsonb, $6, $7
       FROM workflow_versions v
       INNER JOIN workflows w ON w.id = v.workflow_id
       WHERE v.workflow_id = $3 AND v.version = $4
         AND v.status = 'published' AND w.status = 'active'
       RETURNING id`,
      [
        randomUUID(),
        input.name,
        input.workflowId,
        input.workflowVersion,
        JSON.stringify(input.conditions),
        input.includeFromMe,
        input.enabled,
      ],
    );
    const id = result.rows[0]?.id;
    return id === undefined ? null : this.getTrigger(id);
  }

  async updateTriggerEnabled(
    triggerId: string,
    enabled: boolean,
  ): Promise<TriggerRecord | null> {
    const result = await this.pool.query<IdentifierRow>(
      `UPDATE bot_triggers t
       SET enabled = $2, updated_at = NOW()
       FROM workflow_versions v, workflows w
       WHERE t.id = $1 AND t.deleted_at IS NULL AND v.id = t.workflow_version_id
         AND w.id = v.workflow_id
         AND ($2 = FALSE OR (v.status = 'published' AND w.status = 'active'))
       RETURNING t.id`,
      [triggerId, enabled],
    );
    const id = result.rows[0]?.id;
    return id === undefined ? null : this.getTrigger(id);
  }

  async updateTrigger(
    triggerId: string,
    input: {
      name: string;
      conditions: TriggerConditions;
      includeFromMe: boolean;
    },
  ): Promise<TriggerRecord | null> {
    const result = await this.pool.query<IdentifierRow>(
      `UPDATE bot_triggers SET name = $2, conditions = $3::jsonb, include_from_me = $4, updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
      [
        triggerId,
        input.name,
        JSON.stringify(input.conditions),
        input.includeFromMe,
      ],
    );
    const id = result.rows[0]?.id;
    return id === undefined ? null : this.getTrigger(id);
  }

  async deleteTrigger(
    triggerId: string,
  ): Promise<"deleted" | "not-found" | "referenced"> {
    const exists = await this.pool.query(
      "SELECT 1 FROM bot_triggers WHERE id = $1 AND deleted_at IS NULL",
      [triggerId],
    );
    if (exists.rowCount === 0) return "not-found";
    await this.pool.query(
      "UPDATE bot_triggers SET enabled = FALSE, deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL",
      [triggerId],
    );
    return "deleted";
  }

  async listTriggers(): Promise<readonly TriggerRecord[]> {
    const result = await this.pool.query<TriggerRow>(
      `${triggerSelect}
       FROM bot_triggers t
       INNER JOIN workflow_versions v ON v.id = t.workflow_version_id
       WHERE t.deleted_at IS NULL
       ORDER BY t.updated_at DESC, t.id DESC`,
    );
    return result.rows.map(triggerRecord);
  }

  async listActiveTriggerBindings(): Promise<readonly TriggerBinding[]> {
    const result = await this.pool.query<TriggerRow>(
      `${triggerSelect}, v.definition, GREATEST(t.updated_at,w.updated_at) AS updated_at
       FROM bot_triggers t
       INNER JOIN workflow_versions v ON v.id = t.workflow_version_id
       INNER JOIN workflows w ON w.id = v.workflow_id
       WHERE t.enabled = TRUE AND t.deleted_at IS NULL AND v.status = 'published' AND w.status = 'active'
       ORDER BY t.created_at, t.id`,
    );
    return result.rows.map((row) => ({
      ...triggerRecord(row),
      definition: parseWorkflowDefinition(row.definition),
    }));
  }

  async resolveReplyWake(
    envelope: MessageEnvelope,
  ): Promise<ReplyWakeSnapshot> {
    type Row = {
      reply_wake_policy: string | null;
      reply_wake_status: ReplyWakeStatus | null;
      reply_wake_workflow_id: string | null;
      reply_wake_decision: ReplyWakeDecision | null;
      reply_wake_trigger_id: string | null;
      reply_wake_workflow_version_id: string | null;
      automation_outcome: string;
      source_matches: boolean | null;
      eligible: boolean | null;
      is_from_me: boolean | null;
      reply_target_guid: string | null;
      workflows: string[];
      pending: boolean;
    };
    const values = [
      envelope.provider,
      envelope.eventId,
      envelope.message.providerMessageId,
      envelope.chat.providerChatId,
      envelope.metadata.payloadHash,
    ];
    const read = async () =>
      (
        await this.replyWakePool.query<Row>(
          `SELECT i.reply_wake_policy, i.reply_wake_status, i.reply_wake_workflow_id,
        i.reply_wake_decision, i.reply_wake_trigger_id, i.reply_wake_workflow_version_id,
        i.automation_outcome,
        (m.provider_message_id=$3 AND c.provider_chat_id=$4 AND i.payload_hash=$5) AS source_matches,
        (c.enabled AND c.deleted_at IS NULL AND m.content_redacted_at IS NULL
          AND m.revision_state NOT IN ('retracted','unresolved')) AS eligible,
        m.is_from_me, m.reply_target_guid,
        ARRAY(SELECT v.workflow_id::text FROM outbound_deliveries d
          JOIN workflow_executions e ON e.id=d.execution_id
          JOIN workflow_versions v ON v.id=e.workflow_version_id
          WHERE d.provider=i.provider AND d.provider_chat_id=c.provider_chat_id
            AND d.provider_message_id=m.reply_target_guid AND d.status='confirmed'
          ORDER BY d.id LIMIT 2) AS workflows,
        EXISTS(SELECT 1 FROM outbound_deliveries d WHERE d.provider=i.provider
          AND d.provider_chat_id=c.provider_chat_id AND d.status IN ('pending','sending')
          AND d.updated_at>now()-interval '2 minutes') AS pending
       FROM inbound_events i
       LEFT JOIN messages m ON m.provider=i.provider AND m.provider_message_id=$3 AND m.source_event_id=i.id
       LEFT JOIN chats c ON c.id=m.chat_id
       WHERE i.provider=$1 AND i.external_event_id=$2`,
          values,
        )
      ).rows[0];
    let row = await read();
    if (!row || row.reply_wake_policy !== "v1")
      return { status: "legacy", workflowId: null };
    if (!row.source_matches || row.automation_outcome !== "evaluation-pending")
      return { status: "unavailable", workflowId: null };
    const snapshot = (value: Row): ReplyWakeSnapshot => ({
      status: value.reply_wake_status!,
      workflowId: value.reply_wake_workflow_id,
      ...(value.reply_wake_decision
        ? {
            decision: value.reply_wake_decision,
            triggerId: value.reply_wake_trigger_id,
            workflowVersionId: value.reply_wake_workflow_version_id,
          }
        : {}),
    });
    if (row.reply_wake_status) return snapshot(row);
    if (!row.eligible) return { status: "unavailable", workflowId: null };
    if (
      !row.is_from_me &&
      row.reply_target_guid &&
      row.workflows.length === 0 &&
      row.pending
    ) {
      // One short retry for a send whose provider ID may still be committing.
      await new Promise((resolve) => setTimeout(resolve, 700));
      row = await read();
      if (
        !row ||
        !row.source_matches ||
        row.automation_outcome !== "evaluation-pending"
      )
        return { status: "unavailable", workflowId: null };
      if (row.reply_wake_status) return snapshot(row);
      if (!row.eligible) return { status: "unavailable", workflowId: null };
    }
    const status: ReplyWakeStatus = row.is_from_me
      ? "from-me"
      : !row.reply_target_guid
        ? "no-reference"
        : row.workflows.length > 1
          ? "ambiguous"
          : row.workflows.length === 1
            ? "resolved"
            : "unmatched";
    const workflowId =
      status === "resolved" ? (row.workflows[0] ?? null) : null;
    const saved = await this.replyWakePool.query<{
      reply_wake_status: ReplyWakeStatus;
      reply_wake_workflow_id: string | null;
    }>(
      `UPDATE inbound_events SET reply_wake_status=$3,reply_wake_workflow_id=$4
       WHERE provider=$1 AND external_event_id=$2 AND reply_wake_policy='v1'
         AND reply_wake_status IS NULL AND automation_outcome='evaluation-pending'
       RETURNING reply_wake_status,reply_wake_workflow_id`,
      [envelope.provider, envelope.eventId, status, workflowId],
    );
    if (saved.rows[0])
      return {
        status: saved.rows[0].reply_wake_status,
        workflowId: saved.rows[0].reply_wake_workflow_id,
      };
    const winner = await read();
    return winner?.reply_wake_status &&
      winner.automation_outcome === "evaluation-pending"
      ? snapshot(winner)
      : { status: "unavailable", workflowId: null };
  }

  async freezeReplyWakeChoice(
    envelope: MessageEnvelope,
    choice: ReplyWakeChoice,
  ): Promise<ReplyWakeChoice | null> {
    type ChoiceRow = {
      reply_wake_decision: ReplyWakeDecision;
      reply_wake_trigger_id: string | null;
      reply_wake_workflow_version_id: string | null;
    };
    const values = [
      envelope.provider,
      envelope.eventId,
      choice.decision,
      choice.triggerId,
      choice.workflowVersionId,
    ];
    const saved = await this.replyWakePool.query<ChoiceRow>(
      `UPDATE inbound_events i SET reply_wake_decision=$3,reply_wake_trigger_id=$4,reply_wake_workflow_version_id=$5
       WHERE i.provider=$1 AND i.external_event_id=$2 AND i.reply_wake_status='resolved'
         AND i.reply_wake_decision IS NULL AND i.automation_outcome='evaluation-pending'
         AND ($3<>'reply' OR EXISTS(SELECT 1 FROM bot_triggers t
           JOIN workflow_versions v ON v.id=t.workflow_version_id JOIN workflows w ON w.id=v.workflow_id
           WHERE t.id=$4 AND v.id=$5 AND v.workflow_id=i.reply_wake_workflow_id
             AND t.enabled AND t.deleted_at IS NULL AND v.status='published' AND w.status='active'))
       RETURNING reply_wake_decision,reply_wake_trigger_id,reply_wake_workflow_version_id`,
      values,
    );
    const row =
      saved.rows[0] ??
      (
        await this.replyWakePool.query<ChoiceRow>(
          `SELECT reply_wake_decision,reply_wake_trigger_id,reply_wake_workflow_version_id FROM inbound_events
       WHERE provider=$1 AND external_event_id=$2 AND reply_wake_status='resolved'
         AND reply_wake_decision IS NOT NULL AND automation_outcome='evaluation-pending'`,
          values.slice(0, 2),
        )
      ).rows[0];
    return row
      ? {
          decision: row.reply_wake_decision,
          triggerId: row.reply_wake_trigger_id,
          workflowVersionId: row.reply_wake_workflow_version_id,
        }
      : null;
  }

  async createExecution(input: {
    envelope: WorkflowEvent;
    trigger: TriggerBinding;
    contextTrigger?: ConversationContextTrigger;
    messageMatchSource?: MessageMatchSource;
  }): Promise<{ execution: WorkflowExecutionRecord; created: boolean }> {
    const id = randomUUID();
    const inserted = await this.pool.query<IdentifierRow>(
      `INSERT INTO workflow_executions (
         id, provider, external_event_id, source_message_id, trigger_id,
         workflow_version_id, correlation_id, status, trigger_message_index,
         context_snapshot,trigger_event,target_chat_id,message_match_source
       ) VALUES (
         $1, $2, $3,
         COALESCE(
           (SELECT id FROM messages WHERE provider = $2 AND provider_message_id = $4),
           (SELECT m.id
            FROM inbound_events i
            INNER JOIN messages m ON m.source_event_id = i.id
            WHERE i.provider = $2 AND i.external_event_id = $3)
         ),
         $5, $6, $7, 'created',
         COALESCE($8::bigint, (SELECT message_index FROM messages
          WHERE provider = $2 AND provider_message_id = $4)),
         $9::jsonb,$10::jsonb,$11::uuid,$12
       )
       ON CONFLICT (provider, external_event_id, trigger_id, workflow_version_id)
       DO NOTHING
       RETURNING id`,
      [
        id,
        input.envelope.provider,
        input.envelope.eventId,
        input.envelope.message?.providerMessageId ?? null,
        input.trigger.id,
        input.trigger.workflowVersionId,
        input.envelope.correlationId,
        input.contextTrigger?.triggerMessageIndex ?? null,
        input.contextTrigger === undefined
          ? null
          : JSON.stringify(input.contextTrigger.contextSnapshot),
        input.envelope.message === null ? JSON.stringify(input.envelope) : null,
        input.envelope.message === null
          ? backgroundMetadata(input.envelope).chatId
          : null,
        input.messageMatchSource ?? null,
      ],
    );
    const persistedId = inserted.rows[0]?.id ?? id;
    const result = await this.pool.query<ExecutionRow>(
      `${executionSelect}
       WHERE e.provider = $1 AND e.external_event_id = $2
         AND e.trigger_id = $3 AND e.workflow_version_id = $4`,
      [
        input.envelope.provider,
        input.envelope.eventId,
        input.trigger.id,
        input.trigger.workflowVersionId,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(`Workflow execution '${persistedId}' could not be read.`);
    }
    return {
      execution: executionRecord(row),
      created: inserted.rowCount === 1,
    };
  }

  async createManualRetry(
    executionId: string,
    correlationId: string,
    staleRetryBefore: Date,
  ): Promise<ExecutionRecoveryClaim> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const sourceResult = await client.query<ExecutionRow>(
        `${executionSelect} WHERE e.id = $1 FOR UPDATE OF e`,
        [executionId],
      );
      const sourceRow = sourceResult.rows[0];
      if (sourceRow === undefined) {
        await client.query("ROLLBACK");
        return { status: "not-found" };
      }
      const staleRetry =
        sourceRow.status === "retrying" &&
        sourceRow.next_retry_at !== null &&
        sourceRow.next_retry_at.getTime() <= staleRetryBefore.getTime();
      if (sourceRow.status === "retrying" && !staleRetry) {
        await client.query("ROLLBACK");
        return {
          status: "conflict",
          reason: "execution-retry-still-active",
        };
      }
      if (
        !(["failed", "dead-lettered"] as WorkflowExecutionStatus[]).includes(
          sourceRow.status,
        ) &&
        !staleRetry
      ) {
        await client.query("ROLLBACK");
        return { status: "conflict", reason: "execution-not-recoverable" };
      }
      const existingRecovery = await client.query<IdentifierRow>(
        "SELECT id FROM workflow_executions WHERE retry_of_execution_id = $1",
        [executionId],
      );
      if (existingRecovery.rowCount !== 0) {
        await client.query("ROLLBACK");
        return { status: "conflict", reason: "recovery-already-created" };
      }
      const deliveryStates = await client.query<{ status: string }>(
        "SELECT status FROM outbound_deliveries WHERE execution_id = $1 FOR UPDATE",
        [executionId],
      );
      if (
        deliveryStates.rows.some((row) =>
          ["sending", "unknown"].includes(row.status),
        )
      ) {
        await client.query("ROLLBACK");
        return { status: "conflict", reason: "outbound-result-unknown" };
      }
      if (deliveryStates.rows.some((row) => row.status === "confirmed")) {
        await client.query("ROLLBACK");
        return { status: "conflict", reason: "outbound-already-confirmed" };
      }
      const contextResult = await client.query<RecoveryEnvelopeRow>(
        `SELECT
           m.provider_message_id, m.sender_id, m.sent_at, m.body,
           m.content_type, m.is_from_me, m.content_hash, m.attachments,
           m.link_preview_status, m.link_previews, m.link_preview_error_code,
           c.provider_chat_id, c.type AS chat_type, c.display_name,
           i.payload_hash, i.event_type, t.name AS trigger_name,
           v.workflow_id, e.workflow_version_id, v.version AS workflow_version,
           t.conditions, t.include_from_me, t.enabled AS trigger_enabled,
           t.created_at AS trigger_created_at, t.updated_at AS trigger_updated_at,
           v.definition
         FROM workflow_executions e
         INNER JOIN messages m ON m.id = e.source_message_id
         INNER JOIN chats c ON c.id = m.chat_id
         INNER JOIN inbound_events i ON i.id = m.source_event_id
         INNER JOIN bot_triggers t ON t.id = e.trigger_id
         INNER JOIN workflow_versions v ON v.id = e.workflow_version_id
         WHERE e.id = $1`,
        [executionId],
      );
      const context = contextResult.rows[0];
      if (context === undefined) {
        await client.query("ROLLBACK");
        return { status: "conflict", reason: "source-message-unavailable" };
      }

      if (staleRetry) {
        await client.query(
          `UPDATE workflow_executions
           SET status = 'failed', current_node_id = NULL, next_retry_at = NULL,
               completed_at = NOW(), error_code = 'STALE_RETRY_RECOVERED',
               error_summary = $2
           WHERE id = $1`,
          [
            executionId,
            "The expired retry was superseded by a manual recovery execution.",
          ],
        );
      }

      const recoveryId = randomUUID();
      const syntheticEventId = `${sourceRow.external_event_id}:manual-retry:${recoveryId}`;
      await client.query(
        `INSERT INTO workflow_executions (
           id, provider, external_event_id, source_message_id, trigger_id,
           workflow_version_id, retry_of_execution_id, recovery_attempt,
           correlation_id, status, trigger_message_index, context_snapshot, message_match_source
         ) SELECT
           $2, provider, $3, source_message_id, trigger_id,
           workflow_version_id, id, recovery_attempt + 1, $4, 'created'
           , trigger_message_index, context_snapshot, message_match_source
         FROM workflow_executions WHERE id = $1`,
        [executionId, recoveryId, syntheticEventId, correlationId],
      );
      const recoveryResult = await client.query<ExecutionRow>(
        `${executionSelect} WHERE e.id = $1`,
        [recoveryId],
      );
      const recoveryRow = recoveryResult.rows[0];
      if (recoveryRow === undefined) {
        throw new Error("The recovery execution could not be read.");
      }
      const envelope: MessageEnvelope = {
        schemaVersion: "3",
        eventId: sourceRow.external_event_id,
        correlationId,
        provider: "bluebubbles",
        chat: {
          providerChatId: context.provider_chat_id,
          type: context.chat_type,
          displayName: context.display_name,
        },
        message: {
          providerMessageId: context.provider_message_id,
          senderId: context.sender_id,
          sentAt: context.sent_at.toISOString(),
          text: context.body,
          contentType: context.content_type,
          isFromMe: context.is_from_me,
          attachments: messageAttachments(context.attachments),
          linkPreview: {
            status:
              linkPreviewStatusSchema.safeParse(context.link_preview_status)
                .data ?? "failed",
            errorCode: context.link_preview_error_code,
            items: Array.isArray(context.link_previews)
              ? context.link_previews.flatMap((item) => {
                  const parsed = linkPreviewItemSchema.safeParse(item);
                  return parsed.success ? [parsed.data] : [];
                })
              : [],
          },
          contentHash: context.content_hash,
        },
        metadata: {
          isReplay: true,
          payloadHash: context.payload_hash,
          eventType: context.event_type,
          adapterVersion: "1",
        },
      };
      const trigger: TriggerBinding = {
        id: sourceRow.trigger_id,
        name: context.trigger_name,
        workflowId: context.workflow_id,
        workflowVersionId: context.workflow_version_id,
        workflowVersion: context.workflow_version,
        conditions: parseTriggerConditions(context.conditions),
        includeFromMe: context.include_from_me,
        enabled: context.trigger_enabled,
        createdAt: context.trigger_created_at.toISOString(),
        updatedAt: context.trigger_updated_at.toISOString(),
        definition: parseWorkflowDefinition(context.definition),
      };
      await client.query("COMMIT");
      return {
        status: "created",
        execution: executionRecord(recoveryRow),
        trigger,
        envelope,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async closeRecoveryQueue(): Promise<{ closedCount: number }> {
    // One statement closes the visible queue atomically. PostgreSQL rechecks
    // eligibility after concurrent updates; running executions are excluded.
    const result = await this.pool.query(
      `UPDATE workflow_executions
       SET status = 'closed', current_node_id = NULL, next_retry_at = NULL,
           completed_at = COALESCE(completed_at, NOW())
       WHERE status IN ('retrying', 'failed', 'dead-lettered')`,
    );
    return { closedCount: result.rowCount ?? 0 };
  }

  async closeExecution(executionId: string): Promise<ExecutionCloseResult> {
    const updated = await this.pool.query<IdentifierRow>(
      `UPDATE workflow_executions
       SET status = 'closed', current_node_id = NULL, next_retry_at = NULL,
           completed_at = COALESCE(completed_at, NOW())
       WHERE id = $1 AND status IN ('retrying', 'failed', 'dead-lettered')
       RETURNING id`,
      [executionId],
    );
    if (updated.rowCount === 0) {
      const exists = await this.pool.query<IdentifierRow>(
        "SELECT id FROM workflow_executions WHERE id = $1",
        [executionId],
      );
      return exists.rowCount === 0
        ? { status: "not-found" }
        : { status: "conflict", reason: "execution-not-closeable" };
    }
    const execution = await this.getExecution(executionId);
    if (execution === null) {
      throw new Error("The closed workflow execution could not be read.");
    }
    return { status: "ok", execution };
  }

  async markExecutionRunning(
    executionId: string,
    nodeId: string,
  ): Promise<void> {
    const updated = await this.pool.query(
      `UPDATE workflow_executions
       SET status = 'running', current_node_id = $2,
           started_at = COALESCE(started_at, NOW()), next_retry_at = NULL
       WHERE id = $1 AND startup_closure IS NULL`,
      [executionId, nodeId],
    );
    if (!updated.rowCount) throw new Error("WORKFLOW_EXECUTION_CLOSED");
  }

  async recordContextSnapshot(
    executionId: string,
    snapshot: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE workflow_executions
       SET context_snapshot = COALESCE(context_snapshot, '{}'::jsonb) || $2::jsonb
       WHERE id = $1`,
      [executionId, JSON.stringify(snapshot)],
    );
  }

  async markExecutionRetrying(
    executionId: string,
    nodeId: string,
    nextRetryAt: Date,
    errorCode: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE workflow_executions
       SET status = 'retrying', current_node_id = $2, next_retry_at = $3,
           error_code = $4
       WHERE id = $1 AND startup_closure IS NULL`,
      [executionId, nodeId, nextRetryAt.toISOString(), errorCode],
    );
  }

  async resumeExecutionRetry(
    executionId: string,
    nodeId: string,
    expectedNextRetryAt: Date,
  ): Promise<boolean> {
    const resumed = await this.pool.query<IdentifierRow>(
      `UPDATE workflow_executions
       SET status = 'running', started_at = COALESCE(started_at, NOW()),
           next_retry_at = NULL
       WHERE id = $1 AND status = 'retrying' AND current_node_id = $2
         AND next_retry_at = $3
       RETURNING id`,
      [executionId, nodeId, expectedNextRetryAt.toISOString()],
    );
    return resumed.rowCount === 1;
  }

  async finishExecution(
    executionId: string,
    status: "succeeded" | "skipped" | "failed" | "dead-lettered",
    error?: { code: string; summary: string },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE workflow_executions
       SET status = $2, current_node_id = NULL, completed_at = NOW(),
           next_retry_at = NULL, error_code = $3, error_summary = $4
       WHERE id = $1 AND startup_closure IS NULL`,
      [executionId, status, error?.code ?? null, error?.summary ?? null],
    );
  }

  async startNodeExecution(input: {
    executionId: string;
    node: WorkflowNode;
    attempt: number;
    inputSummary: Readonly<Record<string, unknown>>;
  }): Promise<string> {
    const id = randomUUID();
    const inserted = await this.pool.query(
      `INSERT INTO node_executions (
         id, execution_id, node_id, node_type, node_version, attempt, status,
         input_summary
       ) SELECT $1, $2, $3, $4, $5, $6, 'running', $7::jsonb FROM workflow_executions WHERE id=$2 AND startup_closure IS NULL`,
      [
        id,
        input.executionId,
        input.node.id,
        input.node.type,
        input.node.version,
        input.attempt,
        JSON.stringify(input.inputSummary),
      ],
    );
    if (!inserted.rowCount) throw new Error("WORKFLOW_EXECUTION_CLOSED");
    return id;
  }

  async finishNodeExecution(input: {
    nodeExecutionId: string;
    status: "succeeded" | "skipped" | "failed";
    outputSummary?: Readonly<Record<string, unknown>>;
    error?: { code: string; summary: string; retryable: boolean };
  }): Promise<void> {
    await this.pool.query(
      `UPDATE node_executions
       SET status = $2, output_summary = $3::jsonb, error_code = $4,
           error_summary = $5, retryable = $6, completed_at = NOW(),
           duration_ms = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000)::integer)
       WHERE id = $1 AND status='running'`,
      [
        input.nodeExecutionId,
        input.status,
        JSON.stringify(input.outputSummary ?? {}),
        input.error?.code ?? null,
        input.error === undefined ? null : summary(input.error.summary),
        input.error?.retryable ?? null,
      ],
    );
  }

  async claimDelivery(input: {
    executionId: string;
    nodeId: string;
    idempotencyKey: string;
    providerChatId: string;
    replyToProviderMessageId: string | null;
    bodyHash: string;
  }): Promise<{ delivery: OutboundDeliveryRecord; created: boolean }> {
    const id = randomUUID();
    const tempGuid = randomUUID();
    const inserted = await this.pool.query<IdentifierRow>(
      `INSERT INTO outbound_deliveries (
         id, execution_id, node_id, idempotency_key, provider,
         provider_chat_id, reply_to_provider_message_id, body_hash,
         provider_temp_guid, status
       ) SELECT $1, $2, $3, $4, 'bluebubbles', $5, $6, $7, $8, 'pending' FROM workflow_executions WHERE id=$2 AND startup_closure IS NULL
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [
        id,
        input.executionId,
        input.nodeId,
        input.idempotencyKey,
        input.providerChatId,
        input.replyToProviderMessageId,
        input.bodyHash,
        tempGuid,
      ],
    );
    const result = await this.pool.query<DeliveryRow>(
      "SELECT * FROM outbound_deliveries WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("The outbound delivery could not be read.");
    }
    if (row.body_hash !== undefined && row.body_hash !== input.bodyHash) {
      throw new Error(
        "The outbound idempotency key was reused with different content.",
      );
    }
    return { delivery: deliveryRecord(row), created: inserted.rowCount === 1 };
  }

  async markDeliverySending(deliveryId: string): Promise<void> {
    const updated = await this.pool.query(
      `UPDATE outbound_deliveries
       SET status = 'sending', attempt_count = attempt_count + 1,
           error_code = NULL, error_summary = NULL, retryable = NULL,
           updated_at = NOW()
       WHERE id = $1 AND status IN ('pending', 'failed') AND closed_at IS NULL
         AND EXISTS(SELECT 1 FROM workflow_executions e WHERE e.id=outbound_deliveries.execution_id AND e.startup_closure IS NULL)`,
      [deliveryId],
    );
    if (!updated.rowCount) throw new Error("OUTBOUND_DELIVERY_NOT_SENDABLE");
  }

  async confirmDelivery(
    deliveryId: string,
    providerMessageId: string | null,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE outbound_deliveries
       SET status = 'confirmed', provider_message_id = $2, confirmed_at = NOW(),
           updated_at = NOW(), error_code = NULL, error_summary = NULL,
           retryable = NULL
       WHERE id = $1`,
      [deliveryId, providerMessageId],
    );
  }

  async failDelivery(
    deliveryId: string,
    status: "failed" | "unknown",
    error: { code: string; summary: string; retryable: boolean },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE outbound_deliveries
       SET status = $2, error_code = $3, error_summary = $4,
           retryable = $5, updated_at = NOW()
       WHERE id = $1`,
      [deliveryId, status, error.code, summary(error.summary), error.retryable],
    );
  }

  async listExecutions(options: {
    limit: number;
    statuses?: readonly WorkflowExecutionStatus[];
    attention?: "unknown-outbound";
    cursor: { timestamp: Date; id: string } | null;
  }): Promise<readonly WorkflowExecutionRecord[]> {
    const statuses = options.statuses ?? [];
    const result = await this.pool.query<ExecutionRow>(
      `${executionSelect}
       WHERE ($1::text[] = ARRAY[]::text[] OR e.status = ANY($1::text[]))
         AND (
           $2::timestamptz IS NULL
           OR (e.created_at, e.id) < ($2::timestamptz, $3::uuid)
         )
         AND ($5::text IS NULL OR ((e.status <> 'closed' OR e.startup_closure IS NOT NULL) AND EXISTS (
           SELECT 1 FROM outbound_deliveries d
           WHERE d.execution_id = e.id AND d.status = 'unknown' AND d.closed_at IS NULL AND d.kind IN ('text','generated_image')
         )))
       ORDER BY e.created_at DESC, e.id DESC LIMIT $4`,
      [
        statuses,
        options.cursor?.timestamp.toISOString() ?? null,
        options.cursor?.id ?? null,
        options.limit,
        options.attention ?? null,
      ],
    );
    const records = result.rows.map(executionRecord);
    const [timings, calledModels] = await Promise.all([
      this.loadExecutionTimings(records),
      this.loadCalledModels(records),
    ]);
    return records.map((record) => ({
      ...record,
      timing: timings.get(record.id)!,
      calledModels: calledModels.get(record.id) ?? [],
    }));
  }

  private async loadCalledModels(records: readonly WorkflowExecutionRecord[]) {
    const models = new Map<string, string[]>();
    if (!records.length) return models;
    // Read snapshots from attempts, not mutable provider configuration. Include
    // failed calls and deduplicate the same model across providers and retries.
    const result = await this.pool.query<{
      execution_id: string;
      model: string;
    }>(
      `SELECT execution_id, model
       FROM ai_provider_attempts
       WHERE execution_id=ANY($1::uuid[]) AND BTRIM(model)<>''
       GROUP BY execution_id, model
       ORDER BY execution_id, MIN(created_at), model COLLATE "C"`,
      [records.map((record) => record.id)],
    );
    for (const row of result.rows) {
      const values = models.get(row.execution_id) ?? [];
      values.push(row.model);
      models.set(row.execution_id, values);
    }
    return models;
  }

  private async loadExecutionTimings(
    records: readonly WorkflowExecutionRecord[],
  ) {
    const timings = new Map<string, ExecutionTiming>();
    if (!records.length) return timings;
    const observedAt = new Date();
    // Aggregate only this page's executions, without multiplying rows by joining
    // provider attempts, tool calls, and nodes together. No raw payloads are read.
    const result = await this.pool.query<{
      execution_id: string;
      category: ExecutionTimingCategory;
      duration_ms: string | null;
      count: number;
      recorded_count: number;
    }>(
      `SELECT execution_id, category, SUM(duration_ms)::text AS duration_ms,
        COUNT(*)::int AS count, COUNT(duration_ms)::int AS recorded_count
       FROM (
         SELECT execution_id, 'model' AS category, duration_ms
         FROM ai_provider_attempts WHERE execution_id=ANY($1::uuid[])
         UNION ALL
         SELECT execution_id, 'tools' AS category, duration_ms
         FROM ai_tool_executions WHERE execution_id=ANY($1::uuid[])
         UNION ALL
         SELECT execution_id,
           CASE WHEN node_type='reply' THEN 'delivery' ELSE 'otherNodes' END AS category,
           CASE WHEN status<>'running' AND duration_ms>=0
             AND error_code IS DISTINCT FROM 'WORKFLOW_PROCESS_INTERRUPTED'
             AND NOT EXISTS (
               SELECT 1 FROM workflow_executions closed
               WHERE closed.id=n.execution_id AND closed.startup_closure IS NOT NULL
                 AND n.completed_at=(closed.startup_closure->>'closedAt')::timestamptz
             ) THEN duration_ms END AS duration_ms
         FROM node_executions n WHERE execution_id=ANY($1::uuid[]) AND node_type<>'ai-chat'
       ) trace GROUP BY execution_id,category`,
      [records.map((record) => record.id)],
    );
    for (const record of records) {
      const categories: Partial<ExecutionTiming["categories"]> = {};
      for (const row of result.rows.filter(
        (row) => row.execution_id === record.id,
      ))
        categories[row.category] = {
          durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
          count: row.count,
          recordedCount: row.recorded_count,
        };
      timings.set(record.id, executionTiming(record, categories, observedAt));
    }
    return timings;
  }

  async listExecutionsForMessages(
    providerMessageIds: readonly string[],
  ): Promise<readonly MessageExecutionLink[]> {
    if (providerMessageIds.length === 0) return [];
    const result = await this.pool.query<ExecutionRow>(
      `${executionSelect}
       -- Start from the few requested messages and follow two indexed paths:
       -- source_message_id (0082 index) and, for legacy rows without it, the
       -- inbound event → (provider, external_event_id) unique index. Avoids
       -- evaluating a fallback subquery for every execution row.
       WHERE e.id IN (
         WITH target AS (
           SELECT m.id, m.source_event_id FROM messages m
           WHERE m.provider = 'bluebubbles'
             AND m.provider_message_id = ANY($1::text[])
         )
         SELECT x.id FROM workflow_executions x
         JOIN target t ON x.source_message_id = t.id
         UNION
         SELECT x.id FROM target t
         JOIN inbound_events i ON i.id = t.source_event_id
         JOIN workflow_executions x
           ON x.provider = i.provider AND x.external_event_id = i.external_event_id
         WHERE x.source_message_id IS NULL
       )
       ORDER BY e.created_at, e.id`,
      [providerMessageIds],
    );
    return result.rows.flatMap((row) =>
      row.source_provider_message_id === null
        ? []
        : [
            {
              providerMessageId: row.source_provider_message_id,
              execution: executionRecord(row),
            },
          ],
    );
  }

  async getExecution(executionId: string): Promise<ExecutionDetail | null> {
    const [execution, nodes, deliveries] = await Promise.all([
      this.pool.query<ExecutionRow>(`${executionSelect} WHERE e.id = $1`, [
        executionId,
      ]),
      this.pool.query<NodeExecutionRow>(
        `SELECT * FROM node_executions
         WHERE execution_id = $1 ORDER BY started_at, id`,
        [executionId],
      ),
      this.pool.query<DeliveryRow>(
        `SELECT * FROM outbound_deliveries
         WHERE execution_id = $1 ORDER BY created_at, id`,
        [executionId],
      ),
    ]);
    const row = execution.rows[0];
    const record = row === undefined ? null : executionRecord(row);
    const timings = await this.loadExecutionTimings(record ? [record] : []);
    return row === undefined
      ? null
      : {
          ...record!,
          timing: timings.get(row.id)!,
          nodes: nodes.rows.map(nodeExecutionRecord),
          deliveries: deliveries.rows.map(deliveryRecord),
        };
  }

  async getRuntimeSummary(
    staleRetryBefore: Date,
  ): Promise<WorkflowRuntimeSummary> {
    const [executions, outbound] = await Promise.all([
      this.pool.query<{
        created: string;
        running: string;
        retrying: string;
        failed: string;
        dead_lettered: string;
        closed: string;
        stale_retrying: string;
        oldest_dead_letter_at: Date | null;
      }>(
        // One index range per status on workflow_executions_status_idx
        // (status, created_at DESC) instead of a sequential scan of every
        // execution row. Terminal totals stay exact: their counts are
        // index-only scans, and the oldest dead letter is the index endpoint.
        `SELECT
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'created') AS created,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'running') AS running,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'retrying') AS retrying,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'failed') AS failed,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'dead-lettered') AS dead_lettered,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'closed') AS closed,
           (SELECT COUNT(*) FROM workflow_executions
             WHERE status = 'retrying' AND next_retry_at <= $1) AS stale_retrying,
           (SELECT MIN(created_at) FROM workflow_executions
             WHERE status = 'dead-lettered') AS oldest_dead_letter_at`,
        [staleRetryBefore.toISOString()],
      ),
      this.pool.query<{ sending: string; unknown: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE d.status = 'sending') AS sending,
           COUNT(*) FILTER (WHERE d.status = 'unknown' AND d.closed_at IS NULL AND d.kind IN ('text','generated_image') AND (e.status IS DISTINCT FROM 'closed' OR e.startup_closure IS NOT NULL)) AS unknown
         FROM outbound_deliveries d
         LEFT JOIN workflow_executions e ON e.id = d.execution_id
         -- Both counters only see these statuses (outbound_deliveries_attention_idx).
         WHERE d.status IN ('sending', 'unknown')`,
      ),
    ]);
    const execution = executions.rows[0];
    const delivery = outbound.rows[0];
    return {
      executions: {
        created: Number(execution?.created ?? 0),
        running: Number(execution?.running ?? 0),
        retrying: Number(execution?.retrying ?? 0),
        failed: Number(execution?.failed ?? 0),
        deadLettered: Number(execution?.dead_lettered ?? 0),
        closed: Number(execution?.closed ?? 0),
        staleRetrying: Number(execution?.stale_retrying ?? 0),
      },
      outbound: {
        sending: Number(delivery?.sending ?? 0),
        unknown: Number(delivery?.unknown ?? 0),
      },
      oldestDeadLetterAt:
        execution?.oldest_dead_letter_at?.toISOString() ?? null,
    };
  }

  async isReady(): Promise<boolean> {
    try {
      const result = await this.pool.query<{ ready: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM schema_migrations WHERE name = '0006_execution_recovery.sql'
         ) AS ready`,
      );
      return result.rows[0]?.ready === true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await Promise.all([this.pool.end(), this.replyWakePool.end()]);
  }

  private async getTrigger(triggerId: string): Promise<TriggerRecord | null> {
    const result = await this.pool.query<TriggerRow>(
      `${triggerSelect}
       FROM bot_triggers t
       INNER JOIN workflow_versions v ON v.id = t.workflow_version_id
       WHERE t.id = $1 AND t.deleted_at IS NULL`,
      [triggerId],
    );
    const row = result.rows[0];
    return row === undefined ? null : triggerRecord(row);
  }
}

function messageAttachments(
  value: unknown,
): MessageEnvelope["message"]["attachments"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    return typeof record.providerAttachmentId === "string"
      ? [
          {
            providerAttachmentId: record.providerAttachmentId,
            mimeType:
              typeof record.mimeType === "string" ? record.mimeType : null,
            fileName:
              typeof record.fileName === "string" ? record.fileName : null,
            sizeBytes:
              typeof record.sizeBytes === "number" ? record.sizeBytes : null,
          },
        ]
      : [];
  });
}
