import { SingletonSettingsService } from "../shared/singleton-settings.js";
import type {
  ContextSettingsRecord,
  ContextSettingsRepository,
} from "./context-settings-repository.js";
import type {
  ContextGlobalSettings,
  ContextSettingsUpdate,
} from "./context-settings-types.js";

export class ContextSettingsService extends SingletonSettingsService<
  ContextGlobalSettings,
  ContextSettingsUpdate,
  ContextSettingsRecord
> {
  constructor(
    repository: ContextSettingsRepository,
    fallback: ContextGlobalSettings,
  ) {
    super(repository, fallback);
  }
}
