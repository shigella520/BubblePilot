import { randomUUID } from "node:crypto";

import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import type { Pool } from "pg";

import { createKysely, type Database } from "../shared/kysely.js";
import { createPostgresPool } from "../shared/postgres-pool.js";
import { SettingsCipher } from "../shared/settings-cipher.js";

import type { AiMutationResult, AiRepository } from "./ai-repository.js";
import {
  aiRouteDegradePolicySchema,
  aiRouteRetryPolicySchema,
  type AiAttemptRecordInput,
  type AiCallDiagnostics,
  type AiCandidate,
  type AiCandidateSelection,
  type AiFailureCategory,
  type AiImageInputRecordInput,
  type AiImageInputView,
  type AiProviderAttemptView,
  type AiProviderCapabilityProbe,
  type AiProviderConfiguration,
  type AiProviderHealth,
  type AiProviderHealthState,
  type AiProviderRecord,
  type AiProviderRouteRecord,
  type AiRouteConfiguration,
  type AiRouteSnapshot,
  type AiRouteTraceRecordInput,
  type AiRouteTraceView,
  type AiToolExecutionRecordInput,
  type AiToolExecutionView,
  type AiUsageHours,
  type AiUsageMetrics,
  type AiUsageReport,
} from "./ai-types.js";

type DbOrTrx = Kysely<Database> | Transaction<Database>;
type ProviderRow = Selectable<Database["ai_providers"]>;
type HealthRow = Selectable<Database["ai_provider_health"]>;
type AttemptRow = Selectable<Database["ai_provider_attempts"]>;
type RouteTraceRow = Selectable<Database["ai_route_traces"]>;

interface UsageRow {
  provider_id: string;
  provider_name: string;
  period: "today" | "week" | "month";
  request_count: string;
  succeeded_request_count: string;
  failed_request_count: string;
  prompt_tokens: string;
  completion_tokens: string;
  reasoning_tokens: string;
  total_tokens: string;
  cached_prompt_tokens: string;
  cache_eligible_prompt_tokens: string;
  all_prompt_tokens: string;
}

interface UsageSeriesRow extends Omit<UsageRow, "period"> {
  bucket_start: Date;
}

const defaultCapabilities = {
  functionCalling: false,
  hostedWebSearch: false,
  imageInput: false,
};

function selectRoutes(db: DbOrTrx) {
  return db
    .selectFrom("ai_provider_routes as r")
    .innerJoin(
      "ai_provider_route_versions as rv",
      "rv.id",
      "r.current_version_id",
    )
    .leftJoin("ai_provider_route_members as m", "m.route_version_id", "rv.id")
    .select([
      "r.id",
      "r.name",
      "r.enabled",
      "rv.id as version_id",
      "rv.version",
      "rv.fallback_enabled",
      "rv.retry_policy",
      "rv.degrade_policy",
      sql<
        string[]
      >`COALESCE(ARRAY_AGG(m.provider_id ORDER BY m.position) FILTER (WHERE m.provider_id IS NOT NULL), ARRAY[]::uuid[])`.as(
        "provider_ids",
      ),
      "r.created_at",
      "r.updated_at",
    ]);
}

function providerRecord(
  row: ProviderRow,
  cipher: SettingsCipher,
): AiProviderRecord {
  return {
    id: row.id,
    name: row.name,
    apiKind: row.api_kind as AiProviderRecord["apiKind"],
    baseUrl: row.base_url,
    model: row.model,
    secretRef: row.secret_ref,
    secret:
      row.encrypted_secret === null
        ? null
        : cipher.decrypt(row.encrypted_secret),
    parameters: row.parameters as AiProviderRecord["parameters"],
    requestTimeoutMs: row.request_timeout_ms,
    reasoningEffort: row.reasoning_effort as NonNullable<
      AiProviderRecord["reasoningEffort"]
    >,
    reasoningPassthrough: row.reasoning_passthrough as NonNullable<
      AiProviderRecord["reasoningPassthrough"]
    >,
    sessionAffinity: row.session_affinity as NonNullable<
      AiProviderRecord["sessionAffinity"]
    >,
    toolSchemaMode: row.tool_schema_mode as NonNullable<
      AiProviderRecord["toolSchemaMode"]
    >,
    enabled: row.enabled,
    capabilities: row.capabilities as NonNullable<
      AiProviderRecord["capabilities"]
    >,
    capabilityProbe: row.capability_probe as NonNullable<
      AiProviderRecord["capabilityProbe"]
    >,
    sortOrder: row.sort_order,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function healthRecord(row: HealthRow): AiProviderHealth {
  return {
    providerId: row.provider_id,
    state: row.state as AiProviderHealthState,
    consecutiveFailures: row.consecutive_failures,
    degradedUntil: row.degraded_until?.toISOString() ?? null,
    lastSuccessAt: row.last_success_at?.toISOString() ?? null,
    lastFailureAt: row.last_failure_at?.toISOString() ?? null,
    lastErrorCode: row.last_error_code,
    version: row.version,
    updatedAt: row.updated_at.toISOString(),
  };
}

function routeRecord(row: {
  id: string;
  name: string;
  enabled: boolean;
  version_id: string;
  version: number;
  fallback_enabled: boolean;
  retry_policy: unknown;
  degrade_policy: unknown;
  provider_ids: string[];
  created_at: Date;
  updated_at: Date;
}): AiProviderRouteRecord {
  return {
    id: row.id,
    name: row.name,
    providerIds: row.provider_ids,
    fallbackEnabled: row.fallback_enabled,
    retryPolicy: aiRouteRetryPolicySchema.parse(row.retry_policy),
    degradePolicy: aiRouteDegradePolicySchema.parse(row.degrade_policy),
    enabled: row.enabled,
    versionId: row.version_id,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function attemptView(row: AttemptRow): AiProviderAttemptView {
  return {
    id: row.id,
    executionId: row.execution_id,
    purpose: row.purpose as AiAttemptRecordInput["purpose"],
    backgroundOperationId: row.background_operation_id,
    routeTraceId: row.route_trace_id,
    routePhase: (row.route_phase ?? "standard") as NonNullable<
      AiProviderAttemptView["routePhase"]
    >,
    nodeId: row.node_id ?? "",
    routeId: row.route_id,
    routeVersion: row.route_version,
    providerId: row.provider_id,
    providerName: row.provider_name,
    providerVersion: row.provider_version,
    model: row.model,
    agentTurn: row.agent_turn,
    round: row.round,
    sequence: row.sequence,
    status: row.status as AiProviderAttemptView["status"],
    selectionHealthState: row.selection_health_state as AiProviderHealthState,
    healthState: row.health_state as AiProviderHealthState,
    durationMs: row.duration_ms,
    errorCategory: row.error_category as AiFailureCategory | null,
    errorCode: row.error_code,
    retryable: row.retryable,
    fallbackAllowed: row.fallback_allowed,
    diagnostics:
      row.request_hash === null
        ? null
        : {
            clientRequestId: row.client_request_id,
            providerRequestId: row.provider_request_id,
            httpStatus: row.http_status,
            requestHash: row.request_hash,
            requestMessageCount: row.request_message_count ?? 0,
            requestCharacters: row.request_characters ?? 0,
            responseBytes: row.response_bytes,
            responseBodyHash: row.response_body_hash,
            responseFinishReason: row.response_finish_reason,
            responseContentCharacters: row.response_content_characters,
            responseReasoningCharacters: row.response_reasoning_characters,
            promptTokens: row.prompt_tokens,
            completionTokens: row.completion_tokens,
            reasoningTokens: row.reasoning_tokens,
            totalTokens: row.total_tokens,
            cachedPromptTokens: row.cached_prompt_tokens,
            cacheWritePromptTokens: row.cache_write_prompt_tokens,
            cacheMissPromptTokens: row.cache_miss_prompt_tokens,
            imageInputs:
              (row.image_inputs as AiCallDiagnostics["imageInputs"] | null) ??
              null,
            requestTrace:
              (row.request_trace as AiCallDiagnostics["requestTrace"] | null) ??
              null,
          },
    createdAt: row.created_at.toISOString(),
  };
}

function routeTraceView(row: RouteTraceRow): AiRouteTraceView {
  return {
    id: row.id,
    executionId: row.execution_id,
    backgroundOperationId: row.background_operation_id,
    purpose: row.purpose as AiRouteTraceRecordInput["purpose"],
    nodeId: row.node_id ?? "",
    routeId: row.route_id,
    routeName: row.route_name,
    routeVersion: row.route_version,
    agentTurn: row.agent_turn,
    phase: row.phase as AiRouteTraceRecordInput["phase"],
    requestRequirements:
      row.request_requirements as AiRouteTraceRecordInput["requestRequirements"],
    fallbackEnabled: row.fallback_enabled,
    maxRounds: row.max_rounds,
    candidateDecisions:
      row.candidate_decisions as AiRouteTraceRecordInput["candidateDecisions"],
    terminalStatus:
      row.terminal_status as AiRouteTraceRecordInput["terminalStatus"],
    terminalCode: row.terminal_code,
    durationMs: row.duration_ms,
    createdAt: row.created_at.toISOString(),
  };
}

const emptyUsageMetrics = (): AiUsageMetrics => ({
  requestCount: 0,
  succeededRequestCount: 0,
  failedRequestCount: 0,
  promptTokens: 0,
  completionTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
  cachedPromptTokens: null,
  cacheEligiblePromptTokens: 0,
  cacheHitRate: null,
  cacheDataCoverage: null,
});

function usageNumber(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function usageMetrics(row: UsageRow | UsageSeriesRow): AiUsageMetrics {
  const promptTokens = usageNumber(row.prompt_tokens);
  const eligible = usageNumber(row.cache_eligible_prompt_tokens);
  const cached = usageNumber(row.cached_prompt_tokens);
  const allPromptTokens = usageNumber(row.all_prompt_tokens);
  return {
    requestCount: usageNumber(row.request_count),
    succeededRequestCount: usageNumber(row.succeeded_request_count),
    failedRequestCount: usageNumber(row.failed_request_count),
    promptTokens,
    completionTokens: usageNumber(row.completion_tokens),
    reasoningTokens: usageNumber(row.reasoning_tokens),
    totalTokens: usageNumber(row.total_tokens),
    cachedPromptTokens: eligible === 0 ? null : cached,
    cacheEligiblePromptTokens: eligible,
    cacheHitRate: eligible === 0 ? null : cached / eligible,
    cacheDataCoverage:
      allPromptTokens === 0 ? null : Math.min(1, eligible / allPromptTokens),
  };
}

const usagePeriods = [
  ["today", 1],
  ["week", 2],
  ["month", 3],
] as const;
const cacheEligible =
  "a.cached_prompt_tokens IS NOT NULL AND a.prompt_tokens IS NOT NULL";
// Same metrics as the per-bucket series; `filter` narrows within a period.
const usageMetricColumns: readonly {
  name: string;
  sql: string;
  filter?: string;
}[] = [
  { name: "request_count", sql: "COUNT(*)" },
  {
    name: "succeeded_request_count",
    sql: "COUNT(*)",
    filter: "a.status = 'succeeded'",
  },
  {
    name: "failed_request_count",
    sql: "COUNT(*)",
    filter: "a.status = 'failed'",
  },
  { name: "prompt_tokens", sql: "SUM(a.prompt_tokens)" },
  { name: "completion_tokens", sql: "SUM(a.completion_tokens)" },
  { name: "reasoning_tokens", sql: "SUM(a.reasoning_tokens)" },
  {
    name: "total_tokens",
    sql: "SUM(COALESCE(a.total_tokens, COALESCE(a.prompt_tokens, 0) + COALESCE(a.completion_tokens, 0)))",
  },
  {
    name: "cached_prompt_tokens",
    sql: "SUM(a.cached_prompt_tokens)",
    filter: cacheEligible,
  },
  {
    name: "cache_eligible_prompt_tokens",
    sql: "SUM(a.prompt_tokens)",
    filter: cacheEligible,
  },
  { name: "all_prompt_tokens", sql: "SUM(a.prompt_tokens)" },
];

/**
 * Today/week/month totals per provider ($1 = now, $2 = time zone). One range
 * scan from the earliest period start (a week can start before the month),
 * split into periods with FILTER, then one row per provider and period.
 */
export const aiUsagePeriodSql = `WITH bounds AS (
  SELECT
    date_trunc('day', $1::timestamptz AT TIME ZONE $2) AT TIME ZONE $2 AS today_start,
    date_trunc('week', $1::timestamptz AT TIME ZONE $2) AT TIME ZONE $2 AS week_start,
    date_trunc('month', $1::timestamptz AT TIME ZONE $2) AT TIME ZONE $2 AS month_start
), totals AS (
  SELECT a.provider_id,
    ${usagePeriods
      .flatMap(([period]) =>
        usageMetricColumns.map(
          (metric) =>
            `${metric.sql} FILTER (WHERE a.created_at >= b.${period}_start${metric.filter ? ` AND ${metric.filter}` : ""}) AS ${period}_${metric.name}`,
        ),
      )
      .join(",\n    ")}
  FROM bounds b
  JOIN ai_provider_attempts a
    ON a.created_at >= LEAST(b.today_start, b.week_start, b.month_start)
   AND a.created_at <= $1::timestamptz
  GROUP BY a.provider_id
)
SELECT p.id AS provider_id, p.name AS provider_name, v.period,
  ${usageMetricColumns.map((metric) => `v.${metric.name}::text AS ${metric.name}`).join(", ")}
FROM ai_providers p
LEFT JOIN totals t ON t.provider_id = p.id
CROSS JOIN LATERAL (VALUES
  ${usagePeriods
    .map(
      ([period, order]) =>
        `('${period}', ${order}, ${usageMetricColumns.map((metric) => `COALESCE(t.${period}_${metric.name}, 0)`).join(", ")})`,
    )
    .join(",\n  ")}
) AS v(period, period_order, ${usageMetricColumns.map((metric) => metric.name).join(", ")})
WHERE p.deleted_at IS NULL
ORDER BY p.sort_order, p.id, v.period_order`;

function usageBucketMinutes(hours: AiUsageHours): 1 | 5 | 15 | 30 {
  if (hours === 1) return 1;
  if (hours === 6) return 5;
  if (hours === 48) return 30;
  return 15;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

function conflict<T>(reason: string): AiMutationResult<T> {
  return { status: "conflict", reason };
}

export class PostgresAiRepository implements AiRepository {
  private readonly pool: Pool;
  private readonly db: Kysely<Database>;
  private readonly cipher: SettingsCipher;

  constructor(
    databaseUrl: string,
    settingsEncryptionKey?: string,
    queryTimeoutMs?: number,
  ) {
    this.pool = createPostgresPool(databaseUrl, 10, queryTimeoutMs);
    this.db = createKysely(this.pool);
    this.cipher = new SettingsCipher(
      settingsEncryptionKey ??
        process.env.API_ACCESS_TOKEN ??
        "legacy-ai-provider-key",
    );
  }

  async listProviders(): Promise<readonly AiProviderRecord[]> {
    const rows = await this.db
      .selectFrom("ai_providers")
      .selectAll()
      .where("deleted_at", "is", null)
      .orderBy("sort_order", "asc")
      .orderBy("id", "asc")
      .execute();
    return rows.map((row) => providerRecord(row, this.cipher));
  }

  async getProvider(providerId: string): Promise<AiProviderRecord | null> {
    const row = await this.db
      .selectFrom("ai_providers")
      .selectAll()
      .where("id", "=", providerId)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    return row === undefined ? null : providerRecord(row, this.cipher);
  }

  async createProvider(
    configuration: AiProviderConfiguration,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        await sql`LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE`.execute(
          trx,
        );
        const order = await trx
          .selectFrom("ai_providers")
          .select([
            sql<number>`COALESCE(MAX(sort_order), 0) + 100`.as("sort_order"),
            sql<number>`COUNT(*)::integer`.as("provider_count"),
          ])
          .where("deleted_at", "is", null)
          .executeTakeFirst();
        if ((order?.provider_count ?? 0) >= 100) {
          return conflict("At most 100 active AI providers can be configured.");
        }
        const id = randomUUID();
        const row = await trx
          .insertInto("ai_providers")
          .values({
            id,
            name: configuration.name,
            api_kind: configuration.apiKind,
            base_url: configuration.baseUrl,
            model: configuration.model,
            secret_ref: configuration.secretRef ?? "",
            encrypted_secret:
              configuration.secret === undefined ||
              configuration.secret === null
                ? null
                : this.cipher.encrypt(configuration.secret),
            parameters: sql`${JSON.stringify(configuration.parameters)}::jsonb`,
            request_timeout_ms: configuration.requestTimeoutMs,
            reasoning_effort: configuration.reasoningEffort ?? "default",
            reasoning_passthrough:
              configuration.reasoningPassthrough ?? "disabled",
            session_affinity: configuration.sessionAffinity ?? "disabled",
            enabled: configuration.enabled,
            sort_order: order?.sort_order ?? 100,
            capabilities: sql`${JSON.stringify(configuration.capabilities ?? defaultCapabilities)}::jsonb`,
            tool_schema_mode: configuration.toolSchemaMode ?? "strict",
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("ai_provider_health")
          .values({ provider_id: id })
          .execute();
        return { status: "ok", value: providerRecord(row, this.cipher) };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return conflict("An active AI provider already uses this name.");
      }
      throw error;
    }
  }

  async updateProvider(
    providerId: string,
    expectedVersion: number,
    configuration: AiProviderConfiguration,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    try {
      const encryptedSecret =
        configuration.secret === undefined || configuration.secret === null
          ? null
          : this.cipher.encrypt(configuration.secret);
      const row = await this.db
        .updateTable("ai_providers")
        .set({
          name: configuration.name,
          api_kind: configuration.apiKind,
          base_url: configuration.baseUrl,
          model: configuration.model,
          secret_ref: configuration.secretRef ?? "",
          encrypted_secret: sql`COALESCE(${encryptedSecret}, encrypted_secret)`,
          parameters: sql`${JSON.stringify(configuration.parameters)}::jsonb`,
          request_timeout_ms: configuration.requestTimeoutMs,
          enabled: configuration.enabled,
          capabilities: sql`${JSON.stringify(configuration.capabilities ?? defaultCapabilities)}::jsonb`,
          session_affinity: configuration.sessionAffinity ?? "disabled",
          reasoning_effort: configuration.reasoningEffort ?? "default",
          tool_schema_mode: configuration.toolSchemaMode ?? "strict",
          reasoning_passthrough:
            configuration.reasoningPassthrough ?? "disabled",
          version: sql`version + 1`,
          updated_at: sql`NOW()`,
        })
        .where("id", "=", providerId)
        .where("version", "=", expectedVersion)
        .where("deleted_at", "is", null)
        .returningAll()
        .executeTakeFirst();
      if (row !== undefined) {
        return { status: "ok", value: providerRecord(row, this.cipher) };
      }
      return this.providerMutationMiss(providerId);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return conflict("An active AI provider already uses this name.");
      }
      throw error;
    }
  }

  async setProviderEnabled(
    providerId: string,
    expectedVersion: number,
    enabled: boolean,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    const row = await this.db
      .updateTable("ai_providers")
      .set({ enabled, version: sql`version + 1`, updated_at: sql`NOW()` })
      .where("id", "=", providerId)
      .where("version", "=", expectedVersion)
      .where("deleted_at", "is", null)
      .returningAll()
      .executeTakeFirst();
    return row === undefined
      ? this.providerMutationMiss(providerId)
      : { status: "ok", value: providerRecord(row, this.cipher) };
  }

  async reorderProviders(
    providers: readonly { id: string; expectedVersion: number }[],
  ): Promise<AiMutationResult<readonly AiProviderRecord[]>> {
    return this.db.transaction().execute(async (trx) => {
      await sql`LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE`.execute(
        trx,
      );
      const current = await trx
        .selectFrom("ai_providers")
        .select(["id", "version"])
        .where("deleted_at", "is", null)
        .forUpdate()
        .execute();
      const expected = new Map(
        providers.map((provider) => [provider.id, provider.expectedVersion]),
      );
      if (
        expected.size !== providers.length ||
        current.length !== providers.length ||
        current.some((row) => expected.get(row.id) !== row.version)
      ) {
        return conflict("The AI provider order payload is stale.");
      }
      for (const [index, provider] of providers.entries()) {
        await trx
          .updateTable("ai_providers")
          .set({
            sort_order: (index + 1) * 100,
            version: sql`version + 1`,
            updated_at: sql`NOW()`,
          })
          .where("id", "=", provider.id)
          .execute();
      }
      const reordered = await trx
        .selectFrom("ai_providers")
        .selectAll()
        .where("deleted_at", "is", null)
        .orderBy("sort_order", "asc")
        .orderBy("id", "asc")
        .execute();
      return {
        status: "ok",
        value: reordered.map((row) => providerRecord(row, this.cipher)),
      };
    });
  }

  async deleteProvider(
    providerId: string,
    expectedVersion: number,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    return this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom("ai_providers")
        .selectAll()
        .where("id", "=", providerId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (existing === undefined) return { status: "not-found" };
      if (existing.version !== expectedVersion) {
        return conflict("The AI provider version is stale.");
      }
      const referenced = await trx
        .selectFrom("ai_provider_routes as r")
        .innerJoin(
          "ai_provider_route_members as m",
          "m.route_version_id",
          "r.current_version_id",
        )
        .select("r.id")
        .where("r.deleted_at", "is", null)
        .where("m.provider_id", "=", providerId)
        .limit(1)
        .executeTakeFirst();
      if (referenced !== undefined) {
        return conflict("The AI provider is referenced by an active route.");
      }
      const deleted = await trx
        .updateTable("ai_providers")
        .set({
          enabled: false,
          deleted_at: sql`NOW()`,
          updated_at: sql`NOW()`,
          version: sql`version + 1`,
        })
        .where("id", "=", providerId)
        .returningAll()
        .executeTakeFirst();
      return {
        status: "ok",
        value: providerRecord(deleted ?? existing, this.cipher),
      };
    });
  }

  async getProviderHealth(
    providerId: string,
  ): Promise<AiProviderHealth | null> {
    const row = await this.db
      .selectFrom("ai_provider_health")
      .selectAll()
      .where("provider_id", "=", providerId)
      .executeTakeFirst();
    return row === undefined ? null : healthRecord(row);
  }

  async resetProviderHealth(
    providerId: string,
  ): Promise<AiProviderHealth | null> {
    return this.db.transaction().execute(async (trx) => {
      const current = await this.lockHealth(trx, providerId);
      if (current === null) return null;
      await this.writeHealthEvent(
        trx,
        current.state as AiProviderHealthState,
        "healthy",
        providerId,
        "manual-reset",
        null,
      );
      const updated = await trx
        .updateTable("ai_provider_health")
        .set({
          state: "healthy",
          consecutive_failures: 0,
          degraded_until: null,
          half_open_claimed_at: null,
          last_error_code: null,
          version: sql`version + 1`,
          updated_at: sql`NOW()`,
        })
        .where("provider_id", "=", providerId)
        .returningAll()
        .executeTakeFirst();
      return healthRecord(updated ?? current);
    });
  }

  async updateProviderCapabilityProbe(
    providerId: string,
    probe: AiProviderCapabilityProbe,
  ): Promise<AiProviderRecord | null> {
    const row = await this.db
      .updateTable("ai_providers")
      .set({
        capability_probe: sql`${JSON.stringify(probe)}::jsonb`,
        updated_at: sql`NOW()`,
      })
      .where("id", "=", providerId)
      .where("deleted_at", "is", null)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : providerRecord(row, this.cipher);
  }

  async recordProviderSuccess(providerId: string): Promise<AiProviderHealth> {
    return this.db.transaction().execute(async (trx) => {
      const current = await this.requiredLockedHealth(trx, providerId);
      await this.writeHealthEvent(
        trx,
        current.state as AiProviderHealthState,
        "healthy",
        providerId,
        "request-succeeded",
        null,
      );
      const updated = await trx
        .updateTable("ai_provider_health")
        .set({
          state: "healthy",
          consecutive_failures: 0,
          degraded_until: null,
          half_open_claimed_at: null,
          last_success_at: sql`NOW()`,
          last_error_code: null,
          version: sql`version + 1`,
          updated_at: sql`NOW()`,
        })
        .where("provider_id", "=", providerId)
        .returningAll()
        .executeTakeFirst();
      return healthRecord(updated ?? current);
    });
  }

  async recordProviderFailure(input: {
    providerId: string;
    errorCode: string;
    countsForDegrade: boolean;
    failureThreshold: number;
    cooldownMs: number;
  }): Promise<AiProviderHealth> {
    return this.db.transaction().execute(async (trx) => {
      const current = await this.requiredLockedHealth(trx, input.providerId);
      const failures = input.countsForDegrade
        ? current.consecutive_failures + 1
        : current.consecutive_failures;
      // A half-open request is the single recovery probe. Any failed probe must
      // close the circuit again, even when the particular error category does
      // not normally contribute to the consecutive-failure threshold.
      const degrade =
        current.state === "half-open" ||
        (input.countsForDegrade && failures >= input.failureThreshold);
      const currentState = current.state as AiProviderHealthState;
      const nextState: AiProviderHealthState = degrade
        ? "degraded"
        : currentState;
      if (nextState !== currentState) {
        await this.writeHealthEvent(
          trx,
          currentState,
          nextState,
          input.providerId,
          currentState === "half-open"
            ? "half-open-probe-failed"
            : "failure-threshold",
          input.errorCode,
        );
      }
      const updated = await trx
        .updateTable("ai_provider_health")
        .set({
          state: nextState,
          consecutive_failures: failures,
          degraded_until: degrade
            ? sql`NOW() + (${input.cooldownMs} * INTERVAL '1 millisecond')`
            : sql`degraded_until`,
          half_open_claimed_at: degrade ? null : sql`half_open_claimed_at`,
          last_failure_at: sql`NOW()`,
          last_error_code: input.errorCode,
          version: sql`version + 1`,
          updated_at: sql`NOW()`,
        })
        .where("provider_id", "=", input.providerId)
        .returningAll()
        .executeTakeFirst();
      return healthRecord(updated ?? current);
    });
  }

  async listRoutes(): Promise<readonly AiProviderRouteRecord[]> {
    const rows = await selectRoutes(this.db)
      .where("r.deleted_at", "is", null)
      .groupBy(["r.id", "rv.id"])
      .orderBy("r.created_at", "desc")
      .orderBy("r.id", "asc")
      .execute();
    return rows.map(routeRecord);
  }

  async getRoute(routeId: string): Promise<AiProviderRouteRecord | null> {
    const row = await selectRoutes(this.db)
      .where("r.id", "=", routeId)
      .where("r.deleted_at", "is", null)
      .groupBy(["r.id", "rv.id"])
      .executeTakeFirst();
    return row === undefined ? null : routeRecord(row);
  }

  async createRoute(
    configuration: AiRouteConfiguration,
  ): Promise<AiMutationResult<AiProviderRouteRecord>> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        if (
          !(await this.validateRouteProviders(trx, configuration.providerIds))
        ) {
          return conflict("The route contains a missing AI provider.");
        }
        const routeId = randomUUID();
        const versionId = randomUUID();
        await trx
          .insertInto("ai_provider_routes")
          .values({
            id: routeId,
            name: configuration.name,
            enabled: configuration.enabled,
          })
          .execute();
        await trx
          .insertInto("ai_provider_route_versions")
          .values({
            id: versionId,
            route_id: routeId,
            version: 1,
            fallback_enabled: configuration.fallbackEnabled,
            retry_policy: sql`${JSON.stringify(configuration.retryPolicy)}::jsonb`,
            degrade_policy: sql`${JSON.stringify(configuration.degradePolicy)}::jsonb`,
          })
          .execute();
        await this.insertRouteMembers(
          trx,
          versionId,
          configuration.providerIds,
        );
        await trx
          .updateTable("ai_provider_routes")
          .set({ current_version_id: versionId })
          .where("id", "=", routeId)
          .execute();
        const route = await this.readRoute(trx, routeId);
        if (route === null) {
          throw new Error("The created AI provider route could not be read.");
        }
        return { status: "ok", value: route };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return conflict("An active AI provider route already uses this name.");
      }
      throw error;
    }
  }

  updateRoute(
    routeId: string,
    expectedVersion: number,
    configuration: AiRouteConfiguration,
  ): Promise<AiMutationResult<AiProviderRouteRecord>> {
    return this.mutateRoute(routeId, expectedVersion, configuration);
  }

  async setRouteEnabled(
    routeId: string,
    expectedVersion: number,
    enabled: boolean,
  ): Promise<AiMutationResult<AiProviderRouteRecord>> {
    const existing = await this.getRoute(routeId);
    if (existing === null) return { status: "not-found" };
    return this.mutateRoute(routeId, expectedVersion, {
      name: existing.name,
      providerIds: existing.providerIds,
      fallbackEnabled: existing.fallbackEnabled,
      retryPolicy: existing.retryPolicy,
      degradePolicy: existing.degradePolicy,
      enabled,
    });
  }

  async deleteRoute(
    routeId: string,
    expectedVersion: number,
  ): Promise<AiMutationResult<AiProviderRouteRecord>> {
    return this.db.transaction().execute(async (trx) => {
      const route = await this.readRoute(trx, routeId, true);
      if (route === null) return { status: "not-found" };
      if (route.version !== expectedVersion) {
        return conflict("The AI provider route version is stale.");
      }
      const ref = await sql`
        SELECT 1 WHERE EXISTS (
          SELECT 1
          FROM workflow_versions w
          INNER JOIN workflows workflow
            ON workflow.published_version_id = w.id
           AND workflow.status = 'active'
           AND workflow.deleted_at IS NULL
          CROSS JOIN LATERAL jsonb_array_elements(w.definition -> 'nodes') AS node
          WHERE node ->> 'type' = 'ai-chat'
            AND node -> 'config' ->> 'providerRouteId' = ${routeId}::text
        ) LIMIT 1
      `.execute(trx);
      if (ref.rows.length > 0) {
        return conflict("The AI provider route is used by an active workflow.");
      }
      await trx
        .updateTable("ai_provider_routes")
        .set({ enabled: false, deleted_at: sql`NOW()`, updated_at: sql`NOW()` })
        .where("id", "=", routeId)
        .execute();
      return { status: "ok", value: route };
    });
  }

  async getRouteSnapshot(routeId: string): Promise<AiRouteSnapshot | null> {
    const route = await this.getRoute(routeId);
    if (route === null || !route.enabled) return null;
    const providers =
      route.providerIds.length === 0
        ? await this.listProviders()
        : await this.providersByIds(route.providerIds);
    return {
      route,
      providers: providers.filter((provider) => provider.enabled),
    };
  }

  async selectCandidates(
    snapshot: AiRouteSnapshot,
  ): Promise<AiCandidateSelection> {
    if (snapshot.providers.length === 0) {
      return { candidates: [], unavailable: [], nextAvailableAt: null };
    }
    const ids = snapshot.providers.map((provider) => provider.id);
    const rows = await this.db
      .selectFrom("ai_provider_health")
      .selectAll()
      .where("provider_id", "in", ids)
      .execute();
    const byId = new Map(rows.map((row) => [row.provider_id, row]));
    const now = Date.now();
    const reclaimBefore = now - 120_000;
    const activeHalfOpen = rows.some(
      (row) =>
        row.state === "half-open" &&
        row.half_open_claimed_at !== null &&
        row.half_open_claimed_at.getTime() > reclaimBefore,
    );
    const eligible = activeHalfOpen
      ? undefined
      : snapshot.providers.find((provider) => {
          const row = byId.get(provider.id);
          return (
            row !== undefined &&
            ((row.state === "degraded" &&
              row.degraded_until !== null &&
              row.degraded_until.getTime() <= now) ||
              (row.state === "half-open" &&
                row.half_open_claimed_at !== null &&
                row.half_open_claimed_at.getTime() <= reclaimBefore))
          );
        });
    const candidates: AiCandidate[] = snapshot.providers.flatMap((provider) => {
      const row = byId.get(provider.id);
      return row !== undefined &&
        (row.state === "healthy" || provider.id === eligible?.id)
        ? [{ provider, healthState: row.state as AiProviderHealthState }]
        : [];
    });
    const selectedIds = new Set(candidates.map((c) => c.provider.id));
    const unavailable = snapshot.providers.flatMap((provider) => {
      if (selectedIds.has(provider.id)) return [];
      const row = byId.get(provider.id);
      if (row === undefined) return [];
      return [
        {
          candidate: {
            provider,
            healthState: row.state as AiProviderHealthState,
          },
          reason:
            row.state === "degraded" &&
            row.degraded_until !== null &&
            row.degraded_until.getTime() > now
              ? ("health-cooldown" as const)
              : ("probe-busy" as const),
        },
      ];
    });
    const nextAvailable = rows
      .flatMap((row) => {
        if (row.state === "degraded" && row.degraded_until !== null) {
          return [row.degraded_until.getTime()];
        }
        if (row.state === "half-open" && row.half_open_claimed_at !== null) {
          return [row.half_open_claimed_at.getTime() + 120_000];
        }
        return [];
      })
      .sort((left, right) => left - right)[0];
    return {
      candidates,
      unavailable,
      nextAvailableAt:
        nextAvailable === undefined || !Number.isFinite(nextAvailable)
          ? null
          : new Date(nextAvailable).toISOString(),
    };
  }

  async claimProviderProbe(
    providerId: string,
    candidateProviderIds: readonly string[],
  ): Promise<AiProviderHealth | null> {
    if (candidateProviderIds.length === 0) return null;
    return this.db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom("ai_provider_health")
        .selectAll()
        .where("provider_id", "in", candidateProviderIds)
        .orderBy("provider_id", "asc")
        .forUpdate()
        .execute();
      const now = Date.now();
      const reclaimBefore = now - 120_000;
      const activeHalfOpen = rows.some(
        (row) =>
          row.state === "half-open" &&
          row.half_open_claimed_at !== null &&
          row.half_open_claimed_at.getTime() > reclaimBefore,
      );
      const current = rows.find((row) => row.provider_id === providerId);
      const eligible =
        !activeHalfOpen &&
        current !== undefined &&
        ((current.state === "degraded" &&
          current.degraded_until !== null &&
          current.degraded_until.getTime() <= now) ||
          (current.state === "half-open" &&
            current.half_open_claimed_at !== null &&
            current.half_open_claimed_at.getTime() <= reclaimBefore));
      if (!eligible || current === undefined) return null;
      await this.writeHealthEvent(
        trx,
        current.state as AiProviderHealthState,
        "half-open",
        providerId,
        "cooldown-probe",
        current.last_error_code,
      );
      const updated = await trx
        .updateTable("ai_provider_health")
        .set({
          state: "half-open",
          half_open_claimed_at: sql`NOW()`,
          version: sql`version + 1`,
          updated_at: sql`NOW()`,
        })
        .where("provider_id", "=", providerId)
        .returningAll()
        .executeTakeFirst();
      return updated === undefined ? null : healthRecord(updated);
    });
  }

  async recordAttempt(input: AiAttemptRecordInput): Promise<void> {
    await this.db
      .insertInto("ai_provider_attempts")
      .values({
        id: randomUUID(),
        execution_id: input.executionId,
        node_id: input.nodeId,
        route_id: input.routeId,
        route_version: input.routeVersion,
        provider_id: input.providerId,
        provider_name: input.providerName,
        provider_version: input.providerVersion,
        model: input.model,
        agent_turn: input.agentTurn,
        round: input.round,
        sequence: input.sequence,
        status: input.status,
        health_state: input.healthState,
        selection_health_state: input.selectionHealthState,
        duration_ms: input.durationMs,
        error_category: input.errorCategory,
        error_code: input.errorCode,
        retryable: input.retryable,
        fallback_allowed: input.fallbackAllowed,
        client_request_id: input.diagnostics?.clientRequestId ?? null,
        provider_request_id: input.diagnostics?.providerRequestId ?? null,
        http_status: input.diagnostics?.httpStatus ?? null,
        request_hash: input.diagnostics?.requestHash ?? null,
        request_message_count: input.diagnostics?.requestMessageCount ?? null,
        request_characters: input.diagnostics?.requestCharacters ?? null,
        response_bytes: input.diagnostics?.responseBytes ?? null,
        response_body_hash: input.diagnostics?.responseBodyHash ?? null,
        response_finish_reason: input.diagnostics?.responseFinishReason ?? null,
        response_content_characters:
          input.diagnostics?.responseContentCharacters ?? null,
        response_reasoning_characters:
          input.diagnostics?.responseReasoningCharacters ?? null,
        prompt_tokens: input.diagnostics?.promptTokens ?? null,
        completion_tokens: input.diagnostics?.completionTokens ?? null,
        reasoning_tokens: input.diagnostics?.reasoningTokens ?? null,
        total_tokens: input.diagnostics?.totalTokens ?? null,
        cached_prompt_tokens: input.diagnostics?.cachedPromptTokens ?? null,
        cache_write_prompt_tokens:
          input.diagnostics?.cacheWritePromptTokens ?? null,
        cache_miss_prompt_tokens:
          input.diagnostics?.cacheMissPromptTokens ?? null,
        request_trace:
          input.diagnostics?.requestTrace == null
            ? null
            : sql`${JSON.stringify(input.diagnostics.requestTrace)}::jsonb`,
        purpose: input.purpose,
        background_operation_id: input.backgroundOperationId,
        route_trace_id: input.routeTraceId ?? null,
        route_phase: input.routePhase ?? "standard",
        image_inputs: input.diagnostics?.imageInputs
          ? sql`${JSON.stringify(input.diagnostics.imageInputs)}::jsonb`
          : null,
      })
      .execute();
  }

  async recordRouteTrace(input: AiRouteTraceRecordInput): Promise<void> {
    await this.db
      .insertInto("ai_route_traces")
      .values({
        id: input.id,
        execution_id: input.executionId,
        background_operation_id: input.backgroundOperationId,
        purpose: input.purpose,
        node_id: input.nodeId,
        route_id: input.routeId,
        route_name: input.routeName,
        route_version: input.routeVersion,
        agent_turn: input.agentTurn,
        phase: input.phase,
        request_requirements: sql`${JSON.stringify(input.requestRequirements)}::jsonb`,
        fallback_enabled: input.fallbackEnabled,
        max_rounds: input.maxRounds,
        candidate_decisions: sql`${JSON.stringify(input.candidateDecisions)}::jsonb`,
        terminal_status: input.terminalStatus,
        terminal_code: input.terminalCode,
        duration_ms: input.durationMs,
      })
      .execute();
  }

  async listRouteTraces(input: {
    executionId?: string;
    backgroundOperationIds?: readonly string[];
  }): Promise<readonly AiRouteTraceView[]> {
    const bgIds = input.backgroundOperationIds ?? [];
    if (input.executionId === undefined && bgIds.length === 0) return [];
    const rows = await this.db
      .selectFrom("ai_route_traces")
      .selectAll()
      .where((eb) => {
        const clauses = [];
        if (input.executionId !== undefined) {
          clauses.push(eb("execution_id", "=", input.executionId));
        }
        if (bgIds.length > 0) {
          clauses.push(eb("background_operation_id", "in", bgIds));
        }
        return eb.or(clauses);
      })
      .orderBy("created_at", "asc")
      .orderBy("id", "asc")
      .execute();
    return rows.map(routeTraceView);
  }

  async listAttempts(
    executionId: string,
    nodeId?: string,
  ): Promise<readonly AiProviderAttemptView[]> {
    const rows = await this.db
      .selectFrom("ai_provider_attempts")
      .selectAll()
      .where("execution_id", "=", executionId)
      .$if(nodeId !== undefined, (qb) => qb.where("node_id", "=", nodeId!))
      .orderBy("agent_turn", "asc")
      .orderBy("created_at", "asc")
      .orderBy("route_phase", "asc")
      .orderBy("round", "asc")
      .orderBy("sequence", "asc")
      .execute();
    return rows.map(attemptView);
  }

  async getUsage(input: {
    hours: AiUsageHours;
    timeZone: string;
    now: Date;
  }): Promise<AiUsageReport> {
    const bucketMinutes = usageBucketMinutes(input.hours);
    const [periodResult, seriesResult] = await Promise.all([
      this.pool.query<UsageRow>(aiUsagePeriodSql, [input.now, input.timeZone]),
      this.pool.query<UsageSeriesRow>(
        `WITH settings AS (
           SELECT
             make_interval(mins => $3::integer) AS bucket_width,
             date_bin(
               make_interval(mins => $3::integer),
               $1::timestamptz - make_interval(hours => $2::integer),
               '1970-01-01 00:00:00+00'::timestamptz
             ) AS first_bucket,
             date_bin(
               make_interval(mins => $3::integer),
               $1::timestamptz,
               '1970-01-01 00:00:00+00'::timestamptz
             ) AS last_bucket
         ), buckets AS (
           SELECT generated AS bucket_start
           FROM settings,
             generate_series(
               settings.first_bucket,
               settings.last_bucket,
               settings.bucket_width
             ) AS generated
         ), aggregated AS (
           SELECT
             date_bin(
               settings.bucket_width,
               a.created_at,
               '1970-01-01 00:00:00+00'::timestamptz
             ) AS bucket_start,
             a.provider_id,
             COUNT(a.id) AS request_count,
             COUNT(a.id) FILTER (WHERE a.status = 'succeeded')
               AS succeeded_request_count,
             COUNT(a.id) FILTER (WHERE a.status = 'failed')
               AS failed_request_count,
             COALESCE(SUM(a.prompt_tokens), 0) AS prompt_tokens,
             COALESCE(SUM(a.completion_tokens), 0) AS completion_tokens,
             COALESCE(SUM(a.reasoning_tokens), 0) AS reasoning_tokens,
             COALESCE(SUM(COALESCE(
               a.total_tokens,
               COALESCE(a.prompt_tokens, 0) + COALESCE(a.completion_tokens, 0)
             )), 0) AS total_tokens,
             COALESCE(SUM(a.cached_prompt_tokens)
               FILTER (WHERE a.cached_prompt_tokens IS NOT NULL
                 AND a.prompt_tokens IS NOT NULL), 0)
               AS cached_prompt_tokens,
             COALESCE(SUM(a.prompt_tokens)
               FILTER (WHERE a.cached_prompt_tokens IS NOT NULL
                 AND a.prompt_tokens IS NOT NULL), 0)
               AS cache_eligible_prompt_tokens,
             COALESCE(SUM(a.prompt_tokens), 0) AS all_prompt_tokens
           FROM settings
           JOIN ai_provider_attempts a
             ON a.created_at >= settings.first_bucket
            AND a.created_at < settings.last_bucket + settings.bucket_width
            AND a.created_at <= $1::timestamptz
           GROUP BY 1, 2
         )
         SELECT
           buckets.bucket_start,
           p.id AS provider_id,
           p.name AS provider_name,
           COALESCE(agg.request_count, 0)::text AS request_count,
           COALESCE(agg.succeeded_request_count, 0)::text
             AS succeeded_request_count,
           COALESCE(agg.failed_request_count, 0)::text AS failed_request_count,
           COALESCE(agg.prompt_tokens, 0)::text AS prompt_tokens,
           COALESCE(agg.completion_tokens, 0)::text AS completion_tokens,
           COALESCE(agg.reasoning_tokens, 0)::text AS reasoning_tokens,
           COALESCE(agg.total_tokens, 0)::text AS total_tokens,
           COALESCE(agg.cached_prompt_tokens, 0)::text AS cached_prompt_tokens,
           COALESCE(agg.cache_eligible_prompt_tokens, 0)::text
             AS cache_eligible_prompt_tokens,
           COALESCE(agg.all_prompt_tokens, 0)::text AS all_prompt_tokens
         FROM buckets
         CROSS JOIN ai_providers p
         LEFT JOIN aggregated agg
           ON agg.bucket_start = buckets.bucket_start
          AND agg.provider_id = p.id
         WHERE p.deleted_at IS NULL
         ORDER BY buckets.bucket_start, p.sort_order, p.id`,
        [input.now, input.hours, bucketMinutes],
      ),
    ]);

    const providers = new Map<string, string>();
    const periods = new Map<
      string,
      {
        providerId: string;
        providerName: string;
        today: AiUsageMetrics;
        week: AiUsageMetrics;
        month: AiUsageMetrics;
      }
    >();
    for (const row of periodResult.rows) {
      providers.set(row.provider_id, row.provider_name);
      const current = periods.get(row.provider_id) ?? {
        providerId: row.provider_id,
        providerName: row.provider_name,
        today: emptyUsageMetrics(),
        week: emptyUsageMetrics(),
        month: emptyUsageMetrics(),
      };
      current[row.period] = usageMetrics(row);
      periods.set(row.provider_id, current);
    }

    const series = new Map<
      string,
      {
        bucketStart: string;
        providers: Array<{ providerId: string } & AiUsageMetrics>;
      }
    >();
    for (const row of seriesResult.rows) {
      const bucketStart = row.bucket_start.toISOString();
      const current = series.get(bucketStart) ?? {
        bucketStart,
        providers: [],
      };
      current.providers.push({
        providerId: row.provider_id,
        ...usageMetrics(row),
      });
      series.set(bucketStart, current);
    }

    return {
      generatedAt: input.now.toISOString(),
      timeZone: input.timeZone,
      hours: input.hours,
      bucketMinutes,
      providers: [...providers].map(([id, name]) => ({ id, name })),
      periods: [...periods.values()],
      series: [...series.values()],
    };
  }

  async recordToolExecution(input: AiToolExecutionRecordInput): Promise<void> {
    await this.db
      .insertInto("ai_tool_executions")
      .values({
        id: randomUUID(),
        execution_id: input.executionId,
        node_id: input.nodeId,
        provider_id: input.providerId,
        tool_call_id: input.toolCallId,
        tool_name: input.toolName,
        status: input.status,
        duration_ms: input.durationMs,
        result_count: input.resultCount,
        query_hash: input.queryHash,
        error_code: input.errorCode,
        request_details:
          input.requestDetails === null
            ? null
            : sql`${JSON.stringify(input.requestDetails)}::jsonb`,
        response_details:
          input.responseDetails === null
            ? null
            : sql`${JSON.stringify(input.responseDetails)}::jsonb`,
      })
      .execute();
  }

  async listToolExecutions(
    executionId: string,
    nodeId?: string,
  ): Promise<readonly AiToolExecutionView[]> {
    const rows = await this.db
      .selectFrom("ai_tool_executions as t")
      .selectAll("t")
      .select(
        sql<string | null>`CASE WHEN t.tool_name = 'import_chat_attachment' THEN
          (SELECT m.attachments->(t.response_details->>'attachmentIndex')::int->>'fileName'
           FROM messages m JOIN chats c ON c.id = m.chat_id
           WHERE m.id::text = t.response_details->>'sourceMessageId'
             AND m.content_redacted_at IS NULL AND c.deleted_at IS NULL)
          ELSE NULL END`.as("attachment_filename"),
      )
      .where("t.execution_id", "=", executionId)
      .$if(nodeId !== undefined, (qb) => qb.where("t.node_id", "=", nodeId!))
      .orderBy("t.created_at", "asc")
      .orderBy("t.id", "asc")
      .execute();
    return rows.map((row) => {
      const responseDetails = row.response_details as Record<
        string,
        unknown
      > | null;
      return {
        id: row.id,
        executionId: row.execution_id,
        nodeId: row.node_id ?? "",
        providerId: row.provider_id,
        toolCallId: row.tool_call_id,
        toolName: row.tool_name,
        status: row.status as AiToolExecutionView["status"],
        durationMs: row.duration_ms,
        resultCount: row.result_count,
        queryHash: row.query_hash,
        errorCode: row.error_code,
        requestDetails: row.request_details as Record<string, unknown> | null,
        responseDetails:
          row.tool_name === "import_chat_attachment" && responseDetails
            ? { ...responseDetails, filename: row.attachment_filename }
            : responseDetails,
        createdAt: row.created_at.toISOString(),
      };
    });
  }

  async recordImageInput(input: AiImageInputRecordInput): Promise<void> {
    await this.db
      .insertInto("ai_image_inputs")
      .values({
        id: input.id ?? randomUUID(),
        execution_id: input.executionId,
        node_id: input.nodeId,
        source: input.source,
        source_hash: input.sourceHash,
        host_name: input.hostName,
        status: input.status,
        declared_mime_type: input.declaredMimeType,
        actual_mime_type: input.actualMimeType,
        bytes: input.bytes,
        duration_ms: input.durationMs,
        detail: input.detail,
        error_code: input.errorCode,
        diagnostics: input.diagnostics
          ? sql`${JSON.stringify(input.diagnostics)}::jsonb`
          : null,
      })
      .execute();
  }

  async listImageInputs(
    executionId: string,
    nodeId?: string,
  ): Promise<readonly AiImageInputView[]> {
    const rows = await this.db
      .selectFrom("ai_image_inputs")
      .selectAll()
      .where("execution_id", "=", executionId)
      .$if(nodeId !== undefined, (qb) => qb.where("node_id", "=", nodeId!))
      .orderBy("created_at", "asc")
      .orderBy("id", "asc")
      .execute();
    return rows.map((row) => ({
      id: row.id,
      diagnostics:
        (row.diagnostics as AiImageInputRecordInput["diagnostics"]) ?? null,
      executionId: row.execution_id,
      nodeId: row.node_id ?? "",
      source: row.source as AiImageInputView["source"],
      sourceHash: row.source_hash,
      hostName: row.host_name,
      status: row.status as AiImageInputView["status"],
      declaredMimeType: row.declared_mime_type,
      actualMimeType: row.actual_mime_type,
      bytes: row.bytes,
      durationMs: row.duration_ms,
      detail: row.detail as AiImageInputView["detail"],
      errorCode: row.error_code,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async isReady(): Promise<boolean> {
    try {
      const row = await this.db
        .selectFrom("schema_migrations")
        .select("name")
        .where("name", "=", "0018_ai_tool_executions.sql")
        .executeTakeFirst();
      return row !== undefined;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }

  private async providerMutationMiss(
    providerId: string,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    return (await this.getProvider(providerId)) === null
      ? { status: "not-found" }
      : conflict("The AI provider version is stale.");
  }

  private async providersByIds(
    providerIds: readonly string[],
  ): Promise<readonly AiProviderRecord[]> {
    if (providerIds.length === 0) return [];
    const rows = await this.db
      .selectFrom("ai_providers")
      .selectAll()
      .where("id", "in", providerIds)
      .where("deleted_at", "is", null)
      .execute();
    const byId = new Map(
      rows.map((row) => [row.id, providerRecord(row, this.cipher)]),
    );
    return providerIds.flatMap((id) => {
      const provider = byId.get(id);
      return provider === undefined ? [] : [provider];
    });
  }

  private async lockHealth(
    trx: Transaction<Database>,
    providerId: string,
  ): Promise<HealthRow | null> {
    const row = await trx
      .selectFrom("ai_provider_health")
      .selectAll()
      .where("provider_id", "=", providerId)
      .forUpdate()
      .executeTakeFirst();
    return row ?? null;
  }

  private async requiredLockedHealth(
    trx: Transaction<Database>,
    providerId: string,
  ): Promise<HealthRow> {
    const health = await this.lockHealth(trx, providerId);
    if (health === null) {
      throw new Error(`AI provider health '${providerId}' does not exist.`);
    }
    return health;
  }

  private async writeHealthEvent(
    trx: Transaction<Database>,
    fromState: AiProviderHealthState,
    toState: AiProviderHealthState,
    providerId: string,
    reason: string,
    errorCode: string | null,
  ): Promise<void> {
    if (fromState === toState) return;
    await trx
      .insertInto("ai_provider_health_events")
      .values({
        id: randomUUID(),
        provider_id: providerId,
        from_state: fromState,
        to_state: toState,
        reason,
        error_code: errorCode,
      })
      .execute();
  }

  private async validateRouteProviders(
    trx: Transaction<Database>,
    providerIds: readonly string[],
  ): Promise<boolean> {
    if (new Set(providerIds).size !== providerIds.length) return false;
    if (providerIds.length === 0) return true;
    const rows = await trx
      .selectFrom("ai_providers")
      .select("id")
      .where("id", "in", providerIds)
      .where("deleted_at", "is", null)
      .forShare()
      .execute();
    return rows.length === providerIds.length;
  }

  private async insertRouteMembers(
    trx: Transaction<Database>,
    versionId: string,
    providerIds: readonly string[],
  ): Promise<void> {
    if (providerIds.length === 0) return;
    await trx
      .insertInto("ai_provider_route_members")
      .values(
        providerIds.map((providerId, index) => ({
          route_version_id: versionId,
          provider_id: providerId,
          position: index + 1,
        })),
      )
      .execute();
  }

  private async mutateRoute(
    routeId: string,
    expectedVersion: number,
    configuration: AiRouteConfiguration,
  ): Promise<AiMutationResult<AiProviderRouteRecord>> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        const existing = await this.readRoute(trx, routeId, true);
        if (existing === null) return { status: "not-found" };
        if (existing.version !== expectedVersion) {
          return conflict("The AI provider route version is stale.");
        }
        if (
          !(await this.validateRouteProviders(trx, configuration.providerIds))
        ) {
          return conflict("The route contains a missing AI provider.");
        }
        await trx
          .updateTable("ai_provider_route_versions")
          .set({
            version: existing.version + 1,
            fallback_enabled: configuration.fallbackEnabled,
            retry_policy: sql`${JSON.stringify(configuration.retryPolicy)}::jsonb`,
            degrade_policy: sql`${JSON.stringify(configuration.degradePolicy)}::jsonb`,
          })
          .where("id", "=", existing.versionId)
          .execute();
        await trx
          .deleteFrom("ai_provider_route_members")
          .where("route_version_id", "=", existing.versionId)
          .execute();
        await this.insertRouteMembers(
          trx,
          existing.versionId,
          configuration.providerIds,
        );
        await trx
          .updateTable("ai_provider_routes")
          .set({
            name: configuration.name,
            enabled: configuration.enabled,
            updated_at: sql`NOW()`,
          })
          .where("id", "=", routeId)
          .execute();
        const updated = await this.readRoute(trx, routeId);
        if (updated === null) {
          throw new Error("The updated AI provider route could not be read.");
        }
        return { status: "ok", value: updated };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return conflict("An active AI provider route already uses this name.");
      }
      throw error;
    }
  }

  private async readRoute(
    trx: Transaction<Database>,
    routeId: string,
    lock = false,
  ): Promise<AiProviderRouteRecord | null> {
    if (lock) {
      await trx
        .selectFrom("ai_provider_routes")
        .select("id")
        .where("id", "=", routeId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
    }
    const row = await selectRoutes(trx)
      .where("r.id", "=", routeId)
      .where("r.deleted_at", "is", null)
      .groupBy(["r.id", "rv.id"])
      .executeTakeFirst();
    return row === undefined ? null : routeRecord(row);
  }
}
