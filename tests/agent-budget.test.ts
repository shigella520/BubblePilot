import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentBudget,
  AgentToolTimeout,
  computeDeliveryReserve,
  fitToolOutput,
} from "../modules/ai/agent-budget.js";
import { defaultAgentSettings } from "../modules/ai/agent-settings-types.js";
const settings = {
  ...defaultAgentSettings,
  source: "defaults" as const,
  version: 0,
  updatedAt: null,
};
afterEach(() => vi.useRealTimers());
describe("shared Agent budget", () => {
  it("fits whole structured sources and never labels discarded results as no-results", () => {
    const evidence = [
      { ref: "M1", text: "fictional first", senderId: "fictional" },
      { ref: "M2", text: "x".repeat(1000) },
    ];
    const output = fitToolOutput(
      JSON.stringify({ status: "succeeded", evidence }),
      250,
    );
    expect(JSON.parse(output.content!)).toEqual({
      status: "succeeded",
      evidence: [evidence[0]],
      truncated: true,
      reason: "tool-output",
    });
    expect(
      fitToolOutput(JSON.stringify({ status: "succeeded", evidence }), 5),
    ).toEqual({ content: null, truncated: true });
  });
  it("counts actual serialized output including repeated results and source metadata", async () => {
    const budget = new AgentBudget(settings);
    const output = JSON.stringify({
      status: "succeeded",
      evidence: [{ ref: "M1", text: "虚构" }],
    });
    for (let n = 0; n < 3; n++)
      budget.append(await budget.execute(() => Promise.resolve(output)));
    expect(budget.snapshot.toolCalls).toBe(3);
    expect(budget.snapshot.toolOutputCharacters).toBe(output.length * 3);
    expect(budget.exhausted).toBe(false);
  });
  it("aborts over-time operations, excludes model waiting time, and bounds duration", async () => {
    vi.useFakeTimers();
    const budget = new AgentBudget({ ...settings, maxToolDurationMs: 5000 });
    let signal: AbortSignal | undefined;
    const result = budget.execute(async (ctx) => {
      signal = ctx.signal;
      await new Promise((resolve) => setTimeout(resolve, 8000));
      return "late";
    });
    const assertion = expect(result).rejects.toBeInstanceOf(AgentToolTimeout);
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
    expect(signal?.aborted).toBe(true);
    expect(budget.snapshot).toMatchObject({
      toolCalls: 1,
      toolDurationMs: 5000,
      reasons: ["tool-duration"],
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(budget.snapshot.toolDurationMs).toBe(5000);
  });
  it("does not charge control messages to the evidence budget", () => {
    const budget = new AgentBudget(settings);
    const output = budget.append(
      JSON.stringify({
        evidence: [
          { text: "x".repeat(settings.maxToolOutputCharacters + 100) },
        ],
        status: "succeeded",
      }),
    );
    expect(JSON.parse(output)).toMatchObject({
      status: "unavailable",
      budgetScope: "current-agent-run",
    });
    expect(budget.snapshot).toMatchObject({
      toolOutputCharacters: 0,
      reasons: ["tool-output"],
    });
  });
  it("computes bounded 80/20 delivery reserves across runtime settings", () => {
    expect(
      computeDeliveryReserve({
        ...defaultAgentSettings,
        maxToolOutputCharacters: 64_000,
        maxToolCalls: 10,
      }),
    ).toEqual({ outputCharacters: 12_800, toolCalls: 2 });
    expect(
      computeDeliveryReserve({
        ...defaultAgentSettings,
        maxToolOutputCharacters: 90_000,
        maxToolCalls: 10,
      }),
    ).toEqual({ outputCharacters: 18_000, toolCalls: 2 });
    expect(
      computeDeliveryReserve({
        ...defaultAgentSettings,
        maxToolOutputCharacters: 100_000,
        maxToolCalls: 15,
      }),
    ).toEqual({ outputCharacters: 18_000, toolCalls: 2 });
    expect(
      computeDeliveryReserve({
        ...defaultAgentSettings,
        maxToolOutputCharacters: 20_000,
        maxToolCalls: 4,
      }),
    ).toEqual({ outputCharacters: 8_000, toolCalls: 2 });
    expect(
      computeDeliveryReserve({
        ...defaultAgentSettings,
        maxToolOutputCharacters: 4_000,
        maxToolCalls: 2,
      }),
    ).toEqual({ outputCharacters: 2_000, toolCalls: 1 });
    expect(
      computeDeliveryReserve({
        ...defaultAgentSettings,
        maxToolOutputCharacters: 4_000,
        maxToolCalls: 1,
      }),
    ).toEqual({ outputCharacters: 2_000, toolCalls: 0 });
  });
  it("stops read-only retrieval at its sub-budget without exhausting the run for delivery tools", async () => {
    const budget = new AgentBudget(
      { ...settings, maxToolOutputCharacters: 90_000, maxToolCalls: 10 },
      { reserveForDelivery: true },
    );
    expect(budget.readOnlyOutputLimit).toBe(72_000);
    expect(budget.readOnlyCallLimit).toBe(8);
    // 4 read-only calls consume 60,000 chars.
    const page = JSON.stringify({
      status: "succeeded",
      evidence: [{ ref: "M1", text: "a".repeat(14_950) }],
    });
    for (let i = 0; i < 4; i++) {
      const out = await budget.execute(() => Promise.resolve(page), {
        readOnly: true,
      });
      budget.append(out, { readOnly: true });
    }
    expect(budget.readOnlyExhausted).toBe(false);
    expect(budget.exhausted).toBe(false);
    // 5th read-only call hits the 72,000 sub-budget with a truncated partial page.
    let observedMax = 0;
    const partial = await budget.execute(
      (ctx) => {
        observedMax = ctx.maxOutputCharacters;
        return Promise.resolve(
          JSON.stringify({
            status: "succeeded",
            evidence: [{ ref: "M5", text: "b".repeat(10_000) }],
            truncated: true,
            reason: "tool-output",
          }),
        );
      },
      { readOnly: true },
    );
    expect(observedMax).toBeLessThanOrEqual(12_200);
    const appended = budget.append(partial, { readOnly: true });
    expect(appended).toBe(partial);
    expect(budget.readOnlyExhausted).toBe(true);
    expect(budget.exhausted).toBe(false);
    expect(budget.remainingCharacters).toBeGreaterThanOrEqual(18_000);
    // Delivery tool still executes cleanly with full remaining reserve.
    const deliveryOut = await budget.execute(
      (ctx) => {
        expect(ctx.maxOutputCharacters).toBeGreaterThanOrEqual(18_000);
        return Promise.resolve(
          JSON.stringify({
            status: "succeeded",
            url: "https://example.test/r",
          }),
        );
      },
      { readOnly: false },
    );
    expect(JSON.parse(budget.append(deliveryOut, { readOnly: false }))).toEqual(
      { status: "succeeded", url: "https://example.test/r" },
    );
    expect(budget.exhausted).toBe(false);
  });
});
