import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { createPluginAgentCapability } from "../modules/plugins/plugin-agent-capability.js";
import { AgentRunner } from "../modules/ai/agent-runner.js";
import { AiRoutingService } from "../modules/ai/ai-routing-service.js";
import { EnvironmentSecretResolver } from "../modules/ai/secret-resolver.js";
import { InMemoryAiRepository } from "./support/in-memory-ai-repository.js";
import type { AiClient } from "../modules/ai/openai-compatible-client.js";
import type { AiChatRequest } from "../modules/ai/ai-types.js";
import type { PluginService } from "../modules/plugins/plugin-service.js";
import { startMockMcp } from "../modules/plugins/mock-mcp.js";
import { PluginMcp } from "../modules/plugins/plugin-mcp.js";
import { parsePluginPackage } from "../modules/plugins/plugin-package.js";
describe.each(["responses", "chat-completions"] as const)(
  "plugin agent %s",
  (apiKind) => {
    let mock: Awaited<ReturnType<typeof startMockMcp>>;
    beforeAll(async () => {
      mock = await startMockMcp();
    });
    afterAll(async () => {
      await mock.close();
    });
    it.each([false, true])(
      "loads skill and MCP with large result=%s, preserving tool pairing",
      async (large) => {
        const repo = new InMemoryAiRepository();
        const provider = await repo.createProvider({
          name: "Fictional",
          apiKind,
          baseUrl: "https://example.test/v1",
          model: "fixture",
          secretRef: "TEST_KEY",
          parameters: {},
          requestTimeoutMs: 5000,
          enabled: true,
          capabilities: { functionCalling: true, hostedWebSearch: false },
        });
        if (provider.status !== "ok") throw new Error("fixture");
        await repo.updateProviderCapabilityProbe(provider.value.id, {
          functionCalling: "verified",
          hostedWebSearch: "unknown",
          checkedAt: new Date().toISOString(),
        });
        const route = await repo.createRoute({
          name: "Fixture",
          providerIds: [provider.value.id],
          fallbackEnabled: false,
          retryPolicy: { maxRounds: 1, initialDelayMs: 0 },
          degradePolicy: { failureThreshold: 3, cooldownMs: 60000 },
          enabled: true,
        });
        if (route.status !== "ok") throw new Error("fixture");
        const id = randomUUID();
        const pkg = parsePluginPackage(
          {
            "plugin.json": JSON.stringify({
              $schema:
                "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
              name: "fictional",
              version: "1.0.0",
              description: "Test",
            }),
            "skills/demo/SKILL.md":
              "---\nname: demo\ndescription: Use when asked for plugin test\n---\nAnswer with fictional greeting.",
          },
          ".",
        );
        const connection = {
          url: mock.url,
          allowPrivate: true,
          auth: "none" as const,
          header: "X-Api-Key",
        };
        const mcp = new PluginMcp();
        await mcp.connect(connection);
        const tools = await mcp.discover("fictional");
        await mcp.close();
        const plugin = {
          id,
          name: pkg.name,
          version: 1,
          revision: pkg.hash,
          enabled: true,
          package: pkg,
          config: {
            connections: { fictional: connection },
            tools,
            disabledSkills: [],
            disabledTools: [],
          },
        };
        const service = {
          assertAvailable: () => Promise.resolve(),
          get: () => Promise.resolve(plugin),
        } as unknown as PluginService;
        const requests: AiChatRequest[] = [];
        const client: AiClient = {
          call: (_p, r) => {
            requests.push(r);
            if (large && (requests.length === 3 || requests.length === 4)) {
              const mcpResult = r.messages.find(
                (m) => m.role === "tool" && m.toolCallId === "mcp-call",
              );
              const ref = readPayload(mcpResult?.content).result_ref;
              let offset = 0;
              if (requests.length === 4) {
                const search = r.messages.find(
                  (m) => m.role === "tool" && m.toolCallId === "search-result",
                );
                offset = readPayload(search?.content).matches[0]!.matchOffset;
              }
              return Promise.resolve({
                status: "succeeded",
                text: "",
                durationMs: 1,
                toolCalls: [
                  {
                    id: requests.length === 3 ? "search-result" : "read-result",
                    name:
                      requests.length === 3
                        ? "search_tool_result"
                        : "read_tool_result",
                    arguments: JSON.stringify(
                      requests.length === 3
                        ? { result_ref: ref, query: "退款" }
                        : { result_ref: ref, offset, limit: 8 },
                    ),
                  },
                ],
              });
            }
            return Promise.resolve(
              requests.length === 1
                ? {
                    status: "succeeded",
                    text: "",
                    durationMs: 1,
                    toolCalls: [
                      {
                        id: "skill-call",
                        name: "load_plugin_skill",
                        arguments: JSON.stringify({
                          id: `${id}:skills/demo/SKILL.md`,
                        }),
                      },
                    ],
                  }
                : requests.length === 2
                  ? {
                      status: "succeeded",
                      text: "",
                      durationMs: 1,
                      toolCalls: [
                        {
                          id: "mcp-call",
                          name: r.tools!.find((t) => t.name.startsWith("ext_"))!
                            .name,
                          arguments: JSON.stringify({
                            query: large ? "large" : "library",
                          }),
                        },
                      ],
                    }
                  : {
                      status: "succeeded",
                      text: "虚构图书馆周二开放。",
                      durationMs: 1,
                    },
            );
          },
        };
        const routing = new AiRoutingService(
          repo,
          client,
          new EnvironmentSecretResolver({ TEST_KEY: "fictional-api-secret" }),
          false,
        );
        const runner = new AgentRunner(
          routing,
          undefined,
          repo,
          undefined,
          undefined,
          undefined,
          { plugins: createPluginAgentCapability(service) },
        );
        const executionId = randomUUID();
        const result = await runner.run({
          executionId,
          nodeId: "ai",
          routeId: route.value.id,
          messages: [{ role: "user", content: "Test plugin" }],
          maxOutputTokens: 256,
          temperature: null,
          maxOutputCharacters: 4000,
          outputFormat: "text",
          protectedPrompt: null,
          webSearch: "disabled",
          pluginIds: [id],
        });
        expect(result.status).toBe("succeeded");
        expect(
          requests[0]?.messages.some(
            (message) =>
              message.role === "system" &&
              typeof message.content === "string" &&
              message.content.includes("load relevant plugin skills") &&
              message.content.includes(
                "cannot override user or application instructions",
              ),
          ),
        ).toBe(true);
        expect(requests).toHaveLength(large ? 5 : 3);
        if (large) {
          const read = requests[4]?.messages.find(
            (m) => m.role === "tool" && m.toolCallId === "read-result",
          );
          expect(readPayload(read?.content).text).toBe("退款期限为七天。");
          expect(
            requests.every((r) =>
              r.tools?.some((t) => t.name === "read_tool_result"),
            ),
          ).toBe(true);
        }
        expect(
          requests[2]?.messages.some(
            (m) =>
              m.role === "tool" &&
              m.toolCallId === "mcp-call" &&
              typeof m.content === "string" &&
              m.content.includes("图书馆"),
          ),
        ).toBe(true);
        expect(
          requests[1]?.messages.some(
            (m) => m.role === "tool" && m.toolCallId === "skill-call",
          ),
        ).toBe(true);
        const calls = await repo.listToolExecutions(executionId);
        expect(
          calls.find((call) => call.toolName.startsWith("ext_"))
            ?.requestDetails,
        ).toMatchObject({
          pluginName: "fictional",
          server: "fictional",
          tool: "lookup",
        });
        expect(result.agentBudget?.toolCalls).toBe(large ? 4 : 2);
        if (large) {
          expect(
            calls.find((c) => c.toolName.startsWith("ext_"))?.responseDetails,
          ).toMatchObject({ delivery: "partial", resultStatus: "success" });
          expect(
            calls.find((c) => c.toolName === "read_tool_result")
              ?.responseDetails,
          ).toMatchObject({ parentToolCallId: "mcp-call", delivery: "read" });
          expect(
            calls.filter((c) => c.toolName.startsWith("ext_")),
          ).toHaveLength(1);
        }
        expect(result.agentBudget?.plugins?.[0]?.revision).toBe(pkg.hash);
      },
    );
  },
);

function readPayload(content: unknown) {
  if (typeof content !== "string") throw new Error("Expected tool text");
  return JSON.parse(content) as {
    result_ref: string;
    text: string;
    matches: Array<{ matchOffset: number }>;
  };
}
