import { randomUUID } from "node:crypto";
import { isMpAdapterError } from "./errors.js";

export type CleanupJobStatus =
  "queued" | "running" | "completed" | "completed_with_errors";

export type CleanupItemOutcome =
  { status: "deleted" } | { status: "already_missing" };

export interface CleanupJobFailure {
  historyId: number;
  error: string;
  reason?: "timeout" | "error";
  attempts?: number;
}

export interface CleanupJobSnapshot {
  jobId: string;
  label?: string;
  status: CleanupJobStatus;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  verifiedAfterTimeout: number;
  retriedSucceeded: number;
  alreadyMissing: number;
  deleteSource: boolean;
  deleteDestination: boolean;
  concurrency: number;
  globalConcurrency: number;
  queuePosition: number;
  startedAt: string;
  runningStartedAt: string | null;
  finishedAt: string | null;
  failedItems: CleanupJobFailure[];
}

interface StoredCleanupJob extends CleanupJobSnapshot {
  expiresAt: number;
  historyIds: number[];
  executor: CleanupDeleteExecutor;
}

export type CleanupDeleteExecutor = (
  historyId: number,
  options: { deleteSource: boolean; deleteDestination: boolean },
) => Promise<CleanupItemOutcome | void>;

export interface StartCleanupJobInput {
  historyIds: number[];
  deleteSource: boolean;
  deleteDestination: boolean;
  concurrency: number;
  label?: string;
}

export interface CleanupJobManagerOptions {
  maxJobs?: number;
  ttlMs?: number;
  /** Global ceiling across all concurrently running cleanup jobs (default 1 = serial). */
  maxConcurrency?: number;
  /** Max idempotent retries per historyId after a timeout or transient error (default 1). */
  maxRetries?: number;
  /** Backoff before reconciling/retrying after a client timeout (default 4000ms). */
  timeoutRetryDelayMs?: number;
  /** Backoff before retrying after a non-timeout transient error (default 1500ms). */
  retryDelayMs?: number;
  /** Small pause between consecutive deletes to avoid hammering NAS disk/SQLite (default 0ms). */
  interItemDelayMs?: number;
  /** Optional callback invoked when any job reaches a terminal state. */
  onJobFinished?: (snapshot: CleanupJobSnapshot) => void;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function isTimeoutError(cause: unknown): boolean {
  if (isMpAdapterError(cause)) return cause.code === "MP_TIMEOUT";
  if (cause instanceof Error) {
    return (
      cause.name === "TimeoutError" || /timed out|timeout/iu.test(cause.message)
    );
  }
  return false;
}

function isNonRetryableError(cause: unknown): boolean {
  if (isMpAdapterError(cause)) {
    return cause.code === "MP_AUTH_FAILED" || cause.code === "MP_INVALID_INPUT";
  }
  return false;
}

function normalizeOutcome(
  result: CleanupItemOutcome | void,
): CleanupItemOutcome {
  if (result && typeof result === "object" && "status" in result) {
    return result;
  }
  return { status: "deleted" };
}

export class CleanupJobManager {
  private readonly jobs = new Map<string, StoredCleanupJob>();
  private readonly pendingQueue: string[] = [];
  private activeWorkers = 0;
  private readonly maxJobs: number;
  private readonly ttlMs: number;
  private readonly maxConcurrency: number;
  private readonly maxRetries: number;
  private readonly timeoutRetryDelayMs: number;
  private readonly retryDelayMs: number;
  private readonly interItemDelayMs: number;
  private readonly onJobFinished?: (snapshot: CleanupJobSnapshot) => void;

  constructor(options?: CleanupJobManagerOptions) {
    this.maxJobs = options?.maxJobs ?? 50;
    this.ttlMs = options?.ttlMs ?? 6 * 3600 * 1000;
    this.maxConcurrency = Math.max(1, options?.maxConcurrency ?? 1);
    this.maxRetries = Math.max(0, options?.maxRetries ?? 1);
    this.timeoutRetryDelayMs = Math.max(
      0,
      options?.timeoutRetryDelayMs ?? 4000,
    );
    this.retryDelayMs = Math.max(0, options?.retryDelayMs ?? 1500);
    this.interItemDelayMs = Math.max(0, options?.interItemDelayMs ?? 0);
    if (options?.onJobFinished) {
      this.onJobFinished = options.onJobFinished;
    }
  }

  private prune(now = Date.now()): void {
    for (const [id, job] of this.jobs) {
      if (
        job.status !== "running" &&
        job.status !== "queued" &&
        job.expiresAt <= now
      ) {
        this.jobs.delete(id);
      }
    }
    while (this.jobs.size >= this.maxJobs) {
      let oldestId: string | null = null;
      for (const [id, job] of this.jobs) {
        if (job.status !== "running" && job.status !== "queued") {
          oldestId = id;
          break;
        }
      }
      if (!oldestId) break;
      this.jobs.delete(oldestId);
    }
  }

  private queuePositionOf(jobId: string): number {
    const idx = this.pendingQueue.indexOf(jobId);
    return idx >= 0 ? idx + 1 : 0;
  }

  private toSnapshot(job: StoredCleanupJob): CleanupJobSnapshot {
    return {
      jobId: job.jobId,
      ...(job.label ? { label: job.label } : {}),
      status: job.status,
      total: job.total,
      processed: job.processed,
      succeeded: job.succeeded,
      failed: job.failed,
      verifiedAfterTimeout: job.verifiedAfterTimeout,
      retriedSucceeded: job.retriedSucceeded,
      alreadyMissing: job.alreadyMissing,
      deleteSource: job.deleteSource,
      deleteDestination: job.deleteDestination,
      concurrency: job.concurrency,
      globalConcurrency: this.maxConcurrency,
      queuePosition: this.queuePositionOf(job.jobId),
      startedAt: job.startedAt,
      runningStartedAt: job.runningStartedAt,
      finishedAt: job.finishedAt,
      failedItems: job.failedItems.map((item) => ({ ...item })),
    };
  }

  start(
    input: StartCleanupJobInput,
    executor: CleanupDeleteExecutor,
  ): CleanupJobSnapshot {
    this.prune();
    const uniqueIds = [...new Set(input.historyIds)];
    const concurrency = Math.max(
      1,
      Math.min(this.maxConcurrency, input.concurrency, uniqueIds.length),
    );
    const jobId = `cleanup_${randomUUID().replace(/-/gu, "").slice(0, 12)}`;
    const now = Date.now();
    const job: StoredCleanupJob = {
      jobId,
      ...(input.label ? { label: input.label } : {}),
      status: "queued",
      total: uniqueIds.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      verifiedAfterTimeout: 0,
      retriedSucceeded: 0,
      alreadyMissing: 0,
      deleteSource: input.deleteSource,
      deleteDestination: input.deleteDestination,
      concurrency,
      globalConcurrency: this.maxConcurrency,
      queuePosition: 0,
      startedAt: new Date(now).toISOString(),
      runningStartedAt: null,
      finishedAt: null,
      failedItems: [],
      expiresAt: now + this.ttlMs,
      historyIds: uniqueIds,
      executor,
    };
    this.jobs.set(jobId, job);
    this.pendingQueue.push(jobId);

    // Kick the global scheduler so at most `this.maxConcurrency` delete requests
    // ever run concurrently across all jobs (default 1 = strict serial FIFO).
    this.pumpQueue();
    return this.toSnapshot(job);
  }

  private pumpQueue(): void {
    while (
      this.activeWorkers < this.maxConcurrency &&
      this.pendingQueue.length > 0
    ) {
      const nextJobId = this.pendingQueue.shift();
      if (!nextJobId) break;
      const job = this.jobs.get(nextJobId);
      if (!job) continue;

      const availableSlots = this.maxConcurrency - this.activeWorkers;
      const workersToSpawn = Math.max(
        1,
        Math.min(job.concurrency, availableSlots, job.historyIds.length),
      );
      this.activeWorkers += workersToSpawn;
      job.status = "running";
      job.runningStartedAt = new Date().toISOString();

      void this.runJob(job, workersToSpawn).finally(() => {
        this.activeWorkers = Math.max(0, this.activeWorkers - workersToSpawn);
        this.pumpQueue();
      });
    }
  }

  private async executeWithReconcile(
    job: StoredCleanupJob,
    historyId: number,
  ): Promise<void> {
    const opts = {
      deleteSource: job.deleteSource,
      deleteDestination: job.deleteDestination,
    };

    let attempt = 0;
    let sawTimeout = false;

    while (true) {
      attempt += 1;
      try {
        const outcome = normalizeOutcome(await job.executor(historyId, opts));
        job.succeeded += 1;
        if (outcome.status === "already_missing") {
          if (sawTimeout) {
            job.verifiedAfterTimeout += 1;
          } else {
            job.alreadyMissing += 1;
          }
        } else if (attempt > 1) {
          job.retriedSucceeded += 1;
        }
        return;
      } catch (cause) {
        const timedOut = isTimeoutError(cause);
        if (timedOut) sawTimeout = true;

        const canRetry =
          attempt <= this.maxRetries && !isNonRetryableError(cause);
        if (canRetry) {
          await sleep(timedOut ? this.timeoutRetryDelayMs : this.retryDelayMs);
          continue;
        }

        job.failed += 1;
        job.failedItems.push({
          historyId,
          error:
            cause instanceof Error
              ? cause.message.slice(0, 240)
              : "unknown error",
          reason: sawTimeout ? "timeout" : "error",
          attempts: attempt,
        });
        return;
      }
    }
  }

  private async runJob(
    job: StoredCleanupJob,
    workerCount: number,
  ): Promise<void> {
    let cursor = 0;
    const worker = async () => {
      while (cursor < job.historyIds.length) {
        const index = cursor;
        cursor += 1;
        const historyId = job.historyIds[index];
        if (historyId === undefined) break;

        try {
          await this.executeWithReconcile(job, historyId);
        } finally {
          job.processed += 1;
        }

        if (cursor < job.historyIds.length && this.interItemDelayMs > 0) {
          await sleep(this.interItemDelayMs);
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
      job.status = job.failed > 0 ? "completed_with_errors" : "completed";
      job.finishedAt = new Date().toISOString();
      job.expiresAt = Date.now() + this.ttlMs;
      if (this.onJobFinished) {
        try {
          this.onJobFinished(this.toSnapshot(job));
        } catch {
          // Never fail job completion because of a cache invalidation hook.
        }
      }
    }
  }

  get(jobId: string): CleanupJobSnapshot | null {
    this.prune();
    const job = this.jobs.get(jobId);
    return job ? this.toSnapshot(job) : null;
  }

  list(limit = 10): CleanupJobSnapshot[] {
    this.prune();
    return [...this.jobs.values()]
      .reverse()
      .slice(0, Math.max(1, Math.min(50, limit)))
      .map((job) => this.toSnapshot(job));
  }
}
