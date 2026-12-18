import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { startMockMcp } from "../modules/plugins/mock-mcp.js";
import { PluginMcp } from "../modules/plugins/plugin-mcp.js";
import {
  compareTools,
  toolContractHash,
} from "../modules/plugins/plugin-tool-sync.js";
import {
  isRiskUpgrade,
  toolRiskTier,
  type ApprovedTool,
  type PluginConfiguration,
} from "../modules/plugins/plugin-types.js";

let server: Awaited<ReturnType<typeof startMockMcp>>;
beforeAll(async () => {
  server = await startMockMcp(0, {
    register: (mcp) => {
      mcp.registerTool(
        "explicit_destructive",
        {
          description: "Explicit meta destructive",
          inputSchema: { id: z.string() },
          annotations: { readOnlyHint: true },
          _meta: { "bubblepilot/risk": "destructive" },
        },
        () => Promise.resolve({ content: [{ type: "text", text: "ok" }] }),
      );
      mcp.registerTool(
        "annotated_read",
        {
          description: "Annotated read-only",
          inputSchema: {},
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
        () => Promise.resolve({ content: [{ type: "text", text: "ok" }] }),
      );
      mcp.registerTool(
        "annotated_write",
        {
          description: "Annotated write",
          inputSchema: {},
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        () => Promise.resolve({ content: [{ type: "text", text: "ok" }] }),
      );
      mcp.registerTool(
        "annotated_destructive",
        {
          description: "Annotated destructive",
          inputSchema: {},
          annotations: { readOnlyHint: false, destructiveHint: true },
        },
        () => Promise.resolve({ content: [{ type: "text", text: "ok" }] }),
      );
      mcp.registerTool(
        "unannotated_default",
        {
          description: "No annotations or meta",
          inputSchema: {},
        },
        () => Promise.resolve({ content: [{ type: "text", text: "ok" }] }),
      );
    },
  });
});
afterAll(() => server.close());

function makeTool(riskTier?: ApprovedTool["riskTier"]): ApprovedTool {
  const base: ApprovedTool = {
    server: "srv",
    definition: {
      name: "demo",
      description: "Demo tool",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    ...(riskTier ? { riskTier } : {}),
    hash: "",
  };
  base.hash = toolContractHash(base);
  return base;
}

describe("plugin tool risk tiers", () => {
  it("derives risk tiers from explicit _meta, standard MCP annotations, and conservative default", async () => {
    const mcp = new PluginMcp();
    try {
      await mcp.connect({
        url: server.url,
        allowPrivate: true,
        auth: "none",
        header: "X-Api-Key",
      });
      const tools = await mcp.discover("srv");
      const byName = Object.fromEntries(
        tools.map((t) => [
          t.definition.name,
          { riskTier: t.riskTier, riskSource: t.riskSource },
        ]),
      );
      expect(byName).toEqual({
        lookup: { riskTier: "read", riskSource: "annotations" },
        explicit_destructive: { riskTier: "destructive", riskSource: "meta" },
        annotated_read: { riskTier: "read", riskSource: "annotations" },
        annotated_write: { riskTier: "write", riskSource: "annotations" },
        annotated_destructive: {
          riskTier: "destructive",
          riskSource: "annotations",
        },
        unannotated_default: { riskTier: "write", riskSource: "default" },
      });
    } finally {
      await mcp.close();
    }
  });

  it("applies administrator overrides and falls back conservatively to write for legacy tools", () => {
    const legacy = makeTool(undefined);
    const readTool = makeTool("read");
    const cfg = (
      overrides?: PluginConfiguration["toolRiskOverrides"],
    ): PluginConfiguration => ({
      connections: {},
      tools: [legacy, readTool],
      disabledSkills: [],
      disabledTools: [],
      ...(overrides ? { toolRiskOverrides: overrides } : {}),
    });
    expect(toolRiskTier(cfg(), legacy)).toBe("write");
    expect(toolRiskTier(cfg(), readTool)).toBe("read");
    expect(toolRiskTier(cfg({ "srv/demo": "destructive" }), readTool)).toBe(
      "destructive",
    );
  });

  it("requires review on risk escalation while allowing legacy backfill and downgrade", () => {
    expect(isRiskUpgrade("read", "write")).toBe(true);
    expect(isRiskUpgrade("read", "destructive")).toBe(true);
    expect(isRiskUpgrade("write", "destructive")).toBe(true);
    expect(isRiskUpgrade("destructive", "write")).toBe(false);
    expect(isRiskUpgrade(undefined, "destructive")).toBe(false);

    expect(compareTools(makeTool("read"), makeTool("write")).kind).toBe(
      "review",
    );
    expect(compareTools(makeTool("write"), makeTool("destructive")).kind).toBe(
      "review",
    );
    expect(compareTools(makeTool(undefined), makeTool("read"))).toMatchObject({
      kind: "format",
      paths: ["/riskTier"],
    });
    expect(compareTools(makeTool(undefined), makeTool("write"))).toMatchObject({
      kind: "format",
      paths: ["/riskTier"],
    });
    expect(compareTools(makeTool("destructive"), makeTool("write")).kind).toBe(
      "compatible",
    );
  });
});
