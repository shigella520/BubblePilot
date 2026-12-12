import { PostgresSingletonSettingsRepository } from "../shared/singleton-settings.js";

import type {
  ContextSettingsRecord,
  ContextSettingsRepository,
} from "./context-settings-repository.js";
import type { ContextSettingsUpdate } from "./context-settings-types.js";

interface Row {
  include_from_me: boolean;
  base_message_window: number;
  character_limit: number;
  redundancy_message_window: number;
  ordering_delay_ms: number;
  version: number;
  updated_at: Date;
}

export class PostgresContextSettingsRepository
  extends PostgresSingletonSettingsRepository<
    ContextSettingsRecord,
    ContextSettingsUpdate,
    Row
  >
  implements ContextSettingsRepository
{
  constructor(databaseUrl: string, timeout?: number) {
    super(
      databaseUrl,
      {
        table: "conversation_context_settings",
        columns: [
          "include_from_me",
          "base_message_window",
          "character_limit",
          "redundancy_message_window",
          "ordering_delay_ms",
        ],
        toValues: (input) => [
          input.includeFromMe,
          input.baseMessageWindow,
          input.characterLimit,
          input.redundancyMessageWindow,
          input.orderingDelayMs,
        ],
        fromRow: (row) => ({
          includeFromMe: row.include_from_me,
          baseMessageWindow: row.base_message_window,
          characterLimit: row.character_limit,
          redundancyMessageWindow: row.redundancy_message_window,
          orderingDelayMs: row.ordering_delay_ms,
          version: row.version,
          updatedAt: row.updated_at.toISOString(),
        }),
      },
      timeout,
    );
  }
}
