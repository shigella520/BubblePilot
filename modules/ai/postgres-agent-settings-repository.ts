import { PostgresSingletonSettingsRepository } from "../shared/singleton-settings.js";

import type {
  AgentSettingsRecord,
  AgentSettingsRepository,
} from "./agent-settings-repository.js";
import type { AgentSettingsUpdate } from "./agent-settings-types.js";

interface SettingsRow {
  max_tool_calls: number;
  max_tool_output_characters: number;
  max_tool_duration_ms: number;
  version: number;
  updated_at: Date;
}

export class PostgresAgentSettingsRepository
  extends PostgresSingletonSettingsRepository<
    AgentSettingsRecord,
    AgentSettingsUpdate,
    SettingsRow
  >
  implements AgentSettingsRepository
{
  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    super(
      databaseUrl,
      {
        table: "ai_agent_settings",
        columns: [
          "max_tool_calls",
          "max_tool_output_characters",
          "max_tool_duration_ms",
        ],
        requiredMigration: "0048_ai_agent_settings.sql",
        toValues: (input) => [
          input.maxToolCalls,
          input.maxToolOutputCharacters,
          input.maxToolDurationMs,
        ],
        fromRow: (row) => ({
          maxToolCalls: row.max_tool_calls,
          maxToolOutputCharacters: row.max_tool_output_characters,
          maxToolDurationMs: row.max_tool_duration_ms,
          version: row.version,
          updatedAt: row.updated_at.toISOString(),
        }),
      },
      queryTimeoutMs,
    );
  }
}
