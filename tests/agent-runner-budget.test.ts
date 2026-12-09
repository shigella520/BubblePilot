import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentRunner } from "../modules/ai/agent-runner.js";
import { createMemoryAgentCapability } from "../modules/memory/memory-agent-capability.js";
import { defaultAgentSettings } from "../modules/ai/agent-settings-types.js";
import type { AiRoutingService } from "../modules/ai/ai-routing-service.js";
import type {
  AiRouteRequest,
  AiRouteSuccess,
  AiToolCall,
} from "../modules/ai/ai-types.js";
import {
  MemorySession,
  stripHistoricalCitationMarkers,
  type MemoryService,
} from "../modules/memory/memory-service.js";
import { AgentSettingsService } from "../modules/ai/agent-settings-service.js";
import { InMemoryAgentSettingsRepository } from "./support/in-memory-agent-settings-repository.js";
const request: AiRouteRequest = {
  executionId: "fictional-run",
  nodeId: "ai",
  routeId: "fictional-route",
  messages: [{ role: "user", content: "查一下虚构成员的历史，再比较公开消息" }],
  maxOutputTokens: 1000,
  maxOutputCharacters: 4000,
  temperature: null,
  outputFormat: "text",
  protectedPrompt: null,
  webSearch: "auto",
  memoryEvent: { provider: "fictional", messageId: "fictional-trigger" },
};
function response(calls: AiToolCall[] = [], text = "虚构答案"): AiRouteSuccess {
  return {
    status: "succeeded",
    text,
    toolCalls: calls,
    providerId: "fictional",
    providerName: "fictional",
    providerVersion: 1,
    model: "fictional",
    routeVersion: 1,
    round: 1,
    attemptCount: 1,
    durationMs: 1,
    diagnostics: null,
  };
}
function call(
  id: number,
  name = "query_chat_messages",
  args = "{}",
): AiToolCall {
  return { id: String(id), name, arguments: args };
}
function fixture(
  script: (
    request: AiRouteRequest,
    turn: number,
  ) => Promise<AiRouteSuccess> | AiRouteSuccess,
) {
  const requests: AiRouteRequest[] = [];
  const routing = {
    execute: async (r: AiRouteRequest) => {
      const { runtimeTools: _runtimeTools, ...cloneable } = r;
      void _runtimeTools;
      requests.push(structuredClone(cloneable));
      return script(r, requests.length);
    },
  } as unknown as AiRoutingService;
  const execute = vi.fn(
    (
      _name?: string,
      _args?: string,
      _context?: { maxOutputCharacters?: number },
      _onDiagnostic?: (d: Record<string, unknown>) => void,
    ) => {
      void _name;
      void _args;
      void _context;
      void _onDiagnostic;
      return Promise.resolve(
        JSON.stringify({
          status: "succeeded",
          evidence: [{ ref: "M1", text: "虚构聊天内容" }],
        }),
      );
    },
  );
  const memory = {
    repository: { scopeForEvent: () => Promise.resolve({}) },
    session: () =>
      Promise.resolve({
        execute,
        validate: () => Promise.resolve(true),
        render: (text: string) => text,
        references: () => ["M1"],
      }),
  } as unknown as MemoryService;
  const search = {
    isReady: () => Promise.resolve(true),
    search: vi.fn(() =>
      Promise.resolve({
        durationMs: 1,
        results: [
          {
            title: "fictional",
            snippet: "虚构公开内容",
            url: "https://fictional.example.test",
            publishedAt: null,
            source: null,
          },
        ],
      }),
    ),
  };
  return { routing, memory, search, requests, execute };
}
afterEach(() => vi.useRealTimers());
describe("AgentRunner shared quota integration", () => {
  it("shares mixed batches, counts invalid and cached calls, and pairs every tool call", async () => {
    const f = fixture((_, turn) =>
      turn === 1
        ? response([
            call(1),
            call(2, "web_search", '{"query":"fictional"}'),
            call(3, "web_search", '{"query":"fictional"}'),
            call(4, "web_search", "invalid"),
            call(5),
          ])
        : response(),
    );
    const result = await new AgentRunner(
      f.routing,
      f.search,
      undefined,
      undefined,
      { ...defaultAgentSettings, maxToolCalls: 4 },
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run(request);
    expect(result.agentBudget).toMatchObject({
      modelTurns: 2,
      toolCalls: 4,
      reasons: ["tool-calls"],
      outcome: "budget-completed",
    });
    expect(f.search.search).toHaveBeenCalledTimes(1);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.requests[1]?.tools).toEqual(f.requests[0]?.tools);
    const outputs = f.requests[1]!.messages.filter((m) => m.role === "tool");
    expect(outputs.map((o) => o.toolCallId)).toEqual(["1", "2", "3", "4", "5"]);
    expect(outputs[3]?.content).toContain("invalid-tool-arguments");
    expect(outputs[4]?.content).toContain("current-agent-run");
    expect(result.agentBudget?.toolOutputCharacters).toBe(
      outputs.slice(0, 4).reduce((n, o) => n + (o.content as string).length, 0),
    );
  });
  it("reports live quotas and rejects later calls without removing schemas", async () => {
    const f = fixture((_, n) => (n <= 2 ? response([call(n)]) : response()));
    const result = await new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      { ...defaultAgentSettings, maxToolCalls: 1 },
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({ ...request, webSearch: "disabled" });
    expect(result).toMatchObject({
      status: "succeeded",
      agentBudget: { toolCalls: 1, modelTurns: 3, outcome: "budget-completed" },
    });
    expect(f.execute).toHaveBeenCalledTimes(1);
    const states = f.requests.map((r) => {
      const statuses = r.messages.filter(
        (m) =>
          typeof m.content === "string" &&
          m.content.startsWith("<agent_budget_status>"),
      );
      expect(statuses).toHaveLength(1);
      expect(statuses[0]!.role).toBe("user");
      expect(r.messages.at(-1)).toBe(statuses[0]);
      expect(r.tools).toEqual(f.requests[0]?.tools);
      expect(r.toolChoice).toBe("auto");
      expect(r.messages.filter((m) => m.role === "system")).toEqual(
        f.requests[0]!.messages.filter((m) => m.role === "system"),
      );
      return JSON.parse(
        (statuses[0]!.content as string)
          .replace("<agent_budget_status>", "")
          .replace("</agent_budget_status>", ""),
      ) as Record<string, unknown>;
    });
    expect(states[0]).toMatchObject({
      modelRound: 1,
      maxModelRounds: 3,
      toolCalls: { used: 0, limit: 1, remaining: 1 },
      toolExecutionAvailable: true,
    });
    expect(states[1]).toMatchObject({
      modelRound: 2,
      toolCalls: { used: 1, remaining: 0 },
      toolExecutionAvailable: false,
      finalizationReason: "tool-calls",
    });
    expect(states[2]!.toolOutputCharacters).toEqual(
      states[1]!.toolOutputCharacters,
    );
    expect(states[2]!.modelRoundsAfterThis).toBe(0);
    const rejected = f.requests[2]!.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "2",
    );
    expect(JSON.parse(rejected!.content as string)).toMatchObject({
      status: "unavailable",
      reason: "tool-calls",
    });
  });

  it("does not execute calls during citation correction even with budget remaining", async () => {
    const f = fixture((_, n) =>
      n === 1
        ? response([], "bad")
        : n === 2
          ? response([call(1)])
          : response([], "corrected"),
    );
    f.memory.session = () =>
      Promise.resolve({
        execute: f.execute,
        validate: () => Promise.resolve(true),
        render: (s: string) => (s === "bad" ? null : s),
      } as never);
    const result = await new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({ ...request, webSearch: "disabled" });
    expect(result).toMatchObject({
      status: "succeeded",
      text: "corrected",
      agentBudget: { toolCalls: 0, outcome: "completed" },
    });
    expect(f.execute).not.toHaveBeenCalled();
    expect(
      f.requests[2]?.messages.find((m) => m.role === "tool")?.content,
    ).toContain("citation-correction");
    expect(f.requests[2]?.tools).toEqual(f.requests[0]?.tools);
  });
  it("allows more than the old per-kind limits and applies settings only to the next run", async () => {
    const settings = new AgentSettingsService(
      new InMemoryAgentSettingsRepository(),
    );
    const view = vi.spyOn(settings, "view");
    const f = fixture(async (r) => {
      const count = r.messages.filter((m) => m.role === "tool").length;
      if (count === 1)
        await settings.update({
          ...defaultAgentSettings,
          maxToolCalls: 1,
          expectedVersion: 0,
        });
      return count < 7 &&
        !r.messages.some(
          (m) =>
            typeof m.content === "string" &&
            m.content.includes('"toolExecutionAvailable":false'),
        )
        ? response([call(count)])
        : response();
    });
    const runner = new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      undefined,
      settings,
      { memory: createMemoryAgentCapability(f.memory) },
    );
    const result = await runner.run({ ...request, webSearch: "disabled" });
    expect(result.agentBudget).toMatchObject({
      settings: { version: 0, maxToolCalls: 10 },
      toolCalls: 7,
      modelTurns: 8,
      outcome: "completed",
    });
    const next = await runner.run({ ...request, webSearch: "disabled" });
    expect(next.agentBudget).toMatchObject({
      settings: { version: 1, maxToolCalls: 1 },
      toolCalls: 1,
      modelTurns: 2,
      outcome: "budget-completed",
    });
    expect(view).toHaveBeenCalledTimes(2);
  });
  it("reserves finalization and exactly one citation correction after exhausting N calls", async () => {
    const f = fixture((r, n) =>
      n <= 2
        ? response([call(n)])
        : response([], n === 3 ? "[M99]" : "revised"),
    );
    f.memory.session = () =>
      Promise.resolve({
        execute: f.execute,
        validate: () => Promise.resolve(true),
        references: () => ["M1"],
        render: (text: string) => (text === "[M99]" ? null : text),
      } as never);
    const result = await new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      { ...defaultAgentSettings, maxToolCalls: 2 },
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({ ...request, webSearch: "disabled" });
    expect(result).toMatchObject({
      status: "succeeded",
      text: "revised",
      agentBudget: { modelTurns: 4, toolCalls: 2 },
    });
    expect(
      f.requests
        .slice(2)
        .every(
          (r) =>
            JSON.stringify(r.tools) === JSON.stringify(f.requests[0]?.tools),
        ),
    ).toBe(true);
  });
  it("finalizes on character truncation while preserving source JSON", async () => {
    const f = fixture((_, n) => (n === 1 ? response([call(1)]) : response()));
    f.execute.mockResolvedValue(
      JSON.stringify({
        status: "succeeded",
        evidence: [
          { ref: "M1", text: "retained fictional" },
          { ref: "M2", text: "x".repeat(6000) },
        ],
      }),
    );
    const result = await new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      { ...defaultAgentSettings, maxToolOutputCharacters: 4000 },
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({ ...request, webSearch: "disabled" });
    expect(result.agentBudget).toMatchObject({
      reasons: ["tool-output"],
      outcome: "budget-completed",
    });
    const output = f.requests[1]?.messages.find((m) => m.role === "tool");
    expect(JSON.parse(output!.content as string)).toMatchObject({
      status: "succeeded",
      evidence: [{ ref: "M1" }],
      truncated: true,
    });
    expect(f.requests[1]?.tools).toEqual(f.requests[0]?.tools);
  });
  it("retains tool schemas after a deadline and still honors required web failure policy", async () => {
    vi.useFakeTimers();
    const f = fixture((_, n) =>
      n === 1
        ? response([call(1, "web_search", '{"query":"fictional"}')])
        : response(),
    );
    f.search.search.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10000));
      return { durationMs: 10000, results: [] };
    });
    const runner = new AgentRunner(f.routing, f.search, undefined, undefined, {
      ...defaultAgentSettings,
      maxToolDurationMs: 5000,
    });
    const running = runner.run(request);
    await vi.advanceTimersByTimeAsync(5000);
    const result = await running;
    expect(result).toMatchObject({
      status: "succeeded",
      agentBudget: {
        toolDurationMs: 5000,
        reasons: ["tool-duration"],
        outcome: "budget-completed",
      },
    });
    expect(f.requests[1]?.tools).toEqual(f.requests[0]?.tools);
    f.requests.length = 0;
    const required = runner.run({ ...request, webSearch: "required" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await required).toMatchObject({
      status: "succeeded",
      agentBudget: { outcome: "budget-completed" },
    });
  });
  it("stops at the round limit when the provider ignores finalization", async () => {
    const f = fixture((_, n) => response([call(n)]));
    const result = await new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      { ...defaultAgentSettings, maxToolCalls: 1 },
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({ ...request, webSearch: "disabled" });
    expect(result).toMatchObject({
      status: "failed",
      code: "AI_AGENT_TURN_LIMIT_EXCEEDED",
      agentBudget: { modelTurns: 3, toolCalls: 1, outcome: "failed" },
    });
  });
  it("preserves delivery tool quota when repeated read-only retrieval hits its 80% sub-budget", async () => {
    const deliveryExecute = vi.fn(() =>
      Promise.resolve(
        JSON.stringify({
          status: "succeeded",
          shareUrl: "https://share.example.test/daily",
        }),
      ),
    );
    const deliveryTool = {
      definition: {
        name: "parrotbox_publish",
        description: "Publish daily report.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      },
      diagnostics: "plugin" as const,
      execute: deliveryExecute,
    };
    const f = fixture((_, turn) => {
      if (turn <= 6) return response([call(turn, "query_chat_messages", "{}")]);
      if (turn === 7) return response([call(turn, "parrotbox_publish", "{}")]);
      return response([], "日报已生成：https://share.example.test/daily");
    });
    const recorded: Array<{
      toolCallId: string;
      toolName: string;
      responseDetails: Readonly<Record<string, unknown>> | null;
    }> = [];
    const repository = {
      recordToolExecution: vi.fn((entry: (typeof recorded)[number]) => {
        recorded.push(entry);
        return Promise.resolve();
      }),
    };
    const bigPage = JSON.stringify({
      status: "succeeded",
      evidence: [{ ref: "M1", text: "虚".repeat(14_900) }],
    });
    f.execute.mockImplementation(
      (
        _name?: string,
        _args?: string,
        ctx?: { maxOutputCharacters?: number },
        onDiagnostic?: (d: Record<string, unknown>) => void,
      ) => {
        if ((ctx?.maxOutputCharacters ?? Infinity) < bigPage.length) {
          onDiagnostic?.({
            kind: "memory",
            version: 1,
            status: "succeeded",
            reason: "tool-output",
          });
          return Promise.resolve(
            JSON.stringify({
              status: "succeeded",
              evidence: [{ ref: "M1", text: "虚".repeat(10_000) }],
              truncated: true,
              reason: "tool-output",
            }),
          );
        }
        onDiagnostic?.({ kind: "memory", version: 1, status: "succeeded" });
        return Promise.resolve(bigPage);
      },
    );
    const result = await new AgentRunner(
      f.routing,
      undefined,
      repository as never,
      undefined,
      {
        ...defaultAgentSettings,
        maxToolCalls: 10,
        maxToolOutputCharacters: 90_000,
      },
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({
      ...request,
      webSearch: "disabled",
      runtimeTools: [deliveryTool],
    });
    expect(result).toMatchObject({
      status: "succeeded",
      text: "日报已生成：https://share.example.test/daily",
      agentBudget: {
        outcome: "completed",
        finalizingDueToBudget: false,
      },
    });
    // Turn 1..5 execute query_chat_messages (5th hits read-only sub-budget);
    // Turn 6 is skipped with read-only-budget without consuming toolCalls or exhausting run;
    // Turn 7 executes parrotbox_publish cleanly.
    expect(f.execute).toHaveBeenCalledTimes(5);
    expect(deliveryExecute).toHaveBeenCalledTimes(1);
    expect(
      recorded.find((entry) => entry.toolCallId === "5")?.responseDetails,
    ).toMatchObject({
      readOnlyBudgetReached: true,
      reason: "read-only-budget",
    });
    const skippedMsg = f.requests[6]!.messages.find(
      (m) => m.role === "tool" && m.toolCallId === "6",
    );
    expect(JSON.parse(skippedMsg!.content as string)).toMatchObject({
      status: "unavailable",
      errorCode: "AI_AGENT_READ_ONLY_LIMIT_REACHED",
      reason: "read-only-budget",
    });
    const statusBeforeDelivery = JSON.parse(
      (f.requests[6]!.messages.at(-1)!.content as string)
        .replace("<agent_budget_status>", "")
        .replace("</agent_budget_status>", ""),
    ) as {
      toolExecutionAvailable: boolean;
      readOnlyRetrieval?: { exhausted: boolean };
    };
    expect(statusBeforeDelivery.toolExecutionAvailable).toBe(true);
    expect(statusBeforeDelivery.readOnlyRetrieval?.exhausted).toBe(true);
  });
  it("propagates provider reasoningState across tool-loop turns in AgentRunner", async () => {
    const state = {
      sourceProviderId: "fictional",
      apiKind: "chat-completions" as const,
      reasoningContent: "Need to check archived chat first.",
    };
    const f = fixture((_, turn) =>
      turn === 1
        ? { ...response([call(1)]), reasoningState: state }
        : response([], "最终回复"),
    );
    const result = await new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      defaultAgentSettings,
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({ ...request, webSearch: "disabled" });
    expect(result).toMatchObject({ status: "succeeded", text: "最终回复" });
    const assistantMsg = f.requests[1]?.messages.find(
      (m) => m.role === "assistant",
    );
    expect(assistantMsg?.reasoningState).toEqual(state);
  });
});

describe("citation delivery preserves the user's task", () => {
  it.each(["web", "history", "mixed"])(
    "preserves the answer after invalid citations in %s results",
    async (mode) => {
      const calls = [
        ...(mode !== "history"
          ? [call(1, "web_search", '{"query":"fictional service"}')]
          : []),
        ...(mode !== "web" ? [call(2)] : []),
      ];
      const answer = "虚构方案：提供部署服务；公开资料需进一步核实 [M999]。";
      const f = fixture((_, turn) =>
        turn === 1 ? response(calls) : response([], answer),
      );
      // Use the production renderer with no registered sources: M999 is never valid.
      const renderer = new MemorySession(f.memory, {} as never);
      f.memory.session = () =>
        Promise.resolve({
          execute: f.execute,
          validate: () => Promise.resolve(true),
          render: renderer.render.bind(renderer),
          references: () => [],
        } as never);
      const result = await new AgentRunner(
        f.routing,
        f.search,
        undefined,
        undefined,
        undefined,
        undefined,
        { memory: createMemoryAgentCapability(f.memory) },
      ).run(request);
      expect(result).toMatchObject({
        status: "succeeded",
        text: "虚构方案：提供部署服务；公开资料需进一步核实。",
        agentBudget: {
          modelTurns: 3,
          toolCalls: calls.length,
          citationHandling: {
            invalidResponses: 2,
            correctionAttempts: 1,
            finalAction: "markers-removed",
          },
        },
      });
      const correction = f.requests[2]!;
      expect(correction.tools).toEqual(f.requests[0]?.tools);
      expect(JSON.stringify(correction.messages)).toContain(
        "preserving the original user task",
      );
      expect(JSON.stringify(correction.messages)).not.toContain(
        "Use only relevant historical evidence",
      );
    },
  );

  it("delivers a corrected answer and records the correction", async () => {
    const f = fixture((_, turn) =>
      response([], turn === 1 ? "虚构建议 [M999]" : "虚构建议"),
    );
    const renderer = new MemorySession(f.memory, {} as never);
    f.memory.session = () =>
      Promise.resolve({
        validate: () => Promise.resolve(true),
        render: renderer.render.bind(renderer),
      } as never);
    const result = await new AgentRunner(
      f.routing,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { memory: createMemoryAgentCapability(f.memory) },
    ).run({ ...request, webSearch: "disabled" });
    expect(result).toMatchObject({
      status: "succeeded",
      text: "虚构建议",
      agentBudget: {
        modelTurns: 2,
        citationHandling: {
          invalidResponses: 1,
          correctionAttempts: 1,
          finalAction: "corrected",
        },
      },
    });
  });

  it.each(["", "[M999]", "not-json"])(
    "fails explicitly instead of inventing a historical reply for %s",
    async (answer) => {
      const f = fixture(() => response([], answer));
      const renderer = new MemorySession(f.memory, {} as never);
      f.memory.session = () =>
        Promise.resolve({
          validate: () => Promise.resolve(true),
          render: renderer.render.bind(renderer),
        } as never);
      const result = await new AgentRunner(
        f.routing,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { memory: createMemoryAgentCapability(f.memory) },
      ).run({
        ...request,
        webSearch: "disabled",
        outputFormat: answer === "not-json" ? "json" : "text",
      });
      expect(result).toMatchObject({
        status: "failed",
        code: "AI_OUTPUT_FORMAT_INVALID",
      });
      expect(f.requests.length).toBeLessThanOrEqual(2);
    },
  );

  it("strips markers from nested JSON strings without damaging structure or URLs", () => {
    const input = {
      answer: "虚构答案 [M999]",
      items: ["来源 [M1]", 3],
      url: "https://example.test/reference",
    };
    expect(
      JSON.parse(
        stripHistoricalCitationMarkers(JSON.stringify(input), "json")!,
      ),
    ).toEqual({
      answer: "虚构答案",
      items: ["来源", 3],
      url: input.url,
    });
    expect(stripHistoricalCitationMarkers("{broken", "json")).toBeNull();
  });
});
