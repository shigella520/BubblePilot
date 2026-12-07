import { randomUUID } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import type { AiMutationResult, AiRepository } from "./ai-repository.js";
import { SettingsCipher } from "../integrations/bluebubbles/settings-cipher.js";
import { createPostgresPool } from "../shared/postgres-pool.js";
import {
  aiRouteDegradePolicySchema,
  aiRouteRetryPolicySchema,
  type AiCallDiagnostics,
  type AiAttemptRecordInput,
  type AiCandidate,
  type AiCandidateSelection,
  type AiFailureCategory,
  type AiProviderAttemptView,
  type AiImageInputRecordInput,
  type AiImageInputView,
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

interface ProviderRow {
  id: string;
  name: string;
  api_kind: "chat-completions" | "responses";
  base_url: string;
  model: string;
  secret_ref: string;
  encrypted_secret: string | null;
  parameters: Record<string, string | number | boolean>;
  request_timeout_ms: number;
  reasoning_effort:
    | "default"
    | "none"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max";
  reasoning_passthrough: "disabled" | "same-provider";
  session_affinity: "disabled" | "session-id-header";
  tool_schema_mode: "strict" | "compatible";
  capabilities: {
    functionCalling: boolean;
    hostedWebSearch: boolean;
    imageInput: boolean;
  };
  capability_probe: {
    functionCalling: "verified" | "failed" | "unknown";
    hostedWebSearch: "verified" | "failed" | "unknown";
    imageInput: "verified" | "failed" | "unknown";
    checkedAt: string | null;
  };
  enabled: boolean;
  sort_order: number;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface HealthRow {
  provider_id: string;
  state: AiProviderHealthState;
  consecutive_failures: number;
  degraded_until: Date | null;
  half_open_claimed_at: Date | null;
  last_success_at: Date | null;
  last_failure_at: Date | null;
  last_error_code: string | null;
  version: number;
  updated_at: Date;
}

interface RouteRow {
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
}

interface AttemptRow {
  id: string;
  execution_id: string | null;
  purpose: AiAttemptRecordInput["purpose"];
  background_operation_id: string | null;
  route_trace_id: string | null;
  route_phase: AiAttemptRecordInput["routePhase"];
  node_id: string;
  route_id: string;
  route_version: number;
  provider_id: string;
  provider_name: string;
  provider_version: number;
  model: string;
  agent_turn: number;
  round: number;
  sequence: number;
  status: "succeeded" | "failed";
  selection_health_state: AiProviderHealthState;
  health_state: AiProviderHealthState;
  duration_ms: number;
  error_category: AiFailureCategory | null;
  error_code: string | null;
  retryable: boolean | null;
  fallback_allowed: boolean | null;
  client_request_id: string | null;
  provider_request_id: string | null;
  http_status: number | null;
  request_hash: string | null;
  request_message_count: number | null;
  request_characters: number | null;
  response_bytes: number | null;
  response_body_hash: string | null;
  response_finish_reason: string | null;
  response_content_characters: number | null;
  response_reasoning_characters: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  reasoning_tokens: number | null;
  total_tokens: number | null;
  cached_prompt_tokens: number | null;
  cache_write_prompt_tokens: number | null;
  cache_miss_prompt_tokens: number | null;
  image_inputs: AiCallDiagnostics["imageInputs"] | null;
  request_trace: AiCallDiagnostics["requestTrace"] | null;
  created_at: Date;
}

interface RouteTraceRow {
  id: string;
  execution_id: string | null;
  background_operation_id: string | null;
  purpose: AiRouteTraceRecordInput["purpose"];
  node_id: string;
  route_id: string;
  route_name: string | null;
  route_version: number | null;
  agent_turn: number;
  phase: AiRouteTraceRecordInput["phase"];
  request_requirements: AiRouteTraceRecordInput["requestRequirements"];
  fallback_enabled: boolean | null;
  max_rounds: number | null;
  candidate_decisions: AiRouteTraceRecordInput["candidateDecisions"];
  terminal_status: AiRouteTraceRecordInput["terminalStatus"];
  terminal_code: string | null;
  duration_ms: number;
  created_at: Date;
}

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

interface ToolExecutionRow {
  id: string;
  execution_id: string;
  node_id: string;
  provider_id: string;
  tool_call_id: string;
  tool_name: string;
  status: "succeeded" | "failed";
  duration_ms: number;
  result_count: number | null;
  query_hash: string;
  error_code: string | null;
  request_details: Record<string, unknown> | null;
  response_details: Record<string, unknown> | null;
  created_at: Date;
}

const providerSelect = `SELECT
  id, name, api_kind, base_url, model, secret_ref, encrypted_secret, parameters,
  request_timeout_ms, reasoning_effort, reasoning_passthrough, session_affinity, tool_schema_mode, enabled, sort_order, version, capabilities, capability_probe,
  created_at, updated_at
FROM ai_providers`;

const routeSelect = `SELECT
  r.id, r.name, r.enabled, rv.id AS version_id, rv.version,
  rv.fallback_enabled, rv.retry_policy, rv.degrade_policy,
  COALESCE(
    ARRAY_AGG(m.provider_id ORDER BY m.position)
      FILTER (WHERE m.provider_id IS NOT NULL),
    ARRAY[]::uuid[]
  ) AS provider_ids,
  r.created_at, r.updated_at
FROM ai_provider_routes r
INNER JOIN ai_provider_route_versions rv ON rv.id = r.current_version_id
LEFT JOIN ai_provider_route_members m ON m.route_version_id = rv.id`;

function providerRecord(
  row: ProviderRow,
  cipher: SettingsCipher,
): AiProviderRecord {
  return {
    id: row.id,
    name: row.name,
    apiKind: row.api_kind,
    baseUrl: row.base_url,
    model: row.model,
    secretRef: row.secret_ref,
    secret:
      row.encrypted_secret === null
        ? null
        : cipher.decrypt(row.encrypted_secret),
    parameters: row.parameters,
    requestTimeoutMs: row.request_timeout_ms,
    reasoningEffort: row.reasoning_effort,
    reasoningPassthrough: row.reasoning_passthrough,
    sessionAffinity: row.session_affinity,
    toolSchemaMode: row.tool_schema_mode,
    enabled: row.enabled,
    capabilities: row.capabilities,
    capabilityProbe: row.capability_probe,
    sortOrder: row.sort_order,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function healthRecord(row: HealthRow): AiProviderHealth {
  return {
    providerId: row.provider_id,
    state: row.state,
    consecutiveFailures: row.consecutive_failures,
    degradedUntil: row.degraded_until?.toISOString() ?? null,
    lastSuccessAt: row.last_success_at?.toISOString() ?? null,
    lastFailureAt: row.last_failure_at?.toISOString() ?? null,
    lastErrorCode: row.last_error_code,
    version: row.version,
    updatedAt: row.updated_at.toISOString(),
  };
}

function routeRecord(row: RouteRow): AiProviderRouteRecord {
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
    purpose: row.purpose,
    backgroundOperationId: row.background_operation_id,
    routeTraceId: row.route_trace_id,
    routePhase: row.route_phase ?? "standard",
    nodeId: row.node_id,
    routeId: row.route_id,
    routeVersion: row.route_version,
    providerId: row.provider_id,
    providerName: row.provider_name,
    providerVersion: row.provider_version,
    model: row.model,
    agentTurn: row.agent_turn,
    round: row.round,
    sequence: row.sequence,
    status: row.status,
    selectionHealthState: row.selection_health_state,
    healthState: row.health_state,
    durationMs: row.duration_ms,
    errorCategory: row.error_category,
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
            imageInputs: row.image_inputs ?? null,
            requestTrace: row.request_trace ?? null,
          },
    createdAt: row.created_at.toISOString(),
  };
}

function routeTraceView(row: RouteTraceRow): AiRouteTraceView {
  return {
    id: row.id,
    executionId: row.execution_id,
    backgroundOperationId: row.background_operation_id,
    purpose: row.purpose,
    nodeId: row.node_id,
    routeId: row.route_id,
    routeName: row.route_name,
    routeVersion: row.route_version,
    agentTurn: row.agent_turn,
    phase: row.phase,
    requestRequirements: row.request_requirements,
    fallbackEnabled: row.fallback_enabled,
    maxRounds: row.max_rounds,
    candidateDecisions: row.candidate_decisions,
    terminalStatus: row.terminal_status,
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
 * split into periods with FILTER, then one row per provider and period. Rows,
 * order and values match the former three-way join of periods × attempts.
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
  private readonly cipher: SettingsCipher;

  constructor(
    databaseUrl: string,
    settingsEncryptionKey?: string,
    queryTimeoutMs?: number,
  ) {
    this.pool = createPostgresPool(databaseUrl, 10, queryTimeoutMs);
    this.cipher = new SettingsCipher(
      settingsEncryptionKey ??
        process.env.API_ACCESS_TOKEN ??
        "legacy-ai-provider-key",
    );
  }

  async listProviders(): Promise<readonly AiProviderRecord[]> {
    const result = await this.pool.query<ProviderRow>(
      `${providerSelect}
       WHERE deleted_at IS NULL
       ORDER BY sort_order, id`,
    );
    return result.rows.map((row) => providerRecord(row, this.cipher));
  }

  async getProvider(providerId: string): Promise<AiProviderRecord | null> {
    const result = await this.pool.query<ProviderRow>(
      `${providerSelect} WHERE id = $1 AND deleted_at IS NULL`,
      [providerId],
    );
    const row = result.rows[0];
    return row === undefined ? null : providerRecord(row, this.cipher);
  }

  async createProvider(
    configuration: AiProviderConfiguration,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE");
      const order = await client.query<{
        sort_order: number;
        provider_count: number;
      }>(
        `SELECT COALESCE(MAX(sort_order), 0) + 100 AS sort_order,
                COUNT(*)::integer AS provider_count
         FROM ai_providers WHERE deleted_at IS NULL`,
      );
      if ((order.rows[0]?.provider_count ?? 0) >= 100) {
        await client.query("ROLLBACK");
        return conflict("At most 100 active AI providers can be configured.");
      }
      const id = randomUUID();
      await client.query(
        `INSERT INTO ai_providers (
           id, name, api_kind, base_url, model, secret_ref, encrypted_secret, parameters,
           request_timeout_ms, reasoning_effort, reasoning_passthrough, session_affinity, enabled, sort_order, capabilities, tool_schema_mode
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15::jsonb, $16)`,
        [
          id,
          configuration.name,
          configuration.apiKind,
          configuration.baseUrl,
          configuration.model,
          configuration.secretRef ?? "",
          configuration.secret === undefined || configuration.secret === null
            ? null
            : this.cipher.encrypt(configuration.secret),
          JSON.stringify(configuration.parameters),
          configuration.requestTimeoutMs,
          configuration.reasoningEffort ?? "default",
          configuration.reasoningPassthrough ?? "disabled",
          configuration.sessionAffinity ?? "disabled",
          configuration.enabled,
          order.rows[0]?.sort_order ?? 100,
          JSON.stringify(
            configuration.capabilities ?? {
              functionCalling: false,
              hostedWebSearch: false,
              imageInput: false,
            },
          ),
          configuration.toolSchemaMode ?? "strict",
        ],
      );
      await client.query(
        "INSERT INTO ai_provider_health (provider_id) VALUES ($1)",
        [id],
      );
      const provider = await this.readProvider(client, id);
      await client.query("COMMIT");
      if (provider === null) {
        throw new Error("The created AI provider could not be read.");
      }
      return { status: "ok", value: provider };
    } catch (error) {
      await client.query("ROLLBACK");
      if (isUniqueViolation(error)) {
        return conflict("An active AI provider already uses this name.");
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async updateProvider(
    providerId: string,
    expectedVersion: number,
    configuration: AiProviderConfiguration,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    try {
      const result = await this.pool.query<ProviderRow>(
        `UPDATE ai_providers SET
           name = $3, api_kind = $4, base_url = $5, model = $6,
           secret_ref = $7, encrypted_secret = COALESCE($11, encrypted_secret), parameters = $8::jsonb,
           request_timeout_ms = $9, enabled = $10,
           capabilities = $12::jsonb,
           session_affinity = $13,
           reasoning_effort = $14,
           tool_schema_mode = $15,
           reasoning_passthrough = $16,
           version = version + 1, updated_at = NOW()
         WHERE id = $1 AND version = $2 AND deleted_at IS NULL
        RETURNING id, name, api_kind, base_url, model, secret_ref, encrypted_secret, parameters,
                   request_timeout_ms, reasoning_effort, reasoning_passthrough, session_affinity, tool_schema_mode, enabled, sort_order, version, capabilities, capability_probe,
                   created_at, updated_at`,
        [
          providerId,
          expectedVersion,
          configuration.name,
          configuration.apiKind,
          configuration.baseUrl,
          configuration.model,
          configuration.secretRef ?? "",
          JSON.stringify(configuration.parameters),
          configuration.requestTimeoutMs,
          configuration.enabled,
          configuration.secret === undefined || configuration.secret === null
            ? null
            : this.cipher.encrypt(configuration.secret),
          JSON.stringify(
            configuration.capabilities ?? {
              functionCalling: false,
              hostedWebSearch: false,
              imageInput: false,
            },
          ),
          configuration.sessionAffinity ?? "disabled",
          configuration.reasoningEffort ?? "default",
          configuration.toolSchemaMode ?? "strict",
          configuration.reasoningPassthrough ?? "disabled",
        ],
      );
      const row = result.rows[0];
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
    const result = await this.pool.query<ProviderRow>(
      `UPDATE ai_providers
       SET enabled = $3, version = version + 1, updated_at = NOW()
       WHERE id = $1 AND version = $2 AND deleted_at IS NULL
       RETURNING id, name, api_kind, base_url, model, secret_ref, encrypted_secret, parameters,
                 request_timeout_ms, reasoning_effort, reasoning_passthrough, session_affinity, tool_schema_mode, enabled, sort_order, version, capabilities, capability_probe,
                 created_at, updated_at`,
      [providerId, expectedVersion, enabled],
    );
    const row = result.rows[0];
    return row === undefined
      ? this.providerMutationMiss(providerId)
      : { status: "ok", value: providerRecord(row, this.cipher) };
  }

  async reorderProviders(
    providers: readonly { id: string; expectedVersion: number }[],
  ): Promise<AiMutationResult<readonly AiProviderRecord[]>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE");
      const current = await client.query<ProviderRow>(
        `${providerSelect} WHERE deleted_at IS NULL FOR UPDATE`,
      );
      const expected = new Map(
        providers.map((provider) => [provider.id, provider.expectedVersion]),
      );
      if (
        expected.size !== providers.length ||
        current.rows.length !== providers.length ||
        current.rows.some((row) => expected.get(row.id) !== row.version)
      ) {
        await client.query("ROLLBACK");
        return conflict("The AI provider order payload is stale.");
      }
      for (const [index, provider] of providers.entries()) {
        await client.query(
          `UPDATE ai_providers
           SET sort_order = $2, version = version + 1, updated_at = NOW()
           WHERE id = $1`,
          [provider.id, (index + 1) * 100],
        );
      }
      const reordered = await client.query<ProviderRow>(
        `${providerSelect}
         WHERE deleted_at IS NULL ORDER BY sort_order, id`,
      );
      await client.query("COMMIT");
      return {
        status: "ok",
        value: reordered.rows.map((row) => providerRecord(row, this.cipher)),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteProvider(
    providerId: string,
    expectedVersion: number,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await this.readProvider(client, providerId, true);
      if (existing === null) {
        await client.query("ROLLBACK");
        return { status: "not-found" };
      }
      if (existing.version !== expectedVersion) {
        await client.query("ROLLBACK");
        return conflict("The AI provider version is stale.");
      }
      const referenced = await client.query(
        `SELECT 1
         FROM ai_provider_routes r
         INNER JOIN ai_provider_route_members m
           ON m.route_version_id = r.current_version_id
         WHERE r.deleted_at IS NULL AND m.provider_id = $1
         LIMIT 1`,
        [providerId],
      );
      if (referenced.rowCount !== 0) {
        await client.query("ROLLBACK");
        return conflict("The AI provider is referenced by an active route.");
      }
      const deleted = await client.query<ProviderRow>(
        `UPDATE ai_providers
         SET enabled = FALSE, deleted_at = NOW(), updated_at = NOW(),
             version = version + 1
         WHERE id = $1
         RETURNING id, name, api_kind, base_url, model, secret_ref, encrypted_secret, parameters,
                   request_timeout_ms, reasoning_effort, reasoning_passthrough, session_affinity, tool_schema_mode, enabled, sort_order, version, capabilities, capability_probe,
                   created_at, updated_at`,
        [providerId],
      );
      await client.query("COMMIT");
      const row = deleted.rows[0];
      return {
        status: "ok",
        value: row === undefined ? existing : providerRecord(row, this.cipher),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getProviderHealth(
    providerId: string,
  ): Promise<AiProviderHealth | null> {
    const result = await this.pool.query<HealthRow>(
      "SELECT * FROM ai_provider_health WHERE provider_id = $1",
      [providerId],
    );
    const row = result.rows[0];
    return row === undefined ? null : healthRecord(row);
  }

  async resetProviderHealth(
    providerId: string,
  ): Promise<AiProviderHealth | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const current = await this.lockHealth(client, providerId);
      if (current === null) {
        await client.query("ROLLBACK");
        return null;
      }
      await this.writeHealthEvent(
        client,
        current.state,
        "healthy",
        providerId,
        "manual-reset",
        null,
      );
      const result = await client.query<HealthRow>(
        `UPDATE ai_provider_health SET
           state = 'healthy', consecutive_failures = 0,
           degraded_until = NULL, half_open_claimed_at = NULL,
           last_error_code = NULL, version = version + 1, updated_at = NOW()
         WHERE provider_id = $1 RETURNING *`,
        [providerId],
      );
      await client.query("COMMIT");
      return healthRecord(result.rows[0] ?? current);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async updateProviderCapabilityProbe(
    providerId: string,
    probe: AiProviderCapabilityProbe,
  ): Promise<AiProviderRecord | null> {
    const result = await this.pool.query<ProviderRow>(
      `UPDATE ai_providers SET capability_probe = $2::jsonb, updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, name, api_kind, base_url, model, secret_ref, encrypted_secret,
                 parameters, request_timeout_ms, reasoning_effort, reasoning_passthrough, session_affinity, tool_schema_mode, enabled, sort_order, version,
                 capabilities, capability_probe, created_at, updated_at`,
      [providerId, JSON.stringify(probe)],
    );
    const row = result.rows[0];
    return row === undefined ? null : providerRecord(row, this.cipher);
  }

  async recordProviderSuccess(providerId: string): Promise<AiProviderHealth> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const current = await this.requiredLockedHealth(client, providerId);
      await this.writeHealthEvent(
        client,
        current.state,
        "healthy",
        providerId,
        "request-succeeded",
        null,
      );
      const result = await client.query<HealthRow>(
        `UPDATE ai_provider_health SET
           state = 'healthy', consecutive_failures = 0,
           degraded_until = NULL, half_open_claimed_at = NULL,
           last_success_at = NOW(), last_error_code = NULL,
           version = version + 1, updated_at = NOW()
         WHERE provider_id = $1 RETURNING *`,
        [providerId],
      );
      await client.query("COMMIT");
      return healthRecord(result.rows[0] ?? current);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async recordProviderFailure(input: {
    providerId: string;
    errorCode: string;
    countsForDegrade: boolean;
    failureThreshold: number;
    cooldownMs: number;
  }): Promise<AiProviderHealth> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const current = await this.requiredLockedHealth(client, input.providerId);
      const failures = input.countsForDegrade
        ? current.consecutive_failures + 1
        : current.consecutive_failures;
      // A half-open request is the single recovery probe. Any failed probe must
      // close the circuit again, even when the particular error category does
      // not normally contribute to the consecutive-failure threshold.
      const degrade =
        current.state === "half-open" ||
        (input.countsForDegrade && failures >= input.failureThreshold);
      const nextState: AiProviderHealthState = degrade
        ? "degraded"
        : current.state;
      if (nextState !== current.state) {
        await this.writeHealthEvent(
          client,
          current.state,
          nextState,
          input.providerId,
          current.state === "half-open"
            ? "half-open-probe-failed"
            : "failure-threshold",
          input.errorCode,
        );
      }
      const result = await client.query<HealthRow>(
        `UPDATE ai_provider_health SET
           state = $2, consecutive_failures = $3,
           degraded_until = CASE WHEN $4 THEN NOW() + ($5 * INTERVAL '1 millisecond') ELSE degraded_until END,
           half_open_claimed_at = CASE WHEN $4 THEN NULL ELSE half_open_claimed_at END,
           last_failure_at = NOW(), last_error_code = $6,
           version = version + 1, updated_at = NOW()
         WHERE provider_id = $1 RETURNING *`,
        [
          input.providerId,
          nextState,
          failures,
          degrade,
          input.cooldownMs,
          input.errorCode,
        ],
      );
      await client.query("COMMIT");
      return healthRecord(result.rows[0] ?? current);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async listRoutes(): Promise<readonly AiProviderRouteRecord[]> {
    const result = await this.pool.query<RouteRow>(
      `${routeSelect}
       WHERE r.deleted_at IS NULL
       GROUP BY r.id, rv.id
       ORDER BY r.created_at DESC, r.id`,
    );
    return result.rows.map(routeRecord);
  }

  async getRoute(routeId: string): Promise<AiProviderRouteRecord | null> {
    const result = await this.pool.query<RouteRow>(
      `${routeSelect}
       WHERE r.id = $1 AND r.deleted_at IS NULL
       GROUP BY r.id, rv.id`,
      [routeId],
    );
    const row = result.rows[0];
    return row === undefined ? null : routeRecord(row);
  }

  async createRoute(
    configuration: AiRouteConfiguration,
  ): Promise<AiMutationResult<AiProviderRouteRecord>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const providersValid = await this.validateRouteProviders(
        client,
        configuration.providerIds,
      );
      if (!providersValid) {
        await client.query("ROLLBACK");
        return conflict("The route contains a missing AI provider.");
      }
      const routeId = randomUUID();
      const versionId = randomUUID();
      await client.query(
        `INSERT INTO ai_provider_routes (id, name, enabled)
         VALUES ($1, $2, $3)`,
        [routeId, configuration.name, configuration.enabled],
      );
      await this.insertRouteVersion(
        client,
        routeId,
        versionId,
        1,
        configuration,
      );
      await client.query(
        `UPDATE ai_provider_routes SET current_version_id = $2 WHERE id = $1`,
        [routeId, versionId],
      );
      const route = await this.readRoute(client, routeId);
      await client.query("COMMIT");
      if (route === null) {
        throw new Error("The created AI provider route could not be read.");
      }
      return { status: "ok", value: route };
    } catch (error) {
      await client.query("ROLLBACK");
      if (isUniqueViolation(error)) {
        return conflict("An active AI provider route already uses this name.");
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async updateRoute(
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
    if (existing === null) {
      return { status: "not-found" };
    }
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
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const route = await this.readRoute(client, routeId, true);
      if (route === null) {
        await client.query("ROLLBACK");
        return { status: "not-found" };
      }
      if (route.version !== expectedVersion) {
        await client.query("ROLLBACK");
        return conflict("The AI provider route version is stale.");
      }
      const workflowReference = await client.query(
        `SELECT 1
         WHERE EXISTS (
           SELECT 1
           FROM workflow_versions w
           INNER JOIN workflows workflow
             ON workflow.published_version_id = w.id
            AND workflow.status = 'active'
            AND workflow.deleted_at IS NULL
           CROSS JOIN LATERAL jsonb_array_elements(w.definition -> 'nodes') AS node
           WHERE node ->> 'type' = 'ai-chat'
             AND node -> 'config' ->> 'providerRouteId' = $1::text
         )
         LIMIT 1`,
        [routeId],
      );
      if (workflowReference.rowCount !== 0) {
        await client.query("ROLLBACK");
        return conflict("The AI provider route is used by an active workflow.");
      }
      await client.query(
        `UPDATE ai_provider_routes
         SET enabled = FALSE, deleted_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [routeId],
      );
      await client.query("COMMIT");
      return { status: "ok", value: route };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getRouteSnapshot(routeId: string): Promise<AiRouteSnapshot | null> {
    const route = await this.getRoute(routeId);
    if (route === null || !route.enabled) {
      return null;
    }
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
    const health = await this.pool.query<HealthRow>(
      `SELECT * FROM ai_provider_health
       WHERE provider_id = ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(health.rows.map((row) => [row.provider_id, row]));
    const now = Date.now();
    const reclaimBefore = now - 120_000;
    const activeHalfOpen = health.rows.some(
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
        ? [{ provider, healthState: row.state }]
        : [];
    });
    const selectedIds = new Set(
      candidates.map((candidate) => candidate.provider.id),
    );
    const unavailable = snapshot.providers.flatMap((provider) => {
      if (selectedIds.has(provider.id)) return [];
      const row = byId.get(provider.id);
      if (row === undefined) return [];
      return [
        {
          candidate: { provider, healthState: row.state },
          reason:
            row.state === "degraded" &&
            row.degraded_until !== null &&
            row.degraded_until.getTime() > now
              ? ("health-cooldown" as const)
              : ("probe-busy" as const),
        },
      ];
    });
    const nextAvailable = health.rows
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
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const health = await client.query<HealthRow>(
        `SELECT * FROM ai_provider_health
         WHERE provider_id = ANY($1::uuid[])
         ORDER BY provider_id FOR UPDATE`,
        [candidateProviderIds],
      );
      const now = Date.now();
      const reclaimBefore = now - 120_000;
      const activeHalfOpen = health.rows.some(
        (row) =>
          row.state === "half-open" &&
          row.half_open_claimed_at !== null &&
          row.half_open_claimed_at.getTime() > reclaimBefore,
      );
      const current = health.rows.find((row) => row.provider_id === providerId);
      const eligible =
        !activeHalfOpen &&
        current !== undefined &&
        ((current.state === "degraded" &&
          current.degraded_until !== null &&
          current.degraded_until.getTime() <= now) ||
          (current.state === "half-open" &&
            current.half_open_claimed_at !== null &&
            current.half_open_claimed_at.getTime() <= reclaimBefore));
      if (!eligible || current === undefined) {
        await client.query("ROLLBACK");
        return null;
      }
      await this.writeHealthEvent(
        client,
        current.state,
        "half-open",
        providerId,
        "cooldown-probe",
        current.last_error_code,
      );
      const updated = await client.query<HealthRow>(
        `UPDATE ai_provider_health SET
           state = 'half-open', half_open_claimed_at = NOW(),
           version = version + 1, updated_at = NOW()
         WHERE provider_id = $1 RETURNING *`,
        [providerId],
      );
      await client.query("COMMIT");
      const row = updated.rows[0];
      return row === undefined ? null : healthRecord(row);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async recordAttempt(input: AiAttemptRecordInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_provider_attempts (
         id, execution_id, node_id, route_id, route_version, provider_id,
         provider_name, provider_version, model, agent_turn, round, sequence, status,
         health_state,
         selection_health_state, duration_ms, error_category, error_code,
         retryable, fallback_allowed, client_request_id, provider_request_id,
         http_status, request_hash, request_message_count, request_characters,
         response_bytes, response_body_hash, response_finish_reason,
         response_content_characters, response_reasoning_characters,
         prompt_tokens, completion_tokens, reasoning_tokens, total_tokens,
         cached_prompt_tokens, cache_write_prompt_tokens,
         cache_miss_prompt_tokens, request_trace, purpose,
         background_operation_id, route_trace_id, route_phase, image_inputs
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
         $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23,
         $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34,
         $35, $36, $37, $38, $39, $40, $41, $42, $43, $44
       )`,
      [
        randomUUID(),
        input.executionId,
        input.nodeId,
        input.routeId,
        input.routeVersion,
        input.providerId,
        input.providerName,
        input.providerVersion,
        input.model,
        input.agentTurn,
        input.round,
        input.sequence,
        input.status,
        input.healthState,
        input.selectionHealthState,
        input.durationMs,
        input.errorCategory,
        input.errorCode,
        input.retryable,
        input.fallbackAllowed,
        input.diagnostics?.clientRequestId ?? null,
        input.diagnostics?.providerRequestId ?? null,
        input.diagnostics?.httpStatus ?? null,
        input.diagnostics?.requestHash ?? null,
        input.diagnostics?.requestMessageCount ?? null,
        input.diagnostics?.requestCharacters ?? null,
        input.diagnostics?.responseBytes ?? null,
        input.diagnostics?.responseBodyHash ?? null,
        input.diagnostics?.responseFinishReason ?? null,
        input.diagnostics?.responseContentCharacters ?? null,
        input.diagnostics?.responseReasoningCharacters ?? null,
        input.diagnostics?.promptTokens ?? null,
        input.diagnostics?.completionTokens ?? null,
        input.diagnostics?.reasoningTokens ?? null,
        input.diagnostics?.totalTokens ?? null,
        input.diagnostics?.cachedPromptTokens ?? null,
        input.diagnostics?.cacheWritePromptTokens ?? null,
        input.diagnostics?.cacheMissPromptTokens ?? null,
        input.diagnostics?.requestTrace === undefined
          ? null
          : JSON.stringify(input.diagnostics.requestTrace),
        input.purpose,
        input.backgroundOperationId,
        input.routeTraceId ?? null,
        input.routePhase ?? "standard",
        input.diagnostics?.imageInputs
          ? JSON.stringify(input.diagnostics.imageInputs)
          : null,
      ],
    );
  }

  async recordRouteTrace(input: AiRouteTraceRecordInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_route_traces (
         id, execution_id, background_operation_id, purpose, node_id,
         route_id, route_name, route_version, agent_turn, phase,
         request_requirements, fallback_enabled, max_rounds,
         candidate_decisions, terminal_status, terminal_code, duration_ms
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12,
         $13, $14::jsonb, $15, $16, $17
       )`,
      [
        input.id,
        input.executionId,
        input.backgroundOperationId,
        input.purpose,
        input.nodeId,
        input.routeId,
        input.routeName,
        input.routeVersion,
        input.agentTurn,
        input.phase,
        JSON.stringify(input.requestRequirements),
        input.fallbackEnabled,
        input.maxRounds,
        JSON.stringify(input.candidateDecisions),
        input.terminalStatus,
        input.terminalCode,
        input.durationMs,
      ],
    );
  }

  async listRouteTraces(input: {
    executionId?: string;
    backgroundOperationIds?: readonly string[];
  }): Promise<readonly AiRouteTraceView[]> {
    if (
      input.executionId === undefined &&
      (input.backgroundOperationIds === undefined ||
        input.backgroundOperationIds.length === 0)
    ) {
      return [];
    }
    const result = await this.pool.query<RouteTraceRow>(
      `SELECT * FROM ai_route_traces
       WHERE ($1::uuid IS NOT NULL AND execution_id = $1)
          OR ($2::uuid[] IS NOT NULL AND background_operation_id = ANY($2))
       ORDER BY created_at, id`,
      [
        input.executionId ?? null,
        input.backgroundOperationIds === undefined ||
        input.backgroundOperationIds.length === 0
          ? null
          : input.backgroundOperationIds,
      ],
    );
    return result.rows.map(routeTraceView);
  }

  async listAttempts(
    executionId: string,
    nodeId?: string,
  ): Promise<readonly AiProviderAttemptView[]> {
    const result = await this.pool.query<AttemptRow>(
      `SELECT * FROM ai_provider_attempts
       WHERE execution_id = $1 AND ($2::text IS NULL OR node_id = $2)
       ORDER BY agent_turn, created_at, route_phase, round, sequence`,
      [executionId, nodeId ?? null],
    );
    return result.rows.map(attemptView);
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
           SELECT generated AS bucket_start, settings.bucket_width
           FROM settings,
             generate_series(
               settings.first_bucket,
               settings.last_bucket,
               settings.bucket_width
             ) AS generated
         )
         SELECT
           buckets.bucket_start,
           p.id AS provider_id,
           p.name AS provider_name,
           COUNT(a.id)::text AS request_count,
           COUNT(a.id) FILTER (WHERE a.status = 'succeeded')::text
             AS succeeded_request_count,
           COUNT(a.id) FILTER (WHERE a.status = 'failed')::text
             AS failed_request_count,
           COALESCE(SUM(a.prompt_tokens), 0)::text AS prompt_tokens,
           COALESCE(SUM(a.completion_tokens), 0)::text AS completion_tokens,
           COALESCE(SUM(a.reasoning_tokens), 0)::text AS reasoning_tokens,
           COALESCE(SUM(COALESCE(
             a.total_tokens,
             COALESCE(a.prompt_tokens, 0) + COALESCE(a.completion_tokens, 0)
           )), 0)::text AS total_tokens,
           COALESCE(SUM(a.cached_prompt_tokens)
             FILTER (WHERE a.cached_prompt_tokens IS NOT NULL
               AND a.prompt_tokens IS NOT NULL), 0)::text
             AS cached_prompt_tokens,
           COALESCE(SUM(a.prompt_tokens)
             FILTER (WHERE a.cached_prompt_tokens IS NOT NULL
               AND a.prompt_tokens IS NOT NULL), 0)::text
             AS cache_eligible_prompt_tokens,
           COALESCE(SUM(a.prompt_tokens), 0)::text AS all_prompt_tokens
         FROM buckets
         CROSS JOIN ai_providers p
         LEFT JOIN ai_provider_attempts a
           ON a.provider_id = p.id
          AND a.created_at >= buckets.bucket_start
          AND a.created_at < buckets.bucket_start + buckets.bucket_width
          AND a.created_at <= $1::timestamptz
         WHERE p.deleted_at IS NULL
         GROUP BY buckets.bucket_start, p.id, p.name, p.sort_order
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
    await this.pool.query(
      `INSERT INTO ai_tool_executions (
         id, execution_id, node_id, provider_id, tool_call_id, tool_name,
         status, duration_ms, result_count, query_hash, error_code,
         request_details, response_details
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        randomUUID(),
        input.executionId,
        input.nodeId,
        input.providerId,
        input.toolCallId,
        input.toolName,
        input.status,
        input.durationMs,
        input.resultCount,
        input.queryHash,
        input.errorCode,
        input.requestDetails,
        input.responseDetails,
      ],
    );
  }

  async listToolExecutions(
    executionId: string,
    nodeId?: string,
  ): Promise<readonly AiToolExecutionView[]> {
    const result = await this.pool.query<
      ToolExecutionRow & { attachment_filename: string | null }
    >(
      `SELECT t.*, CASE WHEN t.tool_name='import_chat_attachment' THEN
         (SELECT m.attachments->(t.response_details->>'attachmentIndex')::int->>'fileName'
          FROM messages m JOIN chats c ON c.id=m.chat_id
          WHERE m.id::text=t.response_details->>'sourceMessageId'
            AND m.content_redacted_at IS NULL AND c.deleted_at IS NULL)
         ELSE NULL END AS attachment_filename
       FROM ai_tool_executions t
       WHERE execution_id = $1 AND ($2::text IS NULL OR node_id = $2)
       ORDER BY created_at, id`,
      [executionId, nodeId ?? null],
    );
    return result.rows.map((row) => ({
      id: row.id,
      executionId: row.execution_id,
      nodeId: row.node_id,
      providerId: row.provider_id,
      toolCallId: row.tool_call_id,
      toolName: row.tool_name,
      status: row.status,
      durationMs: row.duration_ms,
      resultCount: row.result_count,
      queryHash: row.query_hash,
      errorCode: row.error_code,
      requestDetails: row.request_details,
      responseDetails:
        row.tool_name === "import_chat_attachment" && row.response_details
          ? { ...row.response_details, filename: row.attachment_filename }
          : row.response_details,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async recordImageInput(input: AiImageInputRecordInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_image_inputs (
         id, execution_id, node_id, source, source_hash, host_name, status,
         declared_mime_type, actual_mime_type, bytes, duration_ms, detail,
         error_code, diagnostics
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        input.id ?? randomUUID(),
        input.executionId,
        input.nodeId,
        input.source,
        input.sourceHash,
        input.hostName,
        input.status,
        input.declaredMimeType,
        input.actualMimeType,
        input.bytes,
        input.durationMs,
        input.detail,
        input.errorCode,
        input.diagnostics ? JSON.stringify(input.diagnostics) : null,
      ],
    );
  }

  async listImageInputs(
    executionId: string,
    nodeId?: string,
  ): Promise<readonly AiImageInputView[]> {
    const result = await this.pool.query<{
      id: string;
      execution_id: string;
      node_id: string;
      source: "attachment" | "link-preview";
      source_hash: string;
      host_name: string | null;
      status: "succeeded" | "skipped" | "failed";
      declared_mime_type: string | null;
      actual_mime_type: string | null;
      bytes: number | null;
      duration_ms: number;
      detail: "low" | "high" | "auto";
      error_code: string | null;
      diagnostics: AiImageInputRecordInput["diagnostics"];
      created_at: Date;
    }>(
      `SELECT * FROM ai_image_inputs
       WHERE execution_id = $1 AND ($2::text IS NULL OR node_id = $2)
       ORDER BY created_at, id`,
      [executionId, nodeId ?? null],
    );
    return result.rows.map((row) => ({
      id: row.id,
      diagnostics: row.diagnostics ?? null,
      executionId: row.execution_id,
      nodeId: row.node_id,
      source: row.source,
      sourceHash: row.source_hash,
      hostName: row.host_name,
      status: row.status,
      declaredMimeType: row.declared_mime_type,
      actualMimeType: row.actual_mime_type,
      bytes: row.bytes,
      durationMs: row.duration_ms,
      detail: row.detail,
      errorCode: row.error_code,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async isReady(): Promise<boolean> {
    try {
      const result = await this.pool.query<{ ready: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM schema_migrations WHERE name = '0018_ai_tool_executions.sql'
         ) AS ready`,
      );
      return result.rows[0]?.ready === true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async providerMutationMiss(
    providerId: string,
  ): Promise<AiMutationResult<AiProviderRecord>> {
    return (await this.getProvider(providerId)) === null
      ? { status: "not-found" }
      : conflict("The AI provider version is stale.");
  }

  private async readProvider(
    client: PoolClient,
    providerId: string,
    lock = false,
  ): Promise<AiProviderRecord | null> {
    const result = await client.query<ProviderRow>(
      `${providerSelect}
       WHERE id = $1 AND deleted_at IS NULL${lock ? " FOR UPDATE" : ""}`,
      [providerId],
    );
    const row = result.rows[0];
    return row === undefined ? null : providerRecord(row, this.cipher);
  }

  private async providersByIds(
    providerIds: readonly string[],
  ): Promise<readonly AiProviderRecord[]> {
    const result = await this.pool.query<ProviderRow>(
      `${providerSelect}
       WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
      [providerIds],
    );
    const byId = new Map(
      result.rows.map((row) => [row.id, providerRecord(row, this.cipher)]),
    );
    return providerIds.flatMap((id) => {
      const provider = byId.get(id);
      return provider === undefined ? [] : [provider];
    });
  }

  private async lockHealth(
    client: PoolClient,
    providerId: string,
  ): Promise<HealthRow | null> {
    const result = await client.query<HealthRow>(
      "SELECT * FROM ai_provider_health WHERE provider_id = $1 FOR UPDATE",
      [providerId],
    );
    return result.rows[0] ?? null;
  }

  private async requiredLockedHealth(
    client: PoolClient,
    providerId: string,
  ): Promise<HealthRow> {
    const health = await this.lockHealth(client, providerId);
    if (health === null) {
      throw new Error(`AI provider health '${providerId}' does not exist.`);
    }
    return health;
  }

  private async writeHealthEvent(
    client: PoolClient,
    fromState: AiProviderHealthState,
    toState: AiProviderHealthState,
    providerId: string,
    reason: string,
    errorCode: string | null,
  ): Promise<void> {
    if (fromState === toState) {
      return;
    }
    await client.query(
      `INSERT INTO ai_provider_health_events (
         id, provider_id, from_state, to_state, reason, error_code
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), providerId, fromState, toState, reason, errorCode],
    );
  }

  private async validateRouteProviders(
    client: PoolClient,
    providerIds: readonly string[],
  ): Promise<boolean> {
    if (new Set(providerIds).size !== providerIds.length) {
      return false;
    }
    if (providerIds.length === 0) {
      return true;
    }
    const result = await client.query<{ id: string }>(
      `SELECT id FROM ai_providers
       WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL
       FOR SHARE`,
      [providerIds],
    );
    return result.rows.length === providerIds.length;
  }

  private async insertRouteVersion(
    client: PoolClient,
    routeId: string,
    versionId: string,
    version: number,
    configuration: AiRouteConfiguration,
  ): Promise<void> {
    await client.query(
      `INSERT INTO ai_provider_route_versions (
         id, route_id, version, fallback_enabled, retry_policy, degrade_policy
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
      [
        versionId,
        routeId,
        version,
        configuration.fallbackEnabled,
        JSON.stringify(configuration.retryPolicy),
        JSON.stringify(configuration.degradePolicy),
      ],
    );
    for (const [index, providerId] of configuration.providerIds.entries()) {
      await client.query(
        `INSERT INTO ai_provider_route_members (
           route_version_id, provider_id, position
         ) VALUES ($1, $2, $3)`,
        [versionId, providerId, index + 1],
      );
    }
  }

  private async mutateRoute(
    routeId: string,
    expectedVersion: number,
    configuration: AiRouteConfiguration,
  ): Promise<AiMutationResult<AiProviderRouteRecord>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await this.readRoute(client, routeId, true);
      if (existing === null) {
        await client.query("ROLLBACK");
        return { status: "not-found" };
      }
      if (existing.version !== expectedVersion) {
        await client.query("ROLLBACK");
        return conflict("The AI provider route version is stale.");
      }
      if (
        !(await this.validateRouteProviders(client, configuration.providerIds))
      ) {
        await client.query("ROLLBACK");
        return conflict("The route contains a missing AI provider.");
      }
      const nextVersion = existing.version + 1;
      const versionId = existing.versionId;
      await client.query(
        `UPDATE ai_provider_route_versions
         SET version = $2,
             fallback_enabled = $3,
             retry_policy = $4::jsonb,
             degrade_policy = $5::jsonb
         WHERE id = $1`,
        [
          versionId,
          nextVersion,
          configuration.fallbackEnabled,
          JSON.stringify(configuration.retryPolicy),
          JSON.stringify(configuration.degradePolicy),
        ],
      );
      await client.query(
        "DELETE FROM ai_provider_route_members WHERE route_version_id = $1",
        [versionId],
      );
      for (const [index, providerId] of configuration.providerIds.entries()) {
        await client.query(
          `INSERT INTO ai_provider_route_members (
             route_version_id, provider_id, position
           ) VALUES ($1, $2, $3)`,
          [versionId, providerId, index + 1],
        );
      }
      await client.query(
        `UPDATE ai_provider_routes
         SET name = $2, enabled = $3, updated_at = NOW()
         WHERE id = $1`,
        [routeId, configuration.name, configuration.enabled],
      );
      const updated = await this.readRoute(client, routeId);
      await client.query("COMMIT");
      if (updated === null) {
        throw new Error("The updated AI provider route could not be read.");
      }
      return { status: "ok", value: updated };
    } catch (error) {
      await client.query("ROLLBACK");
      if (isUniqueViolation(error)) {
        return conflict("An active AI provider route already uses this name.");
      }
      throw error;
    } finally {
      client.release();
    }
  }

  private async readRoute(
    client: PoolClient,
    routeId: string,
    lock = false,
  ): Promise<AiProviderRouteRecord | null> {
    if (lock) {
      await client.query(
        `SELECT id FROM ai_provider_routes
         WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [routeId],
      );
    }
    const result = await client.query<RouteRow>(
      `${routeSelect}
       WHERE r.id = $1 AND r.deleted_at IS NULL
       GROUP BY r.id, rv.id`,
      [routeId],
    );
    const row = result.rows[0];
    return row === undefined ? null : routeRecord(row);
  }
}
