import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BoundedExecutionGate,
  WorkflowCapacityError,
} from "../modules/workflow/execution-gate.js";
import {
  concurrentRequests,
  currentLane,
  waitForReplyOrder,
  waitForToolOrder,
} from "../modules/workflow/execution-lane.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe("execution gate lanes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("releases the next request of a lane after 10 seconds, at most two at once, in arrival order", async () => {
    const gate = new BoundedExecutionGate(6, 64, 30_000);
    const started: string[] = [];
    const done = { a: deferred(), b: deferred(), c: deferred() };
    const task = (name: keyof typeof done) => () => {
      started.push(name);
      return done[name].promise;
    };
    const a = gate.run(task("a"), "lane");
    const b = gate.run(task("b"), "lane");
    const c = gate.run(task("c"), "lane");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(started).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(["a", "b"]);
    // Two running: the third waits even after b becomes old.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(started).toEqual(["a", "b"]);
    done.a.resolve();
    await a;
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["a", "b", "c"]);
    done.b.resolve();
    done.c.resolve();
    await Promise.all([b, c]);
  });

  it("runs different lanes in parallel within the global limit", async () => {
    const gate = new BoundedExecutionGate(2, 64, 30_000);
    const started: string[] = [];
    const hold = deferred();
    for (const lane of ["x", "y", "z"])
      void gate.run(() => {
        started.push(lane);
        return hold.promise;
      }, lane);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["x", "y"]);
    expect(gate.status()).toMatchObject({ active: 2, queued: 1 });
    hold.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["x", "y", "z"]);
  });

  it("does not expire requests waiting behind their own lane, but does expire capacity waits", async () => {
    const gate = new BoundedExecutionGate(1, 64, 30_000);
    const hold = deferred();
    void gate.run(() => hold.promise, "lane");
    const sameLane = gate.run(() => Promise.resolve("ok"), "lane");
    const otherLane = gate.run(() => Promise.resolve("other"), "other");
    const otherFailure = expect(otherLane).rejects.toMatchObject({
      code: "WORKFLOW_QUEUE_WAIT_TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await otherFailure;
    hold.resolve();
    await expect(sameLane).resolves.toBe("ok");
  });

  it("lets later requests wait for earlier ones, with and without a limit", async () => {
    const gate = new BoundedExecutionGate(6, 64, 30_000);
    const first = deferred();
    const order: string[] = [];
    void gate.run(async () => {
      await first.promise;
      order.push("first finished");
    }, "lane");
    await vi.advanceTimersByTimeAsync(10_000);
    const second = gate.run(async () => {
      expect(currentLane()?.sequence).toBe(1);
      const waited = await waitForReplyOrder(5_000);
      order.push(`reply after ${waited}`);
      // A retry of the reply node does not wait again.
      expect(await waitForReplyOrder(5_000)).toBe(0);
      await waitForToolOrder();
      order.push("tool");
    }, "lane");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(order).toEqual(["reply after 5000"]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(order).toEqual(["reply after 5000"]);
    first.resolve();
    await second;
    expect(order).toEqual(["reply after 5000", "first finished", "tool"]);
  });

  it("does not make earlier requests wait for later ones", async () => {
    const gate = new BoundedExecutionGate(6, 64, 30_000);
    const later = deferred();
    let firstWait = -1;
    const first = gate.run(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      firstWait = await waitForToolOrder();
    }, "lane");
    void gate.run(() => later.promise, "lane");
    await first;
    expect(firstWait).toBe(0);
    later.resolve();
  });

  it("tells a released request which earlier requests are still being handled", async () => {
    const gate = new BoundedExecutionGate(6, 64, 30_000);
    const first = deferred();
    const seen: unknown[] = [];
    let firstSaw: unknown;
    void gate.run(
      async () => {
        await first.promise;
        firstSaw = concurrentRequests();
      },
      "lane",
      "draw-message",
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const second = gate.run(
      async () => {
        seen.push(concurrentRequests());
        await waitForToolOrder();
        seen.push(concurrentRequests());
      },
      "lane",
      "hello-message",
    );
    await vi.advanceTimersByTimeAsync(0);
    first.resolve();
    await second;
    expect(seen).toEqual([
      [{ messageId: "draw-message", status: "in-progress" }],
      [{ messageId: "draw-message", status: "answered" }],
    ]);
    // Earlier requests never see later ones.
    expect(firstSaw).toEqual([]);
  });

  it("rejects new work while closing", async () => {
    const gate = new BoundedExecutionGate(1, 64, 30_000);
    await gate.close();
    const rejected = await gate
      .run(() => Promise.resolve(1), "lane")
      .catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(WorkflowCapacityError);
  });
});
