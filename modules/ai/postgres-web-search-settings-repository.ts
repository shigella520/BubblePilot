import { PostgresSingletonSettingsRepository } from "../shared/singleton-settings.js";

import type {
  WebSearchFailurePolicy,
  WebSearchSourceDisplay,
} from "./ai-types.js";
import type {
  WebSearchSettingsRecord,
  WebSearchSettingsRepository,
} from "./web-search-settings-repository.js";
import type { WebSearchSettingsUpdate } from "./web-search-settings-types.js";

interface SettingsRow {
  max_attempts: number;
  attempt_timeout_ms: number;
  retry_delay_ms: number;
  max_results: number;
  failure_policy: WebSearchFailurePolicy;
  source_display?: WebSearchSourceDisplay;
  version: number;
  updated_at: Date;
}

export class PostgresWebSearchSettingsRepository
  extends PostgresSingletonSettingsRepository<
    WebSearchSettingsRecord,
    WebSearchSettingsUpdate,
    SettingsRow
  >
  implements WebSearchSettingsRepository
{
  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    super(
      databaseUrl,
      {
        table: "ai_web_search_settings",
        columns: [
          "max_attempts",
          "attempt_timeout_ms",
          "retry_delay_ms",
          "max_results",
          "failure_policy",
          "source_display",
        ],
        toValues: (input) => [
          input.maxAttempts,
          input.attemptTimeoutMs,
          input.retryDelayMs,
          input.maxResults,
          input.failurePolicy,
          input.sourceDisplay ?? "full",
        ],
        fromRow: (row) => ({
          maxAttempts: row.max_attempts,
          attemptTimeoutMs: row.attempt_timeout_ms,
          retryDelayMs: row.retry_delay_ms,
          maxResults: row.max_results,
          failurePolicy: row.failure_policy,
          sourceDisplay: row.source_display ?? "full",
          version: row.version,
          updatedAt: row.updated_at.toISOString(),
        }),
      },
      queryTimeoutMs,
    );
  }
}
