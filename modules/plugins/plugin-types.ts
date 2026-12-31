import type { ToolSyncRecord } from "./plugin-tool-sync.js";
import { z } from "zod";
import { ApplicationError } from "../shared/errors.js";
import type { AiToolDefinition } from "../ai/index.js";
export const pluginLimits = {
  archiveBytes: 10 * 1024 * 1024,
  expandedBytes: 30 * 1024 * 1024,
  files: 500,
  textBytes: 256 * 1024,
  timeoutMs: 30_000,
  tools: 100,
  catalogueCharacters: 64000,
  plugins: 16,
} as const;
const noControlChars = (value: string) =>
  ![...value].some((char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127;
  });
export const pluginInstanceNameSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
export const pluginDisplayNameSchema = z
  .union([
    z
      .string()
      .trim()
      .max(80)
      .refine(noControlChars, "展示名不能包含换行或控制字符"),
    z.null(),
  ])
  .transform((value) => (value && value.length > 0 ? value : null));
export const pluginInstanceNoteSchema = z
  .union([
    z
      .string()
      .trim()
      .max(200)
      .refine(noControlChars, "用途备注不能包含换行或控制字符"),
    z.null(),
  ])
  .transform((value) => (value && value.length > 0 ? value : null));
export function pluginModelLabel(
  plugin: Pick<InstalledPlugin, "name" | "displayName" | "instanceNote">,
): string | null {
  const display = plugin.displayName?.trim() || "";
  const note = plugin.instanceNote?.trim() || "";
  if (!display && !note) return null;
  if (display && note) return `${display}（${note}）`;
  if (display) return display;
  return `${plugin.name}（${note}）`;
}
export function pluginToolDescriptionPrefix(
  plugin: Pick<InstalledPlugin, "name" | "displayName" | "instanceNote">,
): string {
  const label = pluginModelLabel(plugin);
  return label ? `[${label}] ` : `${plugin.name}: `;
}
export const pluginRuntimeSettingsSchema = z
  .object({
    catalogueCharacters: z.number().int().min(8000).max(256000),
    expectedVersion: z.number().int().positive(),
  })
  .strict();
export function pluginError(code: string, status = 400): never {
  throw new ApplicationError(
    `PLUGIN_${code}`,
    `插件操作未完成：${code}`,
    status,
  );
}
export interface PluginSkill {
  id: string;
  name: string;
  description: string;
  file: string;
  references: string[];
  contentHash: string;
}
export interface PluginServer {
  name: string;
  url: string;
  headers: Record<string, string>;
}
export interface PluginPackage {
  name: string;
  version: string;
  description: string;
  format: "portable-1" | "codex";
  skills: PluginSkill[];
  servers: PluginServer[];
  files: Record<string, string>;
  hash: string;
}
export interface ApprovedTool {
  fileExportVersion?: 1;
  attachmentTransferVersion?: 1;
  /** Explicit transport metadata declared by the MCP server. */
  transportKind?: "sandbox" | "generator";
  transportExportRequiredTools?: string[];
  transportAttachmentRequiredTools?: string[];
  exportFileTypes?: string[];
  /** Generator anchors only: dedicated workspace namespace, e.g. /workspace/image-gen/. */
  transportWorkspacePrefix?: string;
  /** Generator anchors only: attachment MIME types the target accepts. */
  attachmentMimeTypes?: string[];
  outputSchema?: Record<string, unknown>;
  /** Declared by the server via `_meta["bubblepilot/ordering"]`. */
  ordering?: "chat";
  /** Behavior risk tier declared via `_meta["bubblepilot/risk"]` or derived from MCP annotations. */
  riskTier?: ToolRiskTier;
  riskSource?: "meta" | "annotations" | "default";
  server: string;
  definition: AiToolDefinition;
  hash: string;
}
export const toolRiskTiers = ["read", "write", "destructive"] as const;
export type ToolRiskTier = (typeof toolRiskTiers)[number];
export const toolRiskTierSchema = z.enum(toolRiskTiers);
/** Plugin metadata key servers use to declare tool risk tier. */
export const riskMetaKey = "bubblepilot/risk";
const riskTierRank: Record<ToolRiskTier, number> = {
  read: 0,
  write: 1,
  destructive: 2,
};
export function isRiskUpgrade(
  from: ToolRiskTier | undefined,
  to: ToolRiskTier | undefined,
): boolean {
  if (!from || !to) return false;
  return riskTierRank[to] > riskTierRank[from];
}
export const connectionSchema = z
  .object({
    url: z.string().url(),
    allowPrivate: z.boolean().default(false),
    auth: z.enum(["none", "bearer", "header"]).default("none"),
    header: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9-]*$/)
      .default("X-Api-Key"),
    secret: z.string().max(8192).optional(),
    callTimeoutSeconds: z.number().int().min(5).max(180).optional(),
  })
  .strict();
export type Connection = z.infer<typeof connectionSchema>;
export function connectionCallTimeoutMs(connection?: Connection) {
  return (connection?.callTimeoutSeconds ?? 45) * 1000;
}
export interface PluginConfiguration {
  autoSyncTools?: boolean;
  connections: Record<string, Connection>;
  tools: ApprovedTool[];
  disabledSkills: string[];
  disabledTools: string[];
  /** Administrator choice per `server/tool`; overrides the declaration. */
  toolOrdering?: Record<string, "chat" | "none">;
  /** Administrator risk tier override per `server/tool`. */
  toolRiskOverrides?: Record<string, ToolRiskTier>;
}
/** Plugin metadata key servers use to declare call ordering. */
export const orderingMetaKey = "bubblepilot/ordering";
/** Whether calls of this tool wait for earlier requests of the chat lane. */
export function toolOrdered(config: PluginConfiguration, tool: ApprovedTool) {
  const override =
    config.toolOrdering?.[`${tool.server}/${tool.definition.name}`];
  return override ? override === "chat" : tool.ordering === "chat";
}
/** Effective behavior risk tier of an approved tool; defaults conservatively to `write`. */
export function toolRiskTier(
  config: PluginConfiguration,
  tool: ApprovedTool,
): ToolRiskTier {
  const override =
    config.toolRiskOverrides?.[`${tool.server}/${tool.definition.name}`];
  return override ?? tool.riskTier ?? "write";
}
export interface InstalledPlugin {
  id: string;
  name: string;
  packageName?: string;
  displayName?: string | null;
  instanceNote?: string | null;
  enabled: boolean;
  version: number;
  revision: string;
  package: PluginPackage;
  config: PluginConfiguration;
  pendingReview?: string[];
  toolSyncLastCheck?: string | null;
  toolSyncHistory?: ToolSyncRecord[];
}
export const importSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((value) => {
        const u = new URL(value);
        return (
          u.protocol === "https:" &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash
        );
      }, "Use a public HTTPS Git URL without credentials"),
    ref: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_./-]*$/)
      .max(200)
      .optional(),
    directory: z.string().min(1).max(1024).optional(),
  })
  .strict();
