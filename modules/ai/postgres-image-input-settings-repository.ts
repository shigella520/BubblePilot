import { PostgresSingletonSettingsRepository } from "../shared/singleton-settings.js";

import type {
  ImageInputSettingsRecord,
  ImageInputSettingsRepository,
} from "./image-input-settings-repository.js";
import type {
  ImageDetail,
  ImageInputSettingsUpdate,
} from "./image-input-settings-types.js";

interface SettingsRow {
  enabled: boolean;
  include_attachments: boolean;
  include_link_preview_images: boolean;
  trusted_link_preview_hosts: unknown;
  max_current_attachments: number;
  max_history_images: number;
  max_total_images: number;
  max_image_bytes: number;
  max_total_bytes: number;
  fetch_timeout_ms: number;
  detail: ImageDetail;
  version: number;
  updated_at: Date;
}

export class PostgresImageInputSettingsRepository
  extends PostgresSingletonSettingsRepository<
    ImageInputSettingsRecord,
    ImageInputSettingsUpdate,
    SettingsRow
  >
  implements ImageInputSettingsRepository
{
  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    super(
      databaseUrl,
      {
        table: "ai_image_input_settings",
        columns: [
          "enabled",
          "include_attachments",
          "include_link_preview_images",
          "trusted_link_preview_hosts",
          "max_current_attachments",
          "max_history_images",
          "max_total_images",
          "max_image_bytes",
          "max_total_bytes",
          "fetch_timeout_ms",
          "detail",
        ],
        requiredMigration: "0026_ai_trusted_image_hosts.sql",
        insertValueExpr: (col, placeholder) =>
          col === "trusted_link_preview_hosts"
            ? `COALESCE(${placeholder}::jsonb, '[]'::jsonb)`
            : placeholder,
        updateValueExpr: (col, placeholder) =>
          col === "trusted_link_preview_hosts"
            ? `COALESCE(${placeholder}::jsonb, trusted_link_preview_hosts)`
            : placeholder,
        toValues: (input) => [
          input.enabled,
          input.includeAttachments,
          input.includeLinkPreviewImages,
          input.trustedLinkPreviewHosts === undefined
            ? null
            : JSON.stringify(input.trustedLinkPreviewHosts),
          input.maxCurrentAttachments,
          input.maxHistoryImages,
          input.maxTotalImages,
          input.maxImageBytes,
          input.maxTotalBytes,
          input.fetchTimeoutMs,
          input.detail,
        ],
        fromRow: (row) => ({
          enabled: row.enabled,
          includeAttachments: row.include_attachments,
          includeLinkPreviewImages: row.include_link_preview_images,
          trustedLinkPreviewHosts: Array.isArray(row.trusted_link_preview_hosts)
            ? row.trusted_link_preview_hosts.filter(
                (value): value is string => typeof value === "string",
              )
            : [],
          maxCurrentAttachments: row.max_current_attachments,
          maxHistoryImages: row.max_history_images,
          maxTotalImages: row.max_total_images,
          maxImageBytes: row.max_image_bytes,
          maxTotalBytes: row.max_total_bytes,
          fetchTimeoutMs: row.fetch_timeout_ms,
          detail: row.detail,
          version: row.version,
          updatedAt: row.updated_at.toISOString(),
        }),
      },
      queryTimeoutMs,
    );
  }
}
