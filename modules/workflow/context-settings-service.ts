import { SingletonSettingsService } from "../shared/singleton-settings.js";
import type {
  ContextSettingsRecord,
  ContextSettingsRepository,
} from "./context-settings-repository.js";
import type {
  ContextRuntimeSettings,
  ContextSettingsUpdate,
} from "./context-settings-types.js";

export class ContextSettingsService extends SingletonSettingsService<
  ContextRuntimeSettings,
  ContextSettingsUpdate,
  ContextSettingsRecord
> {
  constructor(
    repository: ContextSettingsRepository,
    fallback: ContextRuntimeSettings,
  ) {
    super(repository, fallback);
  }
}
