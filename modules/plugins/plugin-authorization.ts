import { z } from "zod";
import { toolContractHash } from "./plugin-tool-sync.js";
import {
  toolRiskTier,
  type ApprovedTool,
  type InstalledPlugin,
} from "./plugin-types.js";

export const pluginAuthorizationChatScopeSchema = z.enum([
  "all",
  "group",
  "direct",
  "chat",
]);
export type PluginAuthorizationChatScope = z.infer<
  typeof pluginAuthorizationChatScopeSchema
>;
export type PluginAuthorizationChatType = "group" | "direct" | "unknown";

export const pluginAuthorizationUpsertSchema = z
  .object({
    pluginId: z.string().uuid(),
    workflowId: z.string().uuid(),
    chatScope: pluginAuthorizationChatScopeSchema,
    chatId: z.string().uuid().nullable().optional(),
    allowRead: z.boolean().default(true),
    allowWrite: z.boolean().default(false),
    allowDestructive: z.boolean().default(false),
    extraAllowedTools: z.array(z.string().min(1).max(300)).max(100).default([]),
    excludedTools: z.array(z.string().min(1).max(300)).max(100).default([]),
    enabled: z.boolean().default(true),
  })
  .strict()
  .refine(
    (v) =>
      (v.chatScope !== "chat" &&
        (v.chatId === undefined || v.chatId === null)) ||
      (v.chatScope === "chat" && typeof v.chatId === "string"),
    {
      message:
        "chatId must be omitted/null when chatScope is 'all', 'group', or 'direct' and required when chatScope is 'chat'.",
    },
  );

export type PluginAuthorizationUpsertInput = z.infer<
  typeof pluginAuthorizationUpsertSchema
>;

export const pluginAuthorizationQuerySchema = z.object({
  pluginId: z.string().uuid().optional(),
  workflowId: z.string().uuid().optional(),
  chatId: z.string().uuid().optional(),
});

export interface PluginAuthorizationRule {
  id: string;
  pluginId: string;
  workflowId: string;
  chatScope: PluginAuthorizationChatScope;
  chatId: string | null;
  allowRead: boolean;
  allowWrite: boolean;
  allowDestructive: boolean;
  extraAllowedTools: string[];
  excludedTools: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  pluginName?: string;
  workflowName?: string;
  chatDisplayName?: string | null;
}

export interface ResolvedPluginAuthorization {
  plugin: InstalledPlugin;
  allowedToolKeys: Set<string>;
  ruleId: string;
  source: PluginAuthorizationChatScope;
}

function isToolAvailable(plugin: InstalledPlugin, tool: ApprovedTool): boolean {
  const key = `${tool.server}/${tool.definition.name}`;
  if (plugin.config.disabledTools.includes(key)) return false;
  if (
    plugin.pendingReview?.includes(key) &&
    plugin.toolSyncHistory?.some((record) =>
      record.changes.some(
        (change) =>
          change.tool === key &&
          change.kind === "review" &&
          change.before === toolContractHash(tool),
      ),
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Selects the governing rule for `(pluginId, workflowId, chatId, chatType)` with override semantics:
 * explicit `chat` rule (even when `enabled: false`) > chat-type default (`group` | `direct`) > workflow-wide `all` fallback.
 */
export function selectEffectiveAuthorizationRule(
  rules: readonly PluginAuthorizationRule[],
  pluginId: string,
  workflowId: string,
  chatId: string | null,
  chatType: PluginAuthorizationChatType | null = null,
): PluginAuthorizationRule | null {
  if (chatId !== null) {
    const chatRule = rules.find(
      (r) =>
        r.pluginId === pluginId &&
        r.workflowId === workflowId &&
        r.chatScope === "chat" &&
        r.chatId === chatId,
    );
    if (chatRule) return chatRule;
  }
  if (chatType === "group" || chatType === "direct") {
    const typeRule = rules.find(
      (r) =>
        r.pluginId === pluginId &&
        r.workflowId === workflowId &&
        r.chatScope === chatType,
    );
    if (typeRule) return typeRule;
  }
  const allRule = rules.find(
    (r) =>
      r.pluginId === pluginId &&
      r.workflowId === workflowId &&
      r.chatScope === "all",
  );
  return allRule ?? null;
}

export function computeAllowedToolsForRule(
  plugin: InstalledPlugin,
  rule: PluginAuthorizationRule,
): { allowed: boolean; toolKeys: Set<string> } {
  const toolKeys = new Set<string>();
  if (!plugin.enabled || !rule.enabled) {
    return { allowed: false, toolKeys };
  }
  const extraSet = new Set(rule.extraAllowedTools);
  const excludedSet = new Set(rule.excludedTools);
  for (const tool of plugin.config.tools) {
    if (!isToolAvailable(plugin, tool)) continue;
    const key = `${tool.server}/${tool.definition.name}`;
    if (excludedSet.has(key)) continue;
    if (extraSet.has(key)) {
      toolKeys.add(key);
      continue;
    }
    const tier = toolRiskTier(plugin.config, tool);
    if (
      (tier === "read" && rule.allowRead) ||
      (tier === "write" && rule.allowWrite) ||
      (tier === "destructive" && rule.allowDestructive)
    ) {
      toolKeys.add(key);
    }
  }
  // Skills-only plugins (no declared tools) are allowed when read access is granted.
  if (plugin.config.tools.length === 0) {
    return { allowed: rule.allowRead, toolKeys };
  }
  return { allowed: toolKeys.size > 0, toolKeys };
}

export function resolveScopeAuthorizations(
  plugins: readonly InstalledPlugin[],
  rules: readonly PluginAuthorizationRule[],
  workflowId: string,
  chatId: string | null,
  chatType: PluginAuthorizationChatType | null = null,
): ResolvedPluginAuthorization[] {
  const resolved: ResolvedPluginAuthorization[] = [];
  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    const rule = selectEffectiveAuthorizationRule(
      rules,
      plugin.id,
      workflowId,
      chatId,
      chatType,
    );
    if (!rule) continue;
    const { allowed, toolKeys } = computeAllowedToolsForRule(plugin, rule);
    if (!allowed) continue;
    resolved.push({
      plugin,
      allowedToolKeys: toolKeys,
      ruleId: rule.id,
      source: rule.chatScope,
    });
  }
  return resolved;
}
