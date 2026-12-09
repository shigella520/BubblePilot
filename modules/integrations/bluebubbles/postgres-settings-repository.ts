import { PostgresSingletonSettingsRepository } from "../../shared/singleton-settings.js";

import type {
  BlueBubblesSettingsRecord,
  BlueBubblesSettingsRepository,
} from "./settings-repository.js";

interface SettingsRow {
  server_url: string;
  encrypted_access_token: string;
  encrypted_webhook_secret: string;
  send_method: "private-api" | "apple-script";
  request_timeout_ms: number;
  link_preview_enabled: boolean;
  open_graph_fallback_enabled: boolean;
  open_graph_timeout_ms: number;
  version: number;
  updated_at: Date;
}

type BlueBubblesSettingsSaveInput = Parameters<
  BlueBubblesSettingsRepository["save"]
>[0];

export class PostgresBlueBubblesSettingsRepository
  extends PostgresSingletonSettingsRepository<
    BlueBubblesSettingsRecord,
    BlueBubblesSettingsSaveInput,
    SettingsRow
  >
  implements BlueBubblesSettingsRepository
{
  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    super(
      databaseUrl,
      {
        table: "bluebubbles_settings",
        poolMax: 5,
        columns: [
          "server_url",
          "encrypted_access_token",
          "encrypted_webhook_secret",
          "send_method",
          "request_timeout_ms",
          "link_preview_enabled",
          "open_graph_fallback_enabled",
          "open_graph_timeout_ms",
        ],
        requiredMigration: "0023_message_link_previews.sql",
        toValues: (input) => [
          input.serverUrl,
          input.encryptedAccessToken,
          input.encryptedWebhookSecret,
          input.sendMethod,
          input.requestTimeoutMs,
          input.linkPreviewEnabled,
          input.openGraphFallbackEnabled,
          input.openGraphTimeoutMs,
        ],
        fromRow: (row) => ({
          serverUrl: row.server_url,
          encryptedAccessToken: row.encrypted_access_token,
          encryptedWebhookSecret: row.encrypted_webhook_secret,
          sendMethod: row.send_method,
          requestTimeoutMs: row.request_timeout_ms,
          linkPreviewEnabled: row.link_preview_enabled,
          openGraphFallbackEnabled: row.open_graph_fallback_enabled,
          openGraphTimeoutMs: row.open_graph_timeout_ms,
          version: row.version,
          updatedAt: row.updated_at.toISOString(),
        }),
      },
      queryTimeoutMs,
    );
  }
}
