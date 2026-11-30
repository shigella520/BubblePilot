import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { startMockMcp } from "../modules/plugins/mock-mcp.js";
import { PluginMcp } from "../modules/plugins/plugin-mcp.js";
import { toolContractHash } from "../modules/plugins/plugin-tool-sync.js";
import {
  toolOrdered,
  type ApprovedTool,
  type PluginConfiguration,
} from "../modules/plugins/plugin-types.js";

let server: Awaited<ReturnType<typeof startMockMcp>>;
beforeAll(async () => {
  server = await startMockMcp(0, {
    register: (mcp) => {
      const tool = (
        name: string,
        meta: Record<string, unknown>,
        readOnly: boolean,
      ) =>
        mcp.registerTool(
          name,
          {
            description: `虚构工具 ${name}`,
            inputSchema: { id: z.string() },
            annotations: { readOnlyHint: readOnly },
            _meta: meta,
          },
          () => Promise.resolve({ content: [{ type: "text", text: "{}" }] }),
        );
      tool("revoke_note", { "bubblepilot/ordering": "chat" }, false);
      tool("read_note", { "bubblepilot/ordering": "chat" }, true);
      tool("create_note", {}, false);
    },
  });
});
afterAll(() => server.close());

async function discover() {
  const client = new PluginMcp();
  try {
    await client.connect({
      url: server.url,
      allowPrivate: true,
      auth: "none",
      header: "X-Api-Key",
    });
    return await client.discover("fictional");
  } finally {
    await client.close();
  }
}

describe("plugin tool ordering", () => {
  it("discovers the ordering declaration, ignoring it on read-only tools", async () => {
    const tools = Object.fromEntries(
      (await discover()).map((t) => [t.definition.name, t]),
    );
    expect(tools.revoke_note?.ordering).toBe("chat");
    expect(tools.read_note?.ordering).toBeUndefined();
    expect(tools.create_note?.ordering).toBeUndefined();
    expect(tools.lookup?.ordering).toBeUndefined();
  });

  it("keeps approvals of tools without a declaration and reviews declared ones", async () => {
    const tools = await discover();
    const revoke = tools.find((t) => t.definition.name === "revoke_note")!;
    const withoutOrdering: ApprovedTool = { ...revoke };
    delete withoutOrdering.ordering;
    expect(toolContractHash(revoke)).not.toBe(
      toolContractHash(withoutOrdering),
    );
  });

  it("lets the administrator override the declaration", async () => {
    const tools = await discover();
    const revoke = tools.find((t) => t.definition.name === "revoke_note")!;
    const create = tools.find((t) => t.definition.name === "create_note")!;
    const config = (toolOrdering?: PluginConfiguration["toolOrdering"]) =>
      ({
        connections: {},
        tools,
        disabledSkills: [],
        disabledTools: [],
        ...(toolOrdering ? { toolOrdering } : {}),
      }) satisfies PluginConfiguration;
    expect(toolOrdered(config(), revoke)).toBe(true);
    expect(toolOrdered(config(), create)).toBe(false);
    expect(
      toolOrdered(config({ "fictional/revoke_note": "none" }), revoke),
    ).toBe(false);
    expect(
      toolOrdered(config({ "fictional/create_note": "chat" }), create),
    ).toBe(true);
  });
});
