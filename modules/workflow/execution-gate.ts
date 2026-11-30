import { runInLane, type ExecutionLane } from "./execution-lane.js";

export type WorkflowCapacityErrorCode =
  | "WORKFLOW_QUEUE_FULL"
  | "WORKFLOW_QUEUE_WAIT_TIMEOUT"
  | "WORKFLOW_SHUTTING_DOWN";

export class WorkflowCapacityError extends Error {
  constructor(readonly code: WorkflowCapacityErrorCode) {
    super(
      code === "WORKFLOW_QUEUE_FULL"
        ? "The workflow execution queue is full."
        : code === "WORKFLOW_SHUTTING_DOWN"
          ? "The workflow runtime is shutting down."
          : "The workflow execution waited too long for capacity.",
    );
    this.name = "WorkflowCapacityError";
  }
}

export interface WorkflowGateStatus {
  active: number;
  queued: number;
  maxConcurrency: number;
  queueCapacity: number;
}

interface WaitingTask {
  key: string | null;
  start: () => void;
  reject: (error: WorkflowCapacityError) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Per-lane parallelism: see doc/迭代需求-聊天并行编排.md §2.2. */
export interface LanePolicy {
  /** A lane's next request starts once the newest running one is this old. */
  releaseMs: number;
  /** Requests of one lane computing at the same time. */
  maxPerLane: number;
}

export const defaultLanePolicy: LanePolicy = {
  releaseMs: 10_000,
  maxPerLane: 2,
};

interface LaneState {
  nextSequence: number;
  /** Start times of running requests, oldest first. */
  running: { sequence: number; startedAt: number }[];
  /** Requests not yet finished (waiting or running), by sequence. */
  unfinished: Map<
    number,
    { done: Promise<void>; finish: () => void; messageId: string | null }
  >;
}

export class BoundedExecutionGate {
  private active = 0;
  private closing = false;
  private readonly closedWaiters: Array<() => void> = [];
  private readonly lanes = new Map<string, LaneState>();
  private readonly waiting: WaitingTask[] = [];

  constructor(
    private readonly maxConcurrency: number,
    private readonly queueCapacity: number,
    private readonly queueWaitMs: number,
    private readonly lanePolicy: LanePolicy = defaultLanePolicy,
    private readonly now: () => number = Date.now,
  ) {
    if (
      maxConcurrency < 1 ||
      queueCapacity < 0 ||
      queueWaitMs < 1 ||
      lanePolicy.maxPerLane < 1 ||
      lanePolicy.releaseMs < 0
    ) {
      throw new Error("Workflow execution gate limits are invalid.");
    }
  }

  run<T>(
    task: () => Promise<T>,
    key: string | null = null,
    /** Trigger message of this request, shown to later concurrent requests. */
    messageId: string | null = null,
  ): Promise<T> {
    if (this.closing)
      return Promise.reject(
        new WorkflowCapacityError("WORKFLOW_SHUTTING_DOWN"),
      );
    const lane = key === null ? null : this.enterLane(key, messageId);
    const settle = <R>(promise: Promise<R>): Promise<R> =>
      lane === null
        ? promise
        : promise.finally(() => this.leaveLane(key!, lane.sequence));
    // Requests of one lane start in arrival order.
    const queuedAhead =
      key !== null && this.waiting.some((waiting) => waiting.key === key);
    if (!queuedAhead && this.canStart(key)) {
      return settle(this.start(task, key, lane));
    }
    if (this.waiting.length >= this.queueCapacity) {
      return settle(
        Promise.reject(new WorkflowCapacityError("WORKFLOW_QUEUE_FULL")),
      );
    }
    return settle(
      new Promise<T>((resolve, reject) => {
        const waiting: WaitingTask = {
          key,
          start: () => {
            if (waiting.timer !== null) clearTimeout(waiting.timer);
            void this.start(task, key, lane).then(resolve, reject);
          },
          reject,
          // Waiting behind the same lane is ordered work, not a capacity
          // wait. Expiring it would drop a valid chat event merely because
          // the preceding execution was slow.
          timer:
            key !== null && this.laneBusy(key)
              ? null
              : setTimeout(() => {
                  const index = this.waiting.indexOf(waiting);
                  if (index >= 0) this.waiting.splice(index, 1);
                  reject(
                    new WorkflowCapacityError("WORKFLOW_QUEUE_WAIT_TIMEOUT"),
                  );
                }, this.queueWaitMs),
        };
        this.waiting.push(waiting);
      }),
    );
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const waiting of this.waiting.splice(0)) {
      if (waiting.timer !== null) clearTimeout(waiting.timer);
      waiting.reject(new WorkflowCapacityError("WORKFLOW_SHUTTING_DOWN"));
    }
    if (this.active)
      await new Promise<void>((resolve) => this.closedWaiters.push(resolve));
  }

  status(): WorkflowGateStatus {
    return {
      active: this.active,
      queued: this.waiting.length,
      maxConcurrency: this.maxConcurrency,
      queueCapacity: this.queueCapacity,
    };
  }

  private enterLane(
    key: string,
    messageId: string | null,
  ): { sequence: number } {
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { nextSequence: 0, running: [], unfinished: new Map() };
      this.lanes.set(key, lane);
    }
    const sequence = lane.nextSequence++;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    lane.unfinished.set(sequence, { done, finish, messageId });
    return { sequence };
  }

  private leaveLane(key: string, sequence: number) {
    const lane = this.lanes.get(key);
    if (!lane) return;
    lane.unfinished.get(sequence)?.finish();
    lane.unfinished.delete(sequence);
    if (!lane.unfinished.size) this.lanes.delete(key);
  }

  private laneBusy(key: string): boolean {
    return (this.lanes.get(key)?.running.length ?? 0) > 0;
  }

  private laneHandle(key: string, sequence: number): ExecutionLane {
    // Earlier requests still unfinished when this one starts.
    const earlierAtStart = [...(this.lanes.get(key)?.unfinished ?? [])]
      .filter(([other, entry]) => other < sequence && entry.messageId)
      .map(([other, entry]) => ({
        sequence: other,
        messageId: entry.messageId!,
      }));
    return {
      key,
      sequence,
      concurrentEarlier: () => {
        const unfinished = this.lanes.get(key)?.unfinished;
        return earlierAtStart.map((entry) => ({
          messageId: entry.messageId,
          status: unfinished?.has(entry.sequence)
            ? ("in-progress" as const)
            : ("answered" as const),
        }));
      },
      waitForEarlier: async (maxMs) => {
        const started = this.now();
        const earlier = [...(this.lanes.get(key)?.unfinished ?? [])]
          .filter(([other]) => other < sequence)
          .map(([, entry]) => entry.done);
        if (!earlier.length) return { waitedMs: 0, timedOut: false };
        const all = Promise.all(earlier).then(() => false);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut =
          maxMs === undefined
            ? await all
            : await Promise.race([
                all,
                new Promise<boolean>((resolve) => {
                  timer = setTimeout(() => resolve(true), Math.max(0, maxMs));
                }),
              ]);
        if (timer !== undefined) clearTimeout(timer);
        return { waitedMs: Math.max(0, this.now() - started), timedOut };
      },
    };
  }

  private canStart(key: string | null): boolean {
    if (this.active >= this.maxConcurrency) return false;
    if (key === null) return true;
    const running = this.lanes.get(key)?.running ?? [];
    if (!running.length) return true;
    if (running.length >= this.lanePolicy.maxPerLane) return false;
    const newest = running[running.length - 1]!.startedAt;
    return this.now() - newest >= this.lanePolicy.releaseMs;
  }

  private async start<T>(
    task: () => Promise<T>,
    key: string | null,
    lane: { sequence: number } | null,
  ): Promise<T> {
    this.active += 1;
    const state = key === null ? undefined : this.lanes.get(key);
    const entry =
      lane === null ? null : { sequence: lane.sequence, startedAt: this.now() };
    if (state && entry) state.running.push(entry);
    // Re-check the queue when this request becomes old enough to release
    // the next one of its lane.
    const release =
      entry && this.lanePolicy.maxPerLane > 1
        ? setTimeout(() => {
            if (!this.closing) this.drain();
          }, this.lanePolicy.releaseMs)
        : undefined;
    release?.unref?.();
    try {
      return key !== null && lane !== null
        ? await runInLane(this.laneHandle(key, lane.sequence), task)
        : await task();
    } finally {
      if (release !== undefined) clearTimeout(release);
      this.active -= 1;
      if (state && entry) {
        const index = state.running.indexOf(entry);
        if (index >= 0) state.running.splice(index, 1);
      }
      if (!this.closing) this.drain();
      if (!this.active)
        for (const resolve of this.closedWaiters.splice(0)) resolve();
    }
  }

  private drain(): void {
    while (this.active < this.maxConcurrency) {
      // The first waiting request of each lane is the only one eligible.
      const seen = new Set<string>();
      const index = this.waiting.findIndex((waiting) => {
        if (waiting.key !== null) {
          if (seen.has(waiting.key)) return false;
          seen.add(waiting.key);
        }
        return this.canStart(waiting.key);
      });
      if (index < 0) return;
      this.waiting.splice(index, 1)[0]?.start();
    }
  }
}
