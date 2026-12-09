import { SingletonSettingsService } from "../shared/singleton-settings.js";
import type {
  AgentSettingsRecord,
  AgentSettingsRepository,
} from "./agent-settings-repository.js";
import {
  agentSettingsUpdateSchema,
  defaultAgentSettings,
  type AgentRuntimeSettings,
  type AgentSettingsUpdate,
} from "./agent-settings-types.js";

export class AgentSettingsService extends SingletonSettingsService<
  AgentRuntimeSettings,
  AgentSettingsUpdate,
  AgentSettingsRecord
> {
  constructor(repository: AgentSettingsRepository) {
    super(repository, defaultAgentSettings, (input) =>
      agentSettingsUpdateSchema.parse(input),
    );
  }
}
