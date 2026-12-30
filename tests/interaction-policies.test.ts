import { describe, expect, it } from "vitest";

import {
  interactionPolicyUpsertSchema,
  normalizeInteractionPolicyConfig,
  parseIdleCapabilityConfig,
  parseScheduledCapabilityConfig,
  resolveEffectiveInteractionEnabled,
  selectEffectiveInteractionPolicy,
  type InteractionPolicyRule,
} from "../modules/capabilities/index.js";
import { PluginSession } from "../modules/plugins/plugin-session.js";
import type {
  ApprovedTool,
  InstalledPlugin,
} from "../modules/plugins/plugin-types.js";
import { toolContractHash } from "../modules/plugins/plugin-tool-sync.js";

const workflowId = "00000000-0000-4000-8000-000000000501";
const familyChatId = "00000000-0000-4000-8000-000000000601";
const workChatId = "00000000-0000-4000-8000-000000000602";

function makeRule(
  overrides: Partial<InteractionPolicyRule> & {
    id: string;
    capability: InteractionPolicyRule["capability"];
    chatScope: InteractionPolicyRule["chatScope"];
    chatId: string | null;
    enabled: boolean;
  },
): InteractionPolicyRule {
  return {
    workflowId,
    config: {},
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

function makeTool(
  server: string,
  name: string,
  extra: Partial<ApprovedTool> = {},
): ApprovedTool {
  const base: ApprovedTool = {
    server,
    definition: {
      name,
      description: `Tool ${name}`,
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    riskTier: "write",
    riskSource: "meta",
    hash: "",
    ...extra,
  };
  base.hash = toolContractHash(base);
  return base;
}

describe("interaction capability policies (Model 2)", () => {
  it("validates chatScope and chatId invariants on upsert", () => {
    expect(
      interactionPolicyUpsertSchema.safeParse({
        workflowId,
        capability: "message",
        chatScope: "all",
        enabled: true,
      }).success,
    ).toBe(true);
    expect(
      interactionPolicyUpsertSchema.safeParse({
        workflowId,
        capability: "message",
        chatScope: "all",
        chatId: familyChatId,
        enabled: true,
      }).success,
    ).toBe(false);
    expect(
      interactionPolicyUpsertSchema.safeParse({
        workflowId,
        capability: "scheduled",
        chatScope: "chat",
        enabled: true,
      }).success,
    ).toBe(false);
    expect(
      interactionPolicyUpsertSchema.safeParse({
        workflowId,
        capability: "scheduled",
        chatScope: "chat",
        chatId: familyChatId,
        enabled: true,
      }).success,
    ).toBe(true);
  });

  it("lets explicit chat override supersede workflow all-chat default (including explicit deny)", () => {
    const rules: InteractionPolicyRule[] = [
      makeRule({
        id: "rule-all",
        capability: "message",
        chatScope: "all",
        chatId: null,
        enabled: true,
      }),
      makeRule({
        id: "rule-deny-work",
        capability: "message",
        chatScope: "chat",
        chatId: workChatId,
        enabled: false,
      }),
    ];

    expect(
      selectEffectiveInteractionPolicy(
        rules,
        workflowId,
        "message",
        familyChatId,
      )?.id,
    ).toBe("rule-all");
    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "message",
        familyChatId,
      ),
    ).toEqual({ enabled: true, source: "all" });

    expect(
      selectEffectiveInteractionPolicy(rules, workflowId, "message", workChatId)
        ?.id,
    ).toBe("rule-deny-work");
    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "message",
        workChatId,
      ),
    ).toEqual({ enabled: false, source: "chat" });
  });

  it("supports default-off with explicit chat allow override", () => {
    const rules: InteractionPolicyRule[] = [
      makeRule({
        id: "rule-all-off",
        capability: "idle",
        chatScope: "all",
        chatId: null,
        enabled: false,
      }),
      makeRule({
        id: "rule-allow-family",
        capability: "idle",
        chatScope: "chat",
        chatId: familyChatId,
        enabled: true,
      }),
    ];

    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "idle",
        familyChatId,
      ),
    ).toEqual({ enabled: true, source: "chat" });
    expect(
      resolveEffectiveInteractionEnabled(rules, workflowId, "idle", workChatId),
    ).toEqual({ enabled: false, source: "all" });
  });

  it("enforces chat > group/direct > all precedence independently by chat type", () => {
    const rules: InteractionPolicyRule[] = [
      makeRule({
        id: "rule-all-off",
        capability: "message",
        chatScope: "all",
        chatId: null,
        enabled: false,
      }),
      makeRule({
        id: "rule-direct-on",
        capability: "message",
        chatScope: "direct",
        chatId: null,
        enabled: true,
      }),
      makeRule({
        id: "rule-group-off",
        capability: "message",
        chatScope: "group",
        chatId: null,
        enabled: false,
      }),
      makeRule({
        id: "rule-family-group-on",
        capability: "message",
        chatScope: "chat",
        chatId: familyChatId,
        enabled: true,
      }),
      makeRule({
        id: "rule-work-direct-off",
        capability: "message",
        chatScope: "chat",
        chatId: workChatId,
        enabled: false,
      }),
    ];

    expect(
      interactionPolicyUpsertSchema.safeParse({
        workflowId,
        capability: "message",
        chatScope: "direct",
        enabled: true,
      }).success,
    ).toBe(true);
    expect(
      interactionPolicyUpsertSchema.safeParse({
        workflowId,
        capability: "message",
        chatScope: "group",
        chatId: familyChatId,
        enabled: false,
      }).success,
    ).toBe(false);

    // Other direct chat inherits direct=true
    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "message",
        "00000000-0000-4000-8000-000000000699",
        false,
        "direct",
      ),
    ).toEqual({ enabled: true, source: "direct" });

    // Explicitly denied direct chat overrides direct=true
    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "message",
        workChatId,
        false,
        "direct",
      ),
    ).toEqual({ enabled: false, source: "chat" });

    // Other group chat inherits group=false
    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "message",
        "00000000-0000-4000-8000-000000000698",
        false,
        "group",
      ),
    ).toEqual({ enabled: false, source: "group" });

    // Explicitly allowed group chat overrides group=false
    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "message",
        familyChatId,
        false,
        "group",
      ),
    ).toEqual({ enabled: true, source: "chat" });

    // Unknown chat type falls back to all=false
    expect(
      resolveEffectiveInteractionEnabled(
        rules,
        workflowId,
        "message",
        "00000000-0000-4000-8000-000000000697",
        false,
        "unknown",
      ),
    ).toEqual({ enabled: false, source: "all" });
  });

  it("normalizes scheduled and idle config only on all-chat scope and ignores chat-scope config", () => {
    const scheduled = normalizeInteractionPolicyConfig("scheduled", "all", {
      timeZone: "Asia/Shanghai",
      memberPendingLimit: 12,
    });
    expect(parseScheduledCapabilityConfig(scheduled)).toEqual({
      timeZone: "Asia/Shanghai",
      memberPendingLimit: 12,
    });
    expect(
      normalizeInteractionPolicyConfig("scheduled", "chat", {
        timeZone: "UTC",
      }),
    ).toEqual({});

    const idle = normalizeInteractionPolicyConfig("idle", "all", {
      idleMinutes: 90,
      timeZone: "Asia/Shanghai",
      dailyLimit: 3,
      quietPeriods: [{ days: [1, 2, 3, 4, 5], start: "23:00", end: "08:00" }],
      taskInstruction: "只在有自然话题时发一条简短消息。",
    });
    const parsedIdle = parseIdleCapabilityConfig(idle);
    expect(parsedIdle.idleMinutes).toBe(90);
    expect(parsedIdle.dailyLimit).toBe(3);
    expect(parsedIdle.quietPeriods).toHaveLength(1);
  });
});

describe("Model 3 automatic plugin transport binding derivation", () => {
  const sandboxPluginId = "00000000-0000-4000-8000-000000000701";
  const imageGenPluginId = "00000000-0000-4000-8000-000000000702";

  const sandboxPlugin: InstalledPlugin = {
    id: sandboxPluginId,
    name: "sandbox-demo",
    enabled: true,
    version: 1,
    revision: "a".repeat(64),
    package: {
      name: "sandbox-demo",
      version: "1.0.0",
      description: "Fictional sandbox",
      format: "portable-1",
      skills: [],
      servers: [
        {
          name: "sandbox",
          url: "http://sandbox.example.test/mcp",
          headers: {},
        },
      ],
      files: {},
      hash: "a".repeat(64),
    },
    config: {
      connections: {
        sandbox: {
          url: "http://sandbox.example.test/mcp",
          allowPrivate: true,
          auth: "none",
          header: "X-Api-Key",
        },
      },
      tools: [
        makeTool("sandbox", "run_python", {
          transportKind: "sandbox",
          transportWorkspacePrefix: "/workspace/",
          attachmentTransferVersion: 1,
          transportAttachmentRequiredTools: ["run_python", "transfer_put"],
          fileExportVersion: 1,
          exportFileTypes: ["png", "jpeg", "pdf"],
          transportExportRequiredTools: ["run_python", "export_read"],
        }),
        makeTool("sandbox", "transfer_put"),
        makeTool("sandbox", "export_read"),
      ],
      disabledSkills: [],
      disabledTools: [],
    },
  };

  const imageGenPlugin: InstalledPlugin = {
    id: imageGenPluginId,
    name: "image-gen-demo",
    enabled: true,
    version: 1,
    revision: "b".repeat(64),
    package: {
      name: "image-gen-demo",
      version: "1.0.0",
      description: "Fictional image generator",
      format: "portable-1",
      skills: [],
      servers: [
        { name: "gen", url: "http://gen.example.test/mcp", headers: {} },
      ],
      files: {},
      hash: "b".repeat(64),
    },
    config: {
      connections: {
        gen: {
          url: "http://gen.example.test/mcp",
          allowPrivate: true,
          auth: "none",
          header: "X-Api-Key",
        },
      },
      tools: [
        makeTool("gen", "generate_image", {
          transportKind: "generator",
          transportWorkspacePrefix: "/workspace/gen/",
          fileExportVersion: 1,
          exportFileTypes: ["png", "jpeg"],
          transportExportRequiredTools: ["generate_image", "export_read"],
        }),
        makeTool("gen", "export_read"),
      ],
      disabledSkills: [],
      disabledTools: [],
    },
  };

  it("derives attachmentHandling, imageReply, and generator directly from authorized plugins", () => {
    const allowedByPlugin = new Map<string, ReadonlySet<string>>([
      [
        sandboxPluginId,
        new Set([
          "sandbox/run_python",
          "sandbox/transfer_put",
          "sandbox/export_read",
        ]),
      ],
      [imageGenPluginId, new Set(["gen/generate_image", "gen/export_read"])],
    ]);
    const session = new PluginSession(
      {} as never,
      [sandboxPlugin, imageGenPlugin],
      allowedByPlugin,
    );
    const derived = session.deriveTransportBindings();
    expect(derived.attachmentHandling).toMatchObject({
      enabled: true,
      pluginId: sandboxPluginId,
      server: "sandbox",
    });
    expect(derived.imageReply).toEqual({
      enabled: true,
      pluginId: sandboxPluginId,
      server: "sandbox",
      allowedTypes: ["png", "jpeg", "pdf"],
    });
    expect(derived.generator).toEqual({
      pluginId: imageGenPluginId,
      server: "gen",
    });
  });

  it("omits derived bindings when anchor tools are excluded by Model 3 authorization", () => {
    const allowedByPlugin = new Map<string, ReadonlySet<string>>([
      [sandboxPluginId, new Set<string>()],
    ]);
    const session = new PluginSession(
      {} as never,
      [sandboxPlugin],
      allowedByPlugin,
    );
    expect(session.deriveTransportBindings()).toEqual({});
  });
});
