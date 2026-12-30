import { SingletonSettingsService } from "../shared/singleton-settings.js";
import type {
  WebSearchSettingsRecord,
  WebSearchSettingsRepository,
} from "./web-search-settings-repository.js";
import type {
  WebSearchRuntimeSettings,
  WebSearchSettingsUpdate,
} from "./web-search-settings-types.js";

export class WebSearchSettingsService extends SingletonSettingsService<
  WebSearchRuntimeSettings,
  WebSearchSettingsUpdate,
  WebSearchSettingsRecord
> {
  constructor(
    repository: WebSearchSettingsRepository,
    fallback: WebSearchRuntimeSettings,
  ) {
    super(repository, fallback, undefined, (stored) => ({
      maxAttempts: stored.maxAttempts,
      attemptTimeoutMs: stored.attemptTimeoutMs,
      retryDelayMs: stored.retryDelayMs,
      maxResults: stored.maxResults,
      failurePolicy: stored.failurePolicy,
      sourceDisplay: stored.sourceDisplay ?? "full",
    }));
  }
}
