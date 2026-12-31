import { randomUUID } from "node:crypto";

import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import type { Pool } from "pg";

import { chatDisplayNameSql, type ReplyPreview } from "../archive/index.js";
import type { BotIdentity } from "../identity/index.js";
import {
  linkPreviewItemSchema,
  linkPreviewStatusSchema,
  type MessageEnvelope,
  type MessageMatchSource,
  type ReplyWakeChoice,
  type ReplyWakeDecision,
  type ReplyWakeSnapshot,
  type ReplyWakeStatus,
} from "../ingestion/index.js";
import { createKysely, type Database } from "../shared/kysely.js";
import {
  DUPLICATE_RECEIPT_GUID_CODE,
  DUPLICATE_RECEIPT_GUID_SUMMARY,
} from "../shared/outbound-reply-delivery.js";
import {
  areAllMigrationsApplied,
  createPostgresPool,
} from "../shared/postgres-pool.js";

import type { ConversationContextTrigger } from "./conversation-context-service.js";
import {
  executionTiming,
  type ExecutionTiming,
  type ExecutionTimingCategory,
} from "./execution-timing.js";
import {
  parseTriggerConditions,
  type TriggerConditions,
} from "./trigger-matcher.js";
import {
  parseWorkflowDefinition,
  type WorkflowDefinition,
  type WorkflowNode,
} from "./workflow-definition.js";
import {
  backgroundMetadata,
  type BackgroundWorkflowEvent,
  type WorkflowEvent,
} from "./workflow-event.js";
import type {
  ExecutionCloseResult,
  ManualRetryOptions,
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

type DbOrTrx = Kysely<Database> | Transaction<Database>;
type NodeExecutionRow = Selectable<Database["node_executions"]>;
type DeliveryRow = Selectable<Database["outbound_deliveries"]>;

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

function selectVersions(db: DbOrTrx) {
  return db
    .selectFrom("workflows as w")
    .select([
      "w.id",
      "w.name as workflow_name",
      "w.revision",
      "w.definition",
      "w.created_at",
      "w.published_at",
      "w.draft_revision",
      "w.draft_definition",
      "w.draft_created_at",
    ]);
}

type WorkflowVersionsRow = {
  id: string;
  workflow_name: string;
  revision: number;
  definition: unknown;
  created_at: Date;
  published_at: Date | null;
  draft_revision: number | null;
  draft_definition: unknown;
  draft_created_at: Date | null;
};

/**
 * A workflow row carries its live revision and, while an edit of a published
 * workflow is pending, one draft revision. Newest first.
 */
function versionRecords(row: WorkflowVersionsRow): WorkflowVersionRecord[] {
  const live = versionRecord({
    id: row.id,
    workflow_id: row.id,
    workflow_name: row.workflow_name,
    version: row.revision,
    status: row.published_at === null ? "validated" : "published",
    definition: row.definition,
    created_at: row.created_at,
    published_at: row.published_at,
  });
  if (row.draft_revision === null) return [live];
  return [
    versionRecord({
      id: row.id,
      workflow_id: row.id,
      workflow_name: row.workflow_name,
      version: row.draft_revision,
      status: "validated",
      definition: row.draft_definition,
      created_at: row.draft_created_at ?? row.created_at,
      published_at: null,
    }),
    live,
  ];
}

function findVersion(
  row: WorkflowVersionsRow | undefined,
  version: number,
): WorkflowVersionRecord | null {
  if (row === undefined) return null;
  return versionRecords(row).find((item) => item.version === version) ?? null;
}

function selectTriggers(db: DbOrTrx) {
  return db
    .selectFrom("bot_triggers as t")
    .innerJoin("workflows as w", "w.id", "t.workflow_id")
    .select([
      "t.id",
      "t.name",
      "t.workflow_id",
      "w.revision as workflow_version",
      "t.conditions",
      "t.include_from_me",
      "t.enabled",
      "t.message_enabled",
      "t.idle_enabled",
      "t.scheduled_enabled",
      "t.created_at",
      "t.updated_at",
    ]);
}

const executionSelectFrom = `FROM workflow_executions e
INNER JOIN bot_triggers t ON t.id = e.trigger_id
INNER JOIN workflows w ON w.id = e.workflow_id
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
    COALESCE(SUM(attempt.cached_prompt_tokens), 0)::text AS cached_prompt_tokens,
    SUM(attempt.prompt_tokens)::text AS cache_eligible_prompt_tokens
  FROM ai_provider_attempts attempt
  WHERE attempt.execution_id = e.id
    AND attempt.cached_prompt_tokens IS NOT NULL
    AND attempt.prompt_tokens IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(e.definition_snapshot -> 'nodes') AS node
      WHERE node ->> 'id' = attempt.node_id
        AND node ->> 'type' = 'ai-chat'
    )
) cache_usage ON TRUE`;

function buildExecutionSelect(includeContextSnapshot: boolean): string {
  return `SELECT
  e.id, e.trigger_event, e.bot_identity, e.startup_closure, e.message_match_source, e.provider, e.external_event_id,
  source_message.id AS source_message_id,
  source_message.provider_message_id AS source_provider_message_id,
  (SELECT reconcile_event.source = 'reconcile'
   FROM inbound_events reconcile_event
   WHERE reconcile_event.provider = e.provider
     AND reconcile_event.external_event_id = e.external_event_id) AS reconciled,
  source_chat.provider_chat_id, ${chatDisplayNameSql("source_chat")} AS chat_display_name,
  e.trigger_id,
  t.name AS trigger_name, e.workflow_id, w.name AS workflow_name,
  e.workflow_revision AS workflow_version,
  e.retry_of_execution_id, e.recovery_attempt, e.correlation_id,
  e.status, e.current_node_id, e.error_code, e.error_summary, e.next_retry_at,
  e.started_at, e.completed_at, e.created_at,
  cache_usage.cached_prompt_tokens, cache_usage.cache_eligible_prompt_tokens,
  e.trigger_message_index, ${includeContextSnapshot ? "e.context_snapshot" : "NULL::jsonb AS context_snapshot"}, e.details_purged_at
${executionSelectFrom}`;
}

const executionSelect = buildExecutionSelect(true);
// Omit heavy JSONB context snapshots from paginated list rows; full snapshots
// are loaded on demand by getExecution() for the detail drawer.
const executionListSelect = buildExecutionSelect(false);

function versionRecord(row: {
  id: string;
  workflow_id: string;
  workflow_name: string;
  version: number;
  status: string;
  definition: unknown;
  created_at: Date;
  published_at: Date | null;
}): WorkflowVersionRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    version: row.version,
    status: row.status as WorkflowVersionStatus,
    definition: parseWorkflowDefinition(row.definition),
    createdAt: row.created_at.toISOString(),
    publishedAt: row.published_at?.toISOString() ?? null,
  };
}

function triggerRecord(row: {
  id: string;
  name: string;
  workflow_id: string;
  workflow_version: number;
  conditions: unknown;
  include_from_me: boolean;
  enabled: boolean;
  message_enabled: boolean;
  idle_enabled: boolean;
  scheduled_enabled: boolean;
  created_at: Date;
  updated_at: Date;
}): TriggerRecord {
  return {
    id: row.id,
    name: row.name,
    workflowId: row.workflow_id,
    workflowVersionId: row.workflow_id,
    workflowVersion: row.workflow_version,
    conditions: parseTriggerConditions(row.conditions),
    includeFromMe: row.include_from_me,
    enabled: row.enabled,
    messageEnabled: row.message_enabled,
    idleEnabled: row.idle_enabled,
    scheduledEnabled: row.scheduled_enabled,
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
    workflowVersionId: row.workflow_id,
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

function workflowRecord(row: {
  id: string;
  name: string;
  status: string;
  published_version: number | null;
  bot_nickname?: string | null;
  created_at: Date;
  updated_at: Date;
}): WorkflowRecord {
  return {
    id: row.id,
    name: row.name,
    status: row.status as WorkflowRecord["status"],
    publishedVersion: row.published_version,
    botNickname: row.bot_nickname ?? null,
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
    status: row.status as NodeExecutionRecord["status"],
    inputSummary: row.input_summary as Record<string, unknown>,
    outputSummary: row.output_summary as Record<string, unknown>,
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
    kind: (row.kind ?? "text") as NonNullable<OutboundDeliveryRecord["kind"]>,
    closedAt: row.closed_at?.toISOString() ?? null,
    id: row.id,
    executionId: row.execution_id,
    nodeId: row.node_id,
    idempotencyKey: row.idempotency_key,
    providerChatId: row.provider_chat_id,
    replyToProviderMessageId: row.reply_to_provider_message_id,
    providerTempGuid: row.provider_temp_guid,
    providerMessageId: row.provider_message_id,
    status: row.status as OutboundDeliveryRecord["status"],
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
  private readonly db: Kysely<Database>;
  private readonly replyWakePool: Pool;
  private readonly replyWakeDb: Kysely<Database>;

  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    this.pool = createPostgresPool(databaseUrl, 10, queryTimeoutMs);
    this.db = createKysely(this.pool);
    // A slow provenance lookup must not hold up ordinary message matching.
    this.replyWakePool = createPostgresPool(
      databaseUrl,
      3,
      Math.min(queryTimeoutMs ?? 250, 250),
    );
    this.replyWakeDb = createKysely(this.replyWakePool);
  }

  async createWorkflow(
    name: string,
    definition: WorkflowDefinition,
  ): Promise<WorkflowVersionRecord> {
    const workflowId = randomUUID();
    await this.db
      .insertInto("workflows")
      .values({
        id: workflowId,
        name,
        status: "draft",
        revision: 1,
        definition: sql`${JSON.stringify(definition)}::jsonb`,
      })
      .execute();
    const row = await selectVersions(this.db)
      .where("w.id", "=", workflowId)
      .executeTakeFirstOrThrow();
    return findVersion(row, 1)!;
  }

  async createWorkflowVersion(
    workflowId: string,
    definition: WorkflowDefinition,
    name?: string,
  ): Promise<WorkflowVersionRecord | null> {
    return this.db.transaction().execute(async (trx) => {
      // A published workflow keeps serving its live revision (and keeps its
      // scheduled tasks bound) until the edit is explicitly published; only a
      // never-published workflow is edited in place.
      const json = JSON.stringify(definition);
      const nextRevision = sql<number>`GREATEST(revision, COALESCE(draft_revision, 0)) + 1`;
      const updated = await trx
        .updateTable("workflows")
        .set({
          ...(name !== undefined ? { name } : {}),
          definition: sql`CASE WHEN published_at IS NULL THEN ${json}::jsonb ELSE definition END`,
          revision: sql`CASE WHEN published_at IS NULL THEN ${nextRevision} ELSE revision END`,
          draft_definition: sql`CASE WHEN published_at IS NULL THEN NULL ELSE ${json}::jsonb END`,
          draft_revision: sql`CASE WHEN published_at IS NULL THEN NULL ELSE ${nextRevision} END`,
          draft_created_at: sql`CASE WHEN published_at IS NULL THEN NULL ELSE NOW() END`,
          updated_at: sql`NOW()`,
        })
        .where("id", "=", workflowId)
        .where("deleted_at", "is", null)
        .returning(
          sql<number>`COALESCE(draft_revision, revision)`.as("version"),
        )
        .executeTakeFirst();
      if (updated === undefined) return null;
      const row = await selectVersions(trx)
        .where("w.id", "=", workflowId)
        .executeTakeFirst();
      return findVersion(row, updated.version);
    });
  }

  async publishWorkflowVersion(
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersionRecord | null> {
    return this.db.transaction().execute(async (trx) => {
      // Publishing the draft promotes it to the live columns in one statement;
      // publishing the live revision only (re)activates it.
      const promote = sql<boolean>`draft_revision IS NOT DISTINCT FROM ${version}`;
      const updated = await trx
        .updateTable("workflows")
        .set({
          status: "active",
          definition: sql`CASE WHEN ${promote} THEN draft_definition ELSE definition END`,
          revision: sql`CASE WHEN ${promote} THEN draft_revision ELSE revision END`,
          published_at: sql`CASE WHEN ${promote} THEN NOW() ELSE COALESCE(published_at, NOW()) END`,
          draft_definition: sql`CASE WHEN ${promote} THEN NULL ELSE draft_definition END`,
          draft_revision: sql`CASE WHEN ${promote} THEN NULL ELSE draft_revision END`,
          draft_created_at: sql`CASE WHEN ${promote} THEN NULL ELSE draft_created_at END`,
          updated_at: sql`NOW()`,
        })
        .where("id", "=", workflowId)
        .where((eb) =>
          eb.or([
            eb("revision", "=", version),
            eb("draft_revision", "=", version),
          ]),
        )
        .where("deleted_at", "is", null)
        .returning(["id", "definition"])
        .executeTakeFirst();
      if (updated === undefined) return null;
      const triggerNode = parseWorkflowDefinition(
        updated.definition,
      ).nodes.find((node) => node.type === "message-trigger");
      await trx
        .updateTable("bot_triggers")
        .set({
          ...(triggerNode?.type === "message-trigger"
            ? {
                message_enabled: triggerNode.config.enabled,
                idle_enabled: Boolean(triggerNode.config.idle?.enabled),
                scheduled_enabled: Boolean(
                  triggerNode.config.scheduled?.enabled,
                ),
              }
            : {}),
          updated_at: sql`NOW()`,
        })
        .where("workflow_id", "=", workflowId)
        .where("deleted_at", "is", null)
        .execute();
      const row = await selectVersions(trx)
        .where("w.id", "=", workflowId)
        .executeTakeFirst();
      return findVersion(row, version);
    });
  }

  async getWorkflowVersion(
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersionRecord | null> {
    const row = await selectVersions(this.db)
      .where("w.id", "=", workflowId)
      .where("w.deleted_at", "is", null)
      .executeTakeFirst();
    return findVersion(row, version);
  }

  async listWorkflowVersions(
    workflowId: string,
  ): Promise<readonly WorkflowVersionRecord[]> {
    const rows = await selectVersions(this.db)
      .where("w.id", "=", workflowId)
      .where("w.deleted_at", "is", null)
      .execute();
    return rows.flatMap(versionRecords);
  }

  async listWorkflows(): Promise<readonly WorkflowRecord[]> {
    const rows = await this.db
      .selectFrom("workflows as w")
      .leftJoin("workflow_bot_identities as i", "i.workflow_id", "w.id")
      .select([
        "w.id",
        "w.name",
        "w.status",
        sql<
          number | null
        >`CASE WHEN w.published_at IS NOT NULL THEN w.revision ELSE NULL END`.as(
          "published_version",
        ),
        "i.nickname as bot_nickname",
        "w.created_at",
        "w.updated_at",
      ])
      .where("w.deleted_at", "is", null)
      .orderBy("w.updated_at", "desc")
      .orderBy("w.id", "desc")
      .execute();
    return rows.map(workflowRecord);
  }

  async setWorkflowEnabled(
    workflowId: string,
    enabled: boolean,
  ): Promise<WorkflowRecord | null> {
    const row = await this.db
      .updateTable("workflows as w")
      .set({
        status: enabled ? "active" : "inactive",
        updated_at: sql`NOW()`,
      })
      .where("w.id", "=", workflowId)
      .where("w.deleted_at", "is", null)
      .where("w.published_at", "is not", null)
      .returning([
        "w.id",
        "w.name",
        "w.status",
        "w.revision as published_version",
        sql<
          string | null
        >`(SELECT i.nickname FROM workflow_bot_identities i WHERE i.workflow_id = w.id)`.as(
          "bot_nickname",
        ),
        "w.created_at",
        "w.updated_at",
      ])
      .executeTakeFirst();
    return row === undefined ? null : workflowRecord(row);
  }

  async deleteWorkflow(
    workflowId: string,
  ): Promise<"deleted" | "not-found" | "referenced"> {
    return this.db.transaction().execute(async (trx) => {
      const exists = await trx
        .selectFrom("workflows")
        .select("id")
        .where("id", "=", workflowId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (exists === undefined) return "not-found";
      await trx
        .updateTable("bot_triggers")
        .set({
          enabled: false,
          deleted_at: sql`COALESCE(deleted_at, NOW())`,
          updated_at: sql`NOW()`,
        })
        .where("workflow_id", "=", workflowId)
        .where("deleted_at", "is", null)
        .execute();
      await trx
        .updateTable("workflows")
        .set({
          status: "inactive",
          published_at: null,
          deleted_at: sql`NOW()`,
          updated_at: sql`NOW()`,
        })
        .where("id", "=", workflowId)
        .execute();
      return "deleted";
    });
  }

  async createTrigger(input: {
    name: string;
    workflowId: string;
    workflowVersion: number;
    conditions: TriggerConditions;
    includeFromMe: boolean;
    enabled: boolean;
    messageEnabled?: boolean;
    idleEnabled?: boolean;
    scheduledEnabled?: boolean;
  }): Promise<TriggerRecord | null> {
    const id = randomUUID();
    const messageEnabled = input.messageEnabled ?? true;
    const idleEnabled = input.idleEnabled ?? false;
    const scheduledEnabled = input.scheduledEnabled ?? false;
    const inserted = await this.db
      .insertInto("bot_triggers")
      .columns([
        "id",
        "name",
        "workflow_id",
        "conditions",
        "include_from_me",
        "enabled",
        "message_enabled",
        "idle_enabled",
        "scheduled_enabled",
      ])
      .expression((eb) =>
        eb
          .selectFrom("workflows as w")
          .select([
            sql<string>`${id}::uuid`.as("id"),
            sql<string>`${input.name}`.as("name"),
            "w.id as workflow_id",
            sql`${JSON.stringify(input.conditions)}::jsonb`.as("conditions"),
            sql<boolean>`${input.includeFromMe}`.as("include_from_me"),
            sql<boolean>`${input.enabled}`.as("enabled"),
            sql<boolean>`${messageEnabled}`.as("message_enabled"),
            sql<boolean>`${idleEnabled}`.as("idle_enabled"),
            sql<boolean>`${scheduledEnabled}`.as("scheduled_enabled"),
          ])
          .where("w.id", "=", input.workflowId)
          .where("w.revision", "=", input.workflowVersion)
          .where("w.published_at", "is not", null)
          .where("w.status", "=", "active")
          .where("w.deleted_at", "is", null),
      )
      .returning("id")
      .executeTakeFirst();
    return inserted === undefined ? null : this.getTrigger(inserted.id);
  }

  async updateTriggerEnabled(
    triggerId: string,
    enabled: boolean,
  ): Promise<TriggerRecord | null> {
    const updated = await this.db
      .updateTable("bot_triggers as t")
      .from("workflows as w")
      .set({ enabled, updated_at: sql`NOW()` })
      .where("t.id", "=", triggerId)
      .where("t.deleted_at", "is", null)
      .whereRef("w.id", "=", "t.workflow_id")
      .$if(enabled, (qb) =>
        qb
          .where("w.published_at", "is not", null)
          .where("w.status", "=", "active")
          .where("w.deleted_at", "is", null),
      )
      .returning("t.id")
      .executeTakeFirst();
    return updated === undefined ? null : this.getTrigger(updated.id);
  }

  async updateTrigger(
    triggerId: string,
    input: {
      name: string;
      conditions: TriggerConditions;
      includeFromMe: boolean;
      messageEnabled?: boolean;
      idleEnabled?: boolean;
      scheduledEnabled?: boolean;
    },
  ): Promise<TriggerRecord | null> {
    const updated = await this.db
      .updateTable("bot_triggers")
      .set({
        name: input.name,
        conditions: sql`${JSON.stringify(input.conditions)}::jsonb`,
        include_from_me: input.includeFromMe,
        ...(input.messageEnabled !== undefined
          ? { message_enabled: input.messageEnabled }
          : {}),
        ...(input.idleEnabled !== undefined
          ? { idle_enabled: input.idleEnabled }
          : {}),
        ...(input.scheduledEnabled !== undefined
          ? { scheduled_enabled: input.scheduledEnabled }
          : {}),
        updated_at: sql`NOW()`,
      })
      .where("id", "=", triggerId)
      .where("deleted_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    return updated === undefined ? null : this.getTrigger(updated.id);
  }

  async deleteTrigger(
    triggerId: string,
  ): Promise<"deleted" | "not-found" | "referenced"> {
    const updated = await this.db
      .updateTable("bot_triggers")
      .set({ enabled: false, deleted_at: sql`NOW()`, updated_at: sql`NOW()` })
      .where("id", "=", triggerId)
      .where("deleted_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    return updated === undefined ? "not-found" : "deleted";
  }

  async listTriggers(): Promise<readonly TriggerRecord[]> {
    const rows = await selectTriggers(this.db)
      .where("t.deleted_at", "is", null)
      .orderBy("t.updated_at", "desc")
      .orderBy("t.id", "desc")
      .execute();
    return rows.map(triggerRecord);
  }

  async listActiveTriggerBindings(): Promise<readonly TriggerBinding[]> {
    const rows = await this.db
      .selectFrom("bot_triggers as t")
      .innerJoin("workflows as w", "w.id", "t.workflow_id")
      .select([
        "t.id",
        "t.name",
        "t.workflow_id",
        "w.revision as workflow_version",
        "t.conditions",
        "t.include_from_me",
        "t.enabled",
        "t.message_enabled",
        "t.idle_enabled",
        "t.scheduled_enabled",
        "t.created_at",
        sql<Date>`GREATEST(t.updated_at, w.updated_at)`.as("updated_at"),
        "w.definition",
      ])
      .where("t.enabled", "=", true)
      .where("t.deleted_at", "is", null)
      .where("w.published_at", "is not", null)
      .where("w.status", "=", "active")
      .where("w.deleted_at", "is", null)
      .orderBy("t.created_at", "asc")
      .orderBy("t.id", "asc")
      .execute();
    return rows.map((row) => ({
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
      reply_wake_workflow_revision: number | null;
      automation_outcome: string;
      source_matches: boolean | null;
      eligible: boolean | null;
      is_from_me: boolean | null;
      reply_target_guid: string | null;
      workflows: string[];
      pending: boolean;
    };
    const read = async () =>
      (
        await sql<Row>`
          SELECT i.reply_wake_policy, i.reply_wake_status, i.reply_wake_workflow_id,
            i.reply_wake_decision, i.reply_wake_trigger_id, i.reply_wake_workflow_revision,
            i.automation_outcome,
            (m.provider_message_id = ${envelope.message.providerMessageId}
              AND c.provider_chat_id = ${envelope.chat.providerChatId}
              AND i.payload_hash = ${envelope.metadata.payloadHash}) AS source_matches,
            (c.enabled AND c.deleted_at IS NULL AND m.content_redacted_at IS NULL
              AND m.revision_state NOT IN ('retracted','unresolved')) AS eligible,
            m.is_from_me, m.reply_target_guid,
            ARRAY(SELECT e.workflow_id::text FROM outbound_deliveries d
              JOIN workflow_executions e ON e.id = d.execution_id
              WHERE d.provider = i.provider AND d.provider_chat_id = c.provider_chat_id
                AND d.provider_message_id = m.reply_target_guid AND d.status = 'confirmed'
              ORDER BY d.id LIMIT 2) AS workflows,
            EXISTS(SELECT 1 FROM outbound_deliveries d WHERE d.provider = i.provider
              AND d.provider_chat_id = c.provider_chat_id AND d.status IN ('pending','sending')
              AND d.updated_at > now() - interval '2 minutes') AS pending
          FROM inbound_events i
          LEFT JOIN messages m ON m.provider = i.provider
            AND m.provider_message_id = ${envelope.message.providerMessageId}
            AND m.source_event_id = i.id
          LEFT JOIN chats c ON c.id = m.chat_id
          WHERE i.provider = ${envelope.provider} AND i.external_event_id = ${envelope.eventId}
        `.execute(this.replyWakeDb)
      ).rows[0];

    let row = await read();
    if (!row || row.reply_wake_policy !== "v1") {
      return { status: "legacy", workflowId: null };
    }
    if (
      !row.source_matches ||
      row.automation_outcome !== "evaluation-pending"
    ) {
      return { status: "unavailable", workflowId: null };
    }
    const snapshot = (value: Row): ReplyWakeSnapshot => ({
      status: value.reply_wake_status!,
      workflowId: value.reply_wake_workflow_id,
      ...(value.reply_wake_decision
        ? {
            decision: value.reply_wake_decision,
            triggerId: value.reply_wake_trigger_id,
            workflowRevision: value.reply_wake_workflow_revision,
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
      ) {
        return { status: "unavailable", workflowId: null };
      }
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
    const saved = await this.replyWakeDb
      .updateTable("inbound_events")
      .set({ reply_wake_status: status, reply_wake_workflow_id: workflowId })
      .where("provider", "=", envelope.provider)
      .where("external_event_id", "=", envelope.eventId)
      .where("reply_wake_policy", "=", "v1")
      .where("reply_wake_status", "is", null)
      .where("automation_outcome", "=", "evaluation-pending")
      .returning(["reply_wake_status", "reply_wake_workflow_id"])
      .executeTakeFirst();
    if (saved !== undefined) {
      return {
        status: saved.reply_wake_status as ReplyWakeStatus,
        workflowId: saved.reply_wake_workflow_id,
      };
    }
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
    const saved = await this.replyWakeDb
      .updateTable("inbound_events as i")
      .set({
        reply_wake_decision: choice.decision,
        reply_wake_trigger_id: choice.triggerId,
        reply_wake_workflow_revision: choice.workflowRevision,
      })
      .where("i.provider", "=", envelope.provider)
      .where("i.external_event_id", "=", envelope.eventId)
      .where("i.reply_wake_status", "=", "resolved")
      .where("i.reply_wake_decision", "is", null)
      .where("i.automation_outcome", "=", "evaluation-pending")
      .$if(choice.decision === "reply", (qb) =>
        choice.triggerId === null || choice.workflowRevision === null
          ? qb.where(sql<boolean>`FALSE`)
          : qb.where((eb) =>
              eb.exists(
                eb
                  .selectFrom("bot_triggers as t")
                  .innerJoin("workflows as w", "w.id", "t.workflow_id")
                  .select(sql`1`.as("one"))
                  .where("t.id", "=", choice.triggerId!)
                  .where("w.revision", "=", choice.workflowRevision!)
                  .whereRef("t.workflow_id", "=", "i.reply_wake_workflow_id")
                  .where("t.enabled", "=", true)
                  .where("t.deleted_at", "is", null)
                  .where("w.published_at", "is not", null)
                  .where("w.status", "=", "active")
                  .where("w.deleted_at", "is", null),
              ),
            ),
      )
      .returning([
        "reply_wake_decision",
        "reply_wake_trigger_id",
        "reply_wake_workflow_revision",
      ])
      .executeTakeFirst();

    const row =
      saved ??
      (await this.replyWakeDb
        .selectFrom("inbound_events")
        .select([
          "reply_wake_decision",
          "reply_wake_trigger_id",
          "reply_wake_workflow_revision",
        ])
        .where("provider", "=", envelope.provider)
        .where("external_event_id", "=", envelope.eventId)
        .where("reply_wake_status", "=", "resolved")
        .where("reply_wake_decision", "is not", null)
        .where("automation_outcome", "=", "evaluation-pending")
        .executeTakeFirst());
    return row
      ? {
          decision: row.reply_wake_decision as ReplyWakeDecision,
          triggerId: row.reply_wake_trigger_id,
          workflowRevision: row.reply_wake_workflow_revision,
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
    const providerMessageId = input.envelope.message?.providerMessageId ?? null;
    const inserted = await this.db
      .insertInto("workflow_executions")
      .values({
        id,
        provider: input.envelope.provider,
        external_event_id: input.envelope.eventId,
        source_message_id: sql`COALESCE(
          (SELECT id FROM messages WHERE provider = ${input.envelope.provider} AND provider_message_id = ${providerMessageId}),
          (SELECT m.id FROM inbound_events i INNER JOIN messages m ON m.source_event_id = i.id WHERE i.provider = ${input.envelope.provider} AND i.external_event_id = ${input.envelope.eventId})
        )`,
        trigger_id: input.trigger.id,
        workflow_id: input.trigger.workflowId,
        workflow_revision: input.trigger.workflowVersion,
        definition_snapshot: sql`${JSON.stringify(input.trigger.definition)}::jsonb`,
        correlation_id: input.envelope.correlationId,
        status: "created",
        trigger_message_index: sql`COALESCE(${input.contextTrigger?.triggerMessageIndex ?? null}::bigint, (SELECT message_index FROM messages WHERE provider = ${input.envelope.provider} AND provider_message_id = ${providerMessageId}))`,
        context_snapshot:
          input.contextTrigger === undefined
            ? null
            : sql`${JSON.stringify(input.contextTrigger.contextSnapshot)}::jsonb`,
        trigger_event:
          input.envelope.message === null
            ? sql`${JSON.stringify(input.envelope)}::jsonb`
            : null,
        target_chat_id:
          input.envelope.message === null
            ? backgroundMetadata(input.envelope).chatId
            : null,
        message_match_source: input.messageMatchSource ?? null,
      })
      .onConflict((oc) =>
        oc
          .columns([
            "provider",
            "external_event_id",
            "trigger_id",
            "workflow_id",
            "workflow_revision",
          ])
          .doNothing(),
      )
      .returning("id")
      .executeTakeFirst();

    const persistedId = inserted?.id ?? id;
    const result = await this.pool.query<ExecutionRow>(
      `${executionSelect}
       WHERE e.provider = $1 AND e.external_event_id = $2
         AND e.trigger_id = $3 AND e.workflow_id = $4 AND e.workflow_revision = $5`,
      [
        input.envelope.provider,
        input.envelope.eventId,
        input.trigger.id,
        input.trigger.workflowId,
        input.trigger.workflowVersion,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(`Workflow execution '${persistedId}' could not be read.`);
    }
    return {
      execution: executionRecord(row),
      created: inserted !== undefined,
    };
  }

  async createManualRetry(
    executionId: string,
    correlationId: string,
    staleRetryBefore: Date,
    options?: ManualRetryOptions,
  ): Promise<ExecutionRecoveryClaim> {
    const allowDuplicateDelivery = options?.allowDuplicateDelivery === true;
    const useLatestDefinition = options?.useLatestDefinition === true;
    return this.db.transaction().execute(async (trx) => {
      const sourceRow = (
        await sql<ExecutionRow>`${sql.raw(executionSelect)} WHERE e.id = ${executionId} FOR UPDATE OF e`.execute(
          trx,
        )
      ).rows[0];
      if (sourceRow === undefined) return { status: "not-found" };

      const staleRetry =
        sourceRow.status === "retrying" &&
        sourceRow.next_retry_at !== null &&
        sourceRow.next_retry_at.getTime() <= staleRetryBefore.getTime();
      if (sourceRow.status === "retrying" && !staleRetry) {
        return { status: "conflict", reason: "execution-retry-still-active" };
      }
      const allowedStatuses: WorkflowExecutionStatus[] = allowDuplicateDelivery
        ? ["succeeded", "skipped", "failed", "dead-lettered", "closed"]
        : ["failed", "dead-lettered"];
      if (!allowedStatuses.includes(sourceRow.status) && !staleRetry) {
        return { status: "conflict", reason: "execution-not-recoverable" };
      }
      const retryStats = await trx
        .selectFrom("workflow_executions")
        .select([
          sql<number>`COUNT(*) FILTER (WHERE status IN ('created', 'running', 'retrying'))::int`.as(
            "active_count",
          ),
          sql<number>`COUNT(*)::int`.as("total_count"),
          sql<number | null>`MAX(recovery_attempt)::int`.as("max_attempt"),
        ])
        .where("retry_of_execution_id", "=", executionId)
        .executeTakeFirst();
      if ((retryStats?.active_count ?? 0) > 0) {
        return { status: "conflict", reason: "recovery-already-running" };
      }
      if ((retryStats?.total_count ?? 0) > 0 && !allowDuplicateDelivery) {
        return { status: "conflict", reason: "recovery-already-created" };
      }
      const deliveryStates = await trx
        .selectFrom("outbound_deliveries")
        .select("status")
        .where("execution_id", "=", executionId)
        .forUpdate()
        .execute();
      if (
        deliveryStates.some((row) =>
          ["sending", "unknown"].includes(row.status),
        )
      ) {
        return { status: "conflict", reason: "outbound-result-unknown" };
      }
      if (
        !allowDuplicateDelivery &&
        deliveryStates.some((row) => row.status === "confirmed")
      ) {
        return { status: "conflict", reason: "outbound-already-confirmed" };
      }
      const context = await trx
        .selectFrom("workflow_executions as e")
        .innerJoin("messages as m", "m.id", "e.source_message_id")
        .innerJoin("chats as c", "c.id", "m.chat_id")
        .innerJoin("inbound_events as i", "i.id", "m.source_event_id")
        .innerJoin("bot_triggers as t", "t.id", "e.trigger_id")
        .leftJoin("workflows as w", (join) =>
          join
            .onRef("w.id", "=", "e.workflow_id")
            .on("w.deleted_at", "is", null),
        )
        .select([
          "m.provider_message_id",
          "m.sender_id",
          "m.sent_at",
          "m.body",
          "m.content_type",
          "m.is_from_me",
          "m.content_hash",
          "m.attachments",
          "m.link_preview_status",
          "m.link_previews",
          "m.link_preview_error_code",
          "m.reply_target_guid",
          "m.reply_part",
          sql<ReplyPreview | null>`CASE
            WHEN m.reply_target_guid IS NULL THEN NULL
            WHEN NOT c.enabled OR c.deleted_at IS NOT NULL THEN '{"status":"unavailable"}'::jsonb
            WHEN chat_history_authorized(m.chat_id) THEN message_reply_preview(
              m.id,
              0,
              CASE
                WHEN e.history_boundary ? 'upperIndex' THEN (e.history_boundary->>'upperIndex')::bigint
                WHEN e.history_boundary IS NULL THEN m.message_index
                ELSE NULL
              END
            )
            WHEN (e.context_snapshot->>'afterMessageIndex') ~ '^[0-9]+$' THEN message_reply_preview(
              m.id,
              (e.context_snapshot->>'afterMessageIndex')::bigint,
              CASE
                WHEN e.history_boundary ? 'upperIndex' THEN (e.history_boundary->>'upperIndex')::bigint
                WHEN e.history_boundary IS NULL THEN m.message_index
                ELSE NULL
              END
            )
            ELSE '{"status":"unresolved"}'::jsonb
          END`.as("reply_to"),
          "c.provider_chat_id",
          "c.type as chat_type",
          sql<string | null>`${sql.raw(chatDisplayNameSql("c"))}`.as(
            "display_name",
          ),
          "i.payload_hash",
          "i.event_type",
          "t.name as trigger_name",
          "e.workflow_id",
          "e.workflow_revision as workflow_version",
          "w.revision as latest_workflow_revision",
          "w.definition as latest_workflow_definition",
          "t.conditions",
          "t.include_from_me",
          "t.enabled as trigger_enabled",
          "t.message_enabled as trigger_message_enabled",
          "t.idle_enabled as trigger_idle_enabled",
          "t.scheduled_enabled as trigger_scheduled_enabled",
          "t.created_at as trigger_created_at",
          "t.updated_at as trigger_updated_at",
          "e.definition_snapshot as definition",
        ])
        .where("e.id", "=", executionId)
        .executeTakeFirst();
      if (context === undefined) {
        return { status: "conflict", reason: "source-message-unavailable" };
      }
      if (
        useLatestDefinition &&
        (context.latest_workflow_revision === null ||
          context.latest_workflow_definition === null)
      ) {
        return { status: "conflict", reason: "workflow-unavailable" };
      }

      const targetWorkflowVersion = useLatestDefinition
        ? context.latest_workflow_revision!
        : context.workflow_version;
      const targetDefinition = useLatestDefinition
        ? context.latest_workflow_definition!
        : context.definition;
      const nextRecoveryAttempt =
        Math.max(sourceRow.recovery_attempt, retryStats?.max_attempt ?? 0) + 1;

      if (staleRetry) {
        await trx
          .updateTable("workflow_executions")
          .set({
            status: "failed",
            current_node_id: null,
            next_retry_at: null,
            completed_at: sql`NOW()`,
            error_code: "STALE_RETRY_RECOVERED",
            error_summary:
              "The expired retry was superseded by a manual recovery execution.",
          })
          .where("id", "=", executionId)
          .execute();
      }

      const recoveryId = randomUUID();
      const syntheticEventId = `${sourceRow.external_event_id}:manual-retry:${recoveryId}`;
      await sql`
        INSERT INTO workflow_executions (
          id, provider, external_event_id, source_message_id, trigger_id,
          workflow_id, workflow_revision, definition_snapshot, retry_of_execution_id, recovery_attempt,
          correlation_id, status, trigger_message_index, context_snapshot, message_match_source
        ) SELECT
          ${recoveryId}, provider, ${syntheticEventId}, source_message_id, trigger_id,
          workflow_id, ${targetWorkflowVersion}, ${JSON.stringify(targetDefinition)}::jsonb, id, ${nextRecoveryAttempt}, ${correlationId}, 'created',
          trigger_message_index, context_snapshot, message_match_source
        FROM workflow_executions WHERE id = ${executionId}
      `.execute(trx);

      const recoveryRow = (
        await sql<ExecutionRow>`${sql.raw(executionSelect)} WHERE e.id = ${recoveryId}`.execute(
          trx,
        )
      ).rows[0];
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
          type: context.chat_type as MessageEnvelope["chat"]["type"],
          displayName: context.display_name,
        },
        message: {
          providerMessageId: context.provider_message_id,
          senderId: context.sender_id,
          sentAt: context.sent_at.toISOString(),
          text: context.body,
          contentType:
            context.content_type as MessageEnvelope["message"]["contentType"],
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
          ...(context.reply_target_guid !== null
            ? {
                replyReference: {
                  targetGuid: context.reply_target_guid,
                  part: context.reply_part,
                },
                replyTo: context.reply_to ?? { status: "unavailable" },
              }
            : {}),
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
        workflowVersionId: context.workflow_id,
        workflowVersion: targetWorkflowVersion,
        conditions: parseTriggerConditions(context.conditions),
        includeFromMe: context.include_from_me,
        enabled: context.trigger_enabled,
        messageEnabled: context.trigger_message_enabled,
        idleEnabled: context.trigger_idle_enabled,
        scheduledEnabled: context.trigger_scheduled_enabled,
        createdAt: context.trigger_created_at.toISOString(),
        updatedAt: context.trigger_updated_at.toISOString(),
        definition: parseWorkflowDefinition(targetDefinition),
      };
      return {
        status: "created",
        execution: executionRecord(recoveryRow),
        trigger,
        envelope,
      };
    });
  }

  async closeRecoveryQueue(): Promise<{ closedCount: number }> {
    // One statement closes the visible queue atomically. PostgreSQL rechecks
    // eligibility after concurrent updates; running executions are excluded.
    const result = await this.db
      .updateTable("workflow_executions")
      .set({
        status: "closed",
        current_node_id: null,
        next_retry_at: null,
        completed_at: sql`COALESCE(completed_at, NOW())`,
      })
      .where("status", "in", ["retrying", "failed", "dead-lettered"])
      .executeTakeFirst();
    return { closedCount: Number(result.numUpdatedRows) };
  }

  async closeExecution(executionId: string): Promise<ExecutionCloseResult> {
    const updated = await this.db
      .updateTable("workflow_executions")
      .set({
        status: "closed",
        current_node_id: null,
        next_retry_at: null,
        completed_at: sql`COALESCE(completed_at, NOW())`,
      })
      .where("id", "=", executionId)
      .where("status", "in", ["retrying", "failed", "dead-lettered"])
      .returning("id")
      .executeTakeFirst();
    if (updated === undefined) {
      const exists = await this.db
        .selectFrom("workflow_executions")
        .select("id")
        .where("id", "=", executionId)
        .executeTakeFirst();
      return exists === undefined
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
    const result = await this.db
      .updateTable("workflow_executions")
      .set({
        status: "running",
        current_node_id: nodeId,
        started_at: sql`COALESCE(started_at, NOW())`,
        next_retry_at: null,
      })
      .where("id", "=", executionId)
      .where("startup_closure", "is", null)
      .executeTakeFirst();
    if (result.numUpdatedRows === 0n) {
      throw new Error("WORKFLOW_EXECUTION_CLOSED");
    }
  }

  async recordContextSnapshot(
    executionId: string,
    snapshot: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.db
      .updateTable("workflow_executions")
      .set({
        context_snapshot: sql`COALESCE(context_snapshot, '{}'::jsonb) || ${JSON.stringify(snapshot)}::jsonb`,
      })
      .where("id", "=", executionId)
      .execute();
  }

  async markExecutionRetrying(
    executionId: string,
    nodeId: string,
    nextRetryAt: Date,
    errorCode: string,
  ): Promise<void> {
    await this.db
      .updateTable("workflow_executions")
      .set({
        status: "retrying",
        current_node_id: nodeId,
        next_retry_at: nextRetryAt,
        error_code: errorCode,
      })
      .where("id", "=", executionId)
      .where("startup_closure", "is", null)
      .execute();
  }

  async resumeExecutionRetry(
    executionId: string,
    nodeId: string,
    expectedNextRetryAt: Date,
  ): Promise<boolean> {
    const resumed = await this.db
      .updateTable("workflow_executions")
      .set({
        status: "running",
        started_at: sql`COALESCE(started_at, NOW())`,
        next_retry_at: null,
      })
      .where("id", "=", executionId)
      .where("status", "=", "retrying")
      .where("current_node_id", "=", nodeId)
      .where("next_retry_at", "=", expectedNextRetryAt)
      .returning("id")
      .executeTakeFirst();
    return resumed !== undefined;
  }

  async finishExecution(
    executionId: string,
    status: "succeeded" | "skipped" | "failed" | "dead-lettered",
    error?: { code: string; summary: string },
  ): Promise<void> {
    await this.db
      .updateTable("workflow_executions")
      .set({
        status,
        current_node_id: null,
        completed_at: sql`NOW()`,
        next_retry_at: null,
        error_code: error?.code ?? null,
        error_summary: error?.summary ?? null,
      })
      .where("id", "=", executionId)
      .where("startup_closure", "is", null)
      .execute();
  }

  async startNodeExecution(input: {
    executionId: string;
    node: WorkflowNode;
    attempt: number;
    inputSummary: Readonly<Record<string, unknown>>;
  }): Promise<string> {
    const id = randomUUID();
    const inserted = await sql`
      INSERT INTO node_executions (
        id, execution_id, node_id, node_type, node_version, attempt, status, input_summary
      ) SELECT ${id}, ${input.executionId}, ${input.node.id}, ${input.node.type},
        ${input.node.version}, ${input.attempt}, 'running', ${JSON.stringify(input.inputSummary)}::jsonb
      FROM workflow_executions WHERE id = ${input.executionId} AND startup_closure IS NULL
    `.execute(this.db);
    if (!inserted.numAffectedRows) {
      throw new Error("WORKFLOW_EXECUTION_CLOSED");
    }
    return id;
  }

  async finishNodeExecution(input: {
    nodeExecutionId: string;
    status: "succeeded" | "skipped" | "failed";
    outputSummary?: Readonly<Record<string, unknown>>;
    error?: { code: string; summary: string; retryable: boolean };
  }): Promise<void> {
    await this.db
      .updateTable("node_executions")
      .set({
        status: input.status,
        output_summary: sql`${JSON.stringify(input.outputSummary ?? {})}::jsonb`,
        error_code: input.error?.code ?? null,
        error_summary:
          input.error === undefined ? null : summary(input.error.summary),
        retryable: input.error?.retryable ?? null,
        completed_at: sql`NOW()`,
        duration_ms: sql`GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000)::integer)`,
      })
      .where("id", "=", input.nodeExecutionId)
      .where("status", "=", "running")
      .execute();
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
    const inserted = await sql<{ id: string }>`
      INSERT INTO outbound_deliveries (
        id, execution_id, node_id, idempotency_key, provider,
        provider_chat_id, reply_to_provider_message_id, body_hash,
        provider_temp_guid, status
      ) SELECT ${id}, ${input.executionId}, ${input.nodeId}, ${input.idempotencyKey},
        'bluebubbles', ${input.providerChatId}, ${input.replyToProviderMessageId},
        ${input.bodyHash}, ${tempGuid}, 'pending'
      FROM workflow_executions WHERE id = ${input.executionId} AND startup_closure IS NULL
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id
    `.execute(this.db);
    const row = await this.db
      .selectFrom("outbound_deliveries")
      .selectAll()
      .where("idempotency_key", "=", input.idempotencyKey)
      .executeTakeFirst();
    if (row === undefined) {
      throw new Error("The outbound delivery could not be read.");
    }
    if (row.body_hash !== input.bodyHash) {
      throw new Error(
        "The outbound idempotency key was reused with different content.",
      );
    }
    return {
      delivery: deliveryRecord(row),
      created: inserted.rows.length === 1,
    };
  }

  async markDeliverySending(deliveryId: string): Promise<void> {
    const result = await this.db
      .updateTable("outbound_deliveries")
      .set({
        status: "sending",
        attempt_count: sql`attempt_count + 1`,
        error_code: null,
        error_summary: null,
        retryable: null,
        updated_at: sql`NOW()`,
      })
      .where("id", "=", deliveryId)
      .where("status", "in", ["pending", "failed"])
      .where("closed_at", "is", null)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("workflow_executions as e")
            .select(sql`1`.as("one"))
            .whereRef("e.id", "=", "outbound_deliveries.execution_id")
            .where("e.startup_closure", "is", null),
        ),
      )
      .executeTakeFirst();
    if (result.numUpdatedRows === 0n) {
      throw new Error("OUTBOUND_DELIVERY_NOT_SENDABLE");
    }
  }

  async confirmDelivery(
    deliveryId: string,
    providerMessageId: string | null,
  ): Promise<void> {
    if (providerMessageId === null) {
      await this.db
        .updateTable("outbound_deliveries")
        .set({
          status: "confirmed",
          provider_message_id: null,
          confirmed_at: sql`NOW()`,
          updated_at: sql`NOW()`,
          error_code: null,
          error_summary: null,
          retryable: null,
        })
        .where("id", "=", deliveryId)
        .execute();
      return;
    }

    await this.db.transaction().execute(async (trx) => {
      const target = await trx
        .selectFrom("outbound_deliveries")
        .select(["provider", "provider_chat_id"])
        .where("id", "=", deliveryId)
        .forUpdate()
        .executeTakeFirst();
      if (!target) return;

      await sql`SELECT pg_advisory_xact_lock(hashtext(${`outbound-receipt:${target.provider}:${target.provider_chat_id}`}), hashtext(${providerMessageId}))`.execute(
        trx,
      );
      const duplicate = await trx
        .selectFrom("outbound_deliveries")
        .select("id")
        .where("id", "<>", deliveryId)
        .where("provider", "=", target.provider)
        .where("provider_chat_id", "=", target.provider_chat_id)
        .where("provider_message_id", "=", providerMessageId)
        .limit(1)
        .executeTakeFirst();
      const duplicateFound = Boolean(duplicate);

      await trx
        .updateTable("outbound_deliveries")
        .set({
          status: "confirmed",
          provider_message_id: duplicateFound ? null : providerMessageId,
          confirmed_at: sql`NOW()`,
          updated_at: sql`NOW()`,
          error_code: duplicateFound ? DUPLICATE_RECEIPT_GUID_CODE : null,
          error_summary: duplicateFound ? DUPLICATE_RECEIPT_GUID_SUMMARY : null,
          retryable: duplicateFound ? false : null,
        })
        .where("id", "=", deliveryId)
        .execute();
    });
  }

  async failDelivery(
    deliveryId: string,
    status: "failed" | "unknown",
    error: { code: string; summary: string; retryable: boolean },
  ): Promise<void> {
    await this.db
      .updateTable("outbound_deliveries")
      .set({
        status,
        error_code: error.code,
        error_summary: summary(error.summary),
        retryable: error.retryable,
        updated_at: sql`NOW()`,
      })
      .where("id", "=", deliveryId)
      .execute();
  }

  async listExecutions(options: {
    limit: number;
    statuses?: readonly WorkflowExecutionStatus[];
    attention?: "unknown-outbound";
    cursor: { timestamp: Date; id: string } | null;
  }): Promise<readonly WorkflowExecutionRecord[]> {
    const statuses = options.statuses ?? [];
    const result = await this.pool.query<ExecutionRow>(
      `${executionListSelect}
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
    const rows = await this.db
      .selectFrom("ai_provider_attempts")
      .select(["execution_id", "model"])
      .where(
        "execution_id",
        "in",
        records.map((record) => record.id),
      )
      .where(sql<boolean>`BTRIM(model) <> ''`)
      .groupBy(["execution_id", "model"])
      .orderBy("execution_id", "asc")
      .orderBy(sql`MIN(created_at)`, "asc")
      .orderBy(sql`model COLLATE "C"`, "asc")
      .execute();
    for (const row of rows) {
      if (row.execution_id === null) continue;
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
    const ids = records.map((record) => record.id);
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
         FROM ai_provider_attempts WHERE execution_id = ANY($1::uuid[])
         UNION ALL
         SELECT execution_id, 'tools' AS category, duration_ms
         FROM ai_tool_executions WHERE execution_id = ANY($1::uuid[])
         UNION ALL
         SELECT execution_id,
           CASE WHEN node_type = 'reply' THEN 'delivery' ELSE 'otherNodes' END AS category,
           CASE WHEN status <> 'running' AND duration_ms >= 0
             AND error_code IS DISTINCT FROM 'WORKFLOW_PROCESS_INTERRUPTED'
             AND NOT EXISTS (
               SELECT 1 FROM workflow_executions closed
               WHERE closed.id = n.execution_id AND closed.startup_closure IS NOT NULL
                 AND n.completed_at = (closed.startup_closure->>'closedAt')::timestamptz
             ) THEN duration_ms END AS duration_ms
         FROM node_executions n WHERE execution_id = ANY($1::uuid[]) AND node_type <> 'ai-chat'
       ) trace GROUP BY execution_id, category`,
      [ids],
    );
    for (const record of records) {
      const categories: Partial<ExecutionTiming["categories"]> = {};
      for (const row of result.rows.filter(
        (row) => row.execution_id === record.id,
      )) {
        categories[row.category] = {
          durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
          count: row.count,
          recordedCount: row.recorded_count,
        };
      }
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
       -- inbound event -> (provider, external_event_id) unique index.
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
      this.db
        .selectFrom("node_executions")
        .selectAll()
        .where("execution_id", "=", executionId)
        .orderBy("started_at", "asc")
        .orderBy("id", "asc")
        .execute(),
      this.db
        .selectFrom("outbound_deliveries")
        .selectAll()
        .where("execution_id", "=", executionId)
        .orderBy("created_at", "asc")
        .orderBy("id", "asc")
        .execute(),
    ]);
    const row = execution.rows[0];
    if (row === undefined) return null;
    const record = executionRecord(row);
    const timings = await this.loadExecutionTimings([record]);
    return {
      ...record,
      timing: timings.get(row.id)!,
      nodes: nodes.map(nodeExecutionRecord),
      deliveries: deliveries.map(deliveryRecord),
    };
  }

  async getRuntimeSummary(
    staleRetryBefore: Date,
    last24hSince: Date = new Date(Date.now() - 24 * 60 * 60 * 1_000),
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
        last_24h: string;
        oldest_dead_letter_at: Date | null;
      }>(
        // One index range per status on workflow_executions_status_idx
        // (status, created_at DESC) plus workflow_executions_created_at_idx
        // for the 24-hour execution count instead of a sequential scan.
        `SELECT
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'created') AS created,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'running') AS running,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'retrying') AS retrying,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'failed') AS failed,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'dead-lettered') AS dead_lettered,
           (SELECT COUNT(*) FROM workflow_executions WHERE status = 'closed') AS closed,
           (SELECT COUNT(*) FROM workflow_executions
             WHERE status = 'retrying' AND next_retry_at <= $1) AS stale_retrying,
           (SELECT COUNT(*) FROM workflow_executions
             WHERE created_at >= $2) AS last_24h,
           (SELECT MIN(created_at) FROM workflow_executions
             WHERE status = 'dead-lettered') AS oldest_dead_letter_at`,
        [staleRetryBefore.toISOString(), last24hSince.toISOString()],
      ),
      this.pool.query<{ sending: string; unknown: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE d.status = 'sending') AS sending,
           COUNT(*) FILTER (WHERE d.status = 'unknown' AND d.closed_at IS NULL AND d.kind IN ('text','generated_image') AND (e.status IS DISTINCT FROM 'closed' OR e.startup_closure IS NOT NULL)) AS unknown
         FROM outbound_deliveries d
         LEFT JOIN workflow_executions e ON e.id = d.execution_id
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
        last24h: Number(execution?.last_24h ?? 0),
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
    return areAllMigrationsApplied(this.pool);
  }

  async close(): Promise<void> {
    await Promise.all([this.db.destroy(), this.replyWakeDb.destroy()]);
  }

  private async getTrigger(triggerId: string): Promise<TriggerRecord | null> {
    const row = await selectTriggers(this.db)
      .where("t.id", "=", triggerId)
      .where("t.deleted_at", "is", null)
      .executeTakeFirst();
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
