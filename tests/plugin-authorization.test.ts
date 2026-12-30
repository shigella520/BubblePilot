import { describe, expect, it } from "vitest";
import {
  computeAllowedToolsForRule,
  pluginAuthorizationUpsertSchema,
  resolveScopeAuthorizations,
  selectEffectiveAuthorizationRule,
  type PluginAuthorizationRule,
} from "../modules/plugins/plugin-authorization.js";
import { toolContractHash } from "../modules/plugins/plugin-tool-sync.js";
import type {
  ApprovedTool,
  InstalledPlugin,
  ToolRiskTier,
} from "../modules/plugins/plugin-types.js";

const workflowId = "00000000-0000-4000-8000-000000000101";
const pluginId = "00000000-0000-4000-8000-000000000202";
const wifeChatId = "00000000-0000-4000-8000-000000000301";
const adminChatId = "00000000-0000-4000-8000-000000000302";
const groupChatId = "00000000-0000-4000-8000-000000000303";

function approvedTool(name: string, riskTier: ToolRiskTier): ApprovedTool {
  const base: ApprovedTool = {
    server: "mp",
    definition: {
      name,
      description: `Tool ${name}`,
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    riskTier,
    riskSource: "meta",
    hash: "",
  };
  base.hash = toolContractHash(base);
  return base;
}

function samplePlugin(): InstalledPlugin {
  return {
    id: pluginId,
    name: "MoviePilot",
    enabled: true,
    version: 1,
    revision: "a".repeat(64),
    package: {
      name: "MoviePilot",
      version: "1.0.0",
      description: "Fictional media manager",
      format: "portable-1",
      skills: [],
      servers: [{ name: "mp", url: "http://mp.example.test/mcp", headers: {} }],
      files: {},
      hash: "a".repeat(64),
    },
    config: {
      connections: {
        mp: {
          url: "http://mp.example.test/mcp",
          allowPrivate: true,
          auth: "none",
          header: "X-Api-Key",
        },
      },
      tools: [
        approvedTool("mp_search_media", "read"),
        approvedTool("mp_add_subscription", "write"),
        approvedTool("mp_delete_subscription", "destructive"),
        approvedTool("mp_delete_transfer_history", "destructive"),
      ],
      disabledSkills: [],
      disabledTools: [],
    },
  };
}

function rule(
  overrides: Partial<PluginAuthorizationRule> & {
    id: string;
    chatScope: PluginAuthorizationRule["chatScope"];
    chatId: string | null;
  },
): PluginAuthorizationRule {
  return {
    pluginId,
    workflowId,
    allowRead: true,
    allowWrite: false,
    allowDestructive: false,
    extraAllowedTools: [],
    excludedTools: [],
    enabled: true,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

describe("multi-dimensional plugin authorization", () => {
  it("validates chatScope and chatId consistency on upsert", () => {
    expect(
      pluginAuthorizationUpsertSchema.safeParse({
        pluginId,
        workflowId,
        chatScope: "all",
      }).success,
    ).toBe(true);
    expect(
      pluginAuthorizationUpsertSchema.safeParse({
        pluginId,
        workflowId,
        chatScope: "all",
        chatId: wifeChatId,
      }).success,
    ).toBe(false);
    expect(
      pluginAuthorizationUpsertSchema.safeParse({
        pluginId,
        workflowId,
        chatScope: "chat",
      }).success,
    ).toBe(false);
    expect(
      pluginAuthorizationUpsertSchema.safeParse({
        pluginId,
        workflowId,
        chatScope: "chat",
        chatId: wifeChatId,
        allowRead: true,
        allowWrite: true,
      }).success,
    ).toBe(true);
  });

  it("overrides workflow all-chat default with explicit per-chat rules including explicit deny", () => {
    const plugin = samplePlugin();
    const rules: PluginAuthorizationRule[] = [
      rule({
        id: "r-all",
        chatScope: "all",
        chatId: null,
        allowRead: true,
        allowWrite: false,
        allowDestructive: false,
      }),
      rule({
        id: "r-wife",
        chatScope: "chat",
        chatId: wifeChatId,
        allowRead: true,
        allowWrite: true,
        allowDestructive: false,
        extraAllowedTools: ["mp/mp_delete_subscription"],
      }),
      rule({
        id: "r-admin",
        chatScope: "chat",
        chatId: adminChatId,
        allowRead: true,
        allowWrite: true,
        allowDestructive: true,
      }),
      rule({
        id: "r-group-deny",
        chatScope: "chat",
        chatId: groupChatId,
        enabled: false,
      }),
    ];

    expect(
      selectEffectiveAuthorizationRule(rules, pluginId, workflowId, wifeChatId)
        ?.id,
    ).toBe("r-wife");
    expect(
      selectEffectiveAuthorizationRule(
        rules,
        pluginId,
        workflowId,
        "00000000-0000-4000-8000-000000000399",
      )?.id,
    ).toBe("r-all");

    // Wife gets read + write + explicitly extra-allowed delete_subscription, NOT delete_transfer_history
    const wifeResolved = resolveScopeAuthorizations(
      [plugin],
      rules,
      workflowId,
      wifeChatId,
    );
    expect(wifeResolved).toHaveLength(1);
    expect([...wifeResolved[0]!.allowedToolKeys].sort()).toEqual([
      "mp/mp_add_subscription",
      "mp/mp_delete_subscription",
      "mp/mp_search_media",
    ]);

    // Admin gets full read + write + destructive
    const adminResolved = resolveScopeAuthorizations(
      [plugin],
      rules,
      workflowId,
      adminChatId,
    );
    expect([...adminResolved[0]!.allowedToolKeys].sort()).toEqual([
      "mp/mp_add_subscription",
      "mp/mp_delete_subscription",
      "mp/mp_delete_transfer_history",
      "mp/mp_search_media",
    ]);

    // Explicit disabled per-chat rule overrides all-chat default to deny completely
    const groupResolved = resolveScopeAuthorizations(
      [plugin],
      rules,
      workflowId,
      groupChatId,
    );
    expect(groupResolved).toHaveLength(0);

    // Other chats fall back to all-chat read-only default
    const otherResolved = resolveScopeAuthorizations(
      [plugin],
      rules,
      workflowId,
      "00000000-0000-4000-8000-000000000399",
    );
    expect([...otherResolved[0]!.allowedToolKeys]).toEqual([
      "mp/mp_search_media",
    ]);
  });

  it("gives excludedTools precedence over tier and extraAllowedTools", () => {
    const plugin = samplePlugin();
    const r = rule({
      id: "r-excl",
      chatScope: "chat",
      chatId: adminChatId,
      allowRead: true,
      allowWrite: true,
      allowDestructive: true,
      extraAllowedTools: ["mp/mp_delete_transfer_history"],
      excludedTools: ["mp/mp_delete_transfer_history"],
    });
    const res = computeAllowedToolsForRule(plugin, r);
    expect(res.allowed).toBe(true);
    expect(res.toolKeys.has("mp/mp_delete_transfer_history")).toBe(false);
    expect(res.toolKeys.has("mp/mp_delete_subscription")).toBe(true);
  });

  it("supports independent group and direct defaults with chat > group/direct > all precedence", () => {
    const plugin = samplePlugin();
    const rules: PluginAuthorizationRule[] = [
      rule({
        id: "r-all",
        chatScope: "all",
        chatId: null,
        allowRead: true,
        allowWrite: false,
      }),
      rule({
        id: "r-direct-deny",
        chatScope: "direct",
        chatId: null,
        enabled: false,
      }),
      rule({
        id: "r-group-write",
        chatScope: "group",
        chatId: null,
        allowRead: true,
        allowWrite: true,
      }),
      rule({
        id: "r-admin-direct-allow",
        chatScope: "chat",
        chatId: adminChatId,
        allowRead: true,
        allowWrite: true,
        allowDestructive: true,
      }),
    ];

    expect(
      pluginAuthorizationUpsertSchema.safeParse({
        pluginId,
        workflowId,
        chatScope: "direct",
        enabled: false,
      }).success,
    ).toBe(true);
    expect(
      pluginAuthorizationUpsertSchema.safeParse({
        pluginId,
        workflowId,
        chatScope: "group",
        chatId: groupChatId,
      }).success,
    ).toBe(false);

    // Ordinary direct chat hits direct deny rule
    expect(
      resolveScopeAuthorizations(
        [plugin],
        rules,
        workflowId,
        wifeChatId,
        "direct",
      ),
    ).toHaveLength(0);

    // Admin direct chat overrides direct deny
    const adminDirect = resolveScopeAuthorizations(
      [plugin],
      rules,
      workflowId,
      adminChatId,
      "direct",
    );
    expect(adminDirect[0]?.source).toBe("chat");
    expect(
      adminDirect[0]?.allowedToolKeys.has("mp/mp_delete_subscription"),
    ).toBe(true);

    // Group chat inherits group read+write rule
    const groupRes = resolveScopeAuthorizations(
      [plugin],
      rules,
      workflowId,
      groupChatId,
      "group",
    );
    expect(groupRes[0]?.source).toBe("group");
    expect([...groupRes[0]!.allowedToolKeys].sort()).toEqual([
      "mp/mp_add_subscription",
      "mp/mp_search_media",
    ]);

    // Unknown chat type falls back to all read-only
    const unknownRes = resolveScopeAuthorizations(
      [plugin],
      rules,
      workflowId,
      "00000000-0000-4000-8000-000000000399",
      "unknown",
    );
    expect(unknownRes[0]?.source).toBe("all");
    expect([...unknownRes[0]!.allowedToolKeys]).toEqual(["mp/mp_search_media"]);
  });
});
