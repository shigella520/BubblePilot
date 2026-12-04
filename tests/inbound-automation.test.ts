import { describe, expect, it, vi } from "vitest";
import {
  InboundAutomation,
  type PendingAutomation,
} from "../modules/workflow/inbound-automation.js";
import type { MessageEnvelope } from "../modules/ingestion/message-envelope.js";
import type { AutomationResult } from "../modules/workflow/workflow-engine.js";
import { WorkflowCapacityError } from "../modules/workflow/execution-gate.js";

function pending(eventId: string): PendingAutomation {
  return {
    provider: "bluebubbles",
    eventId,
    messageId: `message-${eventId}`,
    envelope: { eventId } as unknown as MessageEnvelope,
    retryPending: false,
  };
}

const matched: AutomationResult = {
  executionIds: ["execution-1"],
  matchedTriggerIds: ["trigger-1"],
  activeTriggerCount: 1,
};

function setup(
  dispatch: (
    envelope: MessageEnvelope,
    options: { onEvaluated?: (r: AutomationResult) => Promise<void> },
  ) => Promise<AutomationResult>,
  due: PendingAutomation[] = [],
) {
  const store = {
    save: vi.fn(() => Promise.resolve()),
    due: vi.fn(() => Promise.resolve(due)),
    expire: vi.fn(() => Promise.resolve(0)),
  };
  const record = vi.fn(() => Promise.resolve("matched" as const));
  const automation = new InboundAutomation({
    store,
    prepare: (envelope) => Promise.resolve(envelope),
    dispatch: vi.fn(dispatch),
    record,
  });
  return { automation, store, record };
}

describe("background inbound automation", () => {
  it("saves the event, records the outcome once executions exist, before they finish", async () => {
    let finishRun!: () => void;
    const running = new Promise<void>((resolve) => (finishRun = resolve));
    const { automation, store, record } = setup(async (_e, options) => {
      await options.onEvaluated?.(matched);
      await running;
      return matched;
    });
    await automation.accept(pending("a"));
    expect(store.save).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(record).toHaveBeenCalledWith(
        "bluebubbles",
        "a",
        "matched",
        undefined,
      ),
    );
    finishRun();
    await automation.idle();
  });

  it("leaves a rejected event pending and re-dispatches it from the sweep", async () => {
    let attempts = 0;
    const event = pending("b");
    const { automation, record } = setup(
      async (_e, options) => {
        attempts += 1;
        if (attempts === 1)
          throw new WorkflowCapacityError("WORKFLOW_QUEUE_WAIT_TIMEOUT");
        await options.onEvaluated?.(matched);
        return matched;
      },
      [event],
    );
    await automation.accept(event);
    await automation.idle();
    expect(record).not.toHaveBeenCalled();
    await automation.sweep();
    await automation.idle();
    expect(attempts).toBe(2);
    expect(record).toHaveBeenCalledOnce();
  });

  it("does not re-dispatch events this process is still handling and expires old ones", async () => {
    let release!: () => void;
    const event = pending("c");
    const dispatch = vi.fn(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return matched;
    });
    const { automation, store } = setup(dispatch, [event]);
    await automation.accept(event);
    await automation.sweep();
    expect(store.expire).toHaveBeenCalledWith(5 * 60_000);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());
    release();
    await automation.idle();
  });

  it("marks re-dispatched events so frozen reply-wake choices are reused", async () => {
    const event = pending("d");
    const dispatch = vi.fn(() => Promise.resolve(matched));
    const { automation } = setup(dispatch, [event]);
    await automation.sweep();
    await automation.idle();
    expect(dispatch).toHaveBeenCalledWith(
      event.envelope,
      expect.objectContaining({ retryPending: true }),
    );
  });
});
