import { randomUUID } from "node:crypto";

export type CleanupJobStatus =
  "running" | "completed" | "completed_with_errors";

export interface CleanupJobFailure {
  historyId: number;
  error: string;
}

export interface CleanupJobSnapshot {
  jobId: string;
  label?: string;
  status: CleanupJobStatus;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  deleteSource: boolean;
  deleteDestination: boolean;
  concurrency: number;
  startedAt: string;
  finishedAt: string | null;
  failedItems: CleanupJobFailure[];
}

interface StoredCleanupJob extends CleanupJobSnapshot {
  expiresAt: number;
}

export type CleanupDeleteExecutor = (
  historyId: number,
  options: { deleteSource: boolean; deleteDestination: boolean },
) => Promise<void>;

export interface StartCleanupJobInput {
  historyIds: number[];
  deleteSource: boolean;
  deleteDestination: boolean;
  concurrency: number;
  label?: string;
}

export class CleanupJobManager {
  private readonly jobs = new Map<string, StoredCleanupJob>();
  private readonly maxJobs: number;
  private readonly ttlMs: number;
  private readonly maxConcurrency: number;

  constructor(options?: {
    maxJobs?: number;
    ttlMs?: number;
    maxConcurrency?: number;
  }) {
    this.maxJobs = options?.maxJobs ?? 50;
    this.ttlMs = options?.ttlMs ?? 6 * 3600 * 1000;
    this.maxConcurrency = options?.maxConcurrency ?? 2;
  }

  private prune(now = Date.now()): void {
    for (const [id, job] of this.jobs) {
      if (job.status !== "running" && job.expiresAt <= now) {
        this.jobs.delete(id);
      }
    }
    while (this.jobs.size >= this.maxJobs) {
      let oldestId: string | null = null;
      for (const [id, job] of this.jobs) {
        if (job.status !== "running") {
          oldestId = id;
          break;
        }
      }
      if (!oldestId) break;
      this.jobs.delete(oldestId);
    }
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
      deleteSource: job.deleteSource,
      deleteDestination: job.deleteDestination,
      concurrency: job.concurrency,
      startedAt: job.startedAt,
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
      status: "running",
      total: uniqueIds.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      deleteSource: input.deleteSource,
      deleteDestination: input.deleteDestination,
      concurrency,
      startedAt: new Date(now).toISOString(),
      finishedAt: null,
      failedItems: [],
      expiresAt: now + this.ttlMs,
    };
    this.jobs.set(jobId, job);

    // Fire-and-forget controlled-concurrency worker loop inside the thin adapter
    // so long multi-episode deletions never block the BubblePilot AI tool call budget.
    void this.runJob(job, uniqueIds, executor);
    return this.toSnapshot(job);
  }

  private async runJob(
    job: StoredCleanupJob,
    historyIds: number[],
    executor: CleanupDeleteExecutor,
  ): Promise<void> {
    let cursor = 0;
    const worker = async () => {
      while (cursor < historyIds.length) {
        const index = cursor;
        cursor += 1;
        const historyId = historyIds[index];
        if (historyId === undefined) break;
        try {
          await executor(historyId, {
            deleteSource: job.deleteSource,
            deleteDestination: job.deleteDestination,
          });
          job.succeeded += 1;
        } catch (cause) {
          job.failed += 1;
          job.failedItems.push({
            historyId,
            error:
              cause instanceof Error
                ? cause.message.slice(0, 240)
                : "unknown error",
          });
        } finally {
          job.processed += 1;
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: job.concurrency }, () => worker()),
      );
    } finally {
      job.status = job.failed > 0 ? "completed_with_errors" : "completed";
      job.finishedAt = new Date().toISOString();
      job.expiresAt = Date.now() + this.ttlMs;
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
