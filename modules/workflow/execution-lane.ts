import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Position of a running execution in its chat lane
 * (`workflow + provider + chat`). Requests are numbered in arrival order;
 * later requests can wait for every earlier one to finish before sending a
 * reply or calling an ordered tool (doc/迭代需求-聊天并行编排.md).
 */
export interface ExecutionLane {
  readonly key: string;
  readonly sequence: number;
  /**
   * Resolves once every earlier request in the lane has finished, or after
   * `maxMs` (no limit when omitted). Never waits for later requests, so
   * waits cannot form a cycle.
   */
  waitForEarlier(maxMs?: number): Promise<LaneWait>;
  /**
   * Earlier requests of the lane that had not finished when this one
   * started: their replies are not in this request's frozen context.
   */
  concurrentEarlier(): ConcurrentRequest[];
}

export interface ConcurrentRequest {
  /** Gateway id of the earlier request's trigger message. */
  messageId: string;
  /** "in-progress" while it runs, "answered" once it has finished. */
  status: "in-progress" | "answered";
}

export interface LaneWait {
  waitedMs: number;
  timedOut: boolean;
}

/** Accumulated waiting of one execution, for execution details. */
export interface LaneWaitTotals {
  replyOrderMs: number;
  toolOrderMs: number;
}

const storage = new AsyncLocalStorage<{
  lane: ExecutionLane;
  totals: LaneWaitTotals;
  replyWaited: boolean;
}>();

export function runInLane<T>(lane: ExecutionLane, task: () => Promise<T>) {
  return storage.run(
    { lane, totals: { replyOrderMs: 0, toolOrderMs: 0 }, replyWaited: false },
    task,
  );
}

export function currentLane(): ExecutionLane | undefined {
  return storage.getStore()?.lane;
}

export function laneWaitTotals(): LaneWaitTotals | undefined {
  const store = storage.getStore();
  return store ? { ...store.totals } : undefined;
}

/** Earlier requests of the current lane, for the model's runtime status. */
export function concurrentRequests(): ConcurrentRequest[] {
  return storage.getStore()?.lane.concurrentEarlier() ?? [];
}

/** Maximum time a reply waits for earlier requests in its lane to finish. */
export const replyOrderWaitMs = 30_000;

/**
 * Called by reply nodes before sending. Waits at most once per execution
 * (node retries do not wait again) and records the time spent.
 */
export async function waitForReplyOrder(
  maxMs = replyOrderWaitMs,
): Promise<number> {
  const store = storage.getStore();
  if (!store || store.replyWaited) return 0;
  store.replyWaited = true;
  const { waitedMs } = await store.lane.waitForEarlier(maxMs);
  store.totals.replyOrderMs += waitedMs;
  return waitedMs;
}

/** Called before an ordered tool runs: waits for earlier requests, no limit. */
export async function waitForToolOrder(): Promise<number> {
  const store = storage.getStore();
  if (!store) return 0;
  const { waitedMs } = await store.lane.waitForEarlier();
  store.totals.toolOrderMs += waitedMs;
  return waitedMs;
}
