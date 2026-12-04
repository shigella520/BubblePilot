import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { AutomationOutcome } from "../../archive/archive-repository.js";
import type { IngestionOutcome } from "../../ingestion/ingestion-service.js";
import type { PendingAutomation } from "../../workflow/inbound-automation.js";
import type { MessageEnvelope } from "../../ingestion/message-envelope.js";

/**
 * Message reconciliation with BlueBubbles (doc/迭代需求-消息补录对账.md).
 *
 * BlueBubbles finds new messages by send time and can skip one that reaches
 * the Mac's database late. The reconciler pages the BlueBubbles database by
 * ROWID, which only grows in insertion order, and hands every message to the
 * webhook ingestion path: the message GUID decides whether BubblePilot
 * already has it. Messages sent within the trigger window run automation
 * like a webhook; older ones are archived only.
 *
 * Pages are ROWID ranges no wider than the page size and never past the
 * current maximum, so the result does not depend on how BlueBubbles sorts
 * (it sorts by send time) and rows inserted later always have a higher ROWID.
 */
export type ReconcileMode = "off" | "observe" | "ingest";

export interface RemoteMessage {
  rowid: number;
  guid: string;
  dateCreated: number;
  /** The message as BlueBubbles serializes it, same shape as the webhook. */
  data: unknown;
}

export interface BlueBubblesMessageSource {
  /** Highest message ROWID in the BlueBubbles database, null when empty. */
  maxRowid(): Promise<number | null>;
  /** Every message with `after` < ROWID <= `upTo`, in any order. */
  range(after: number, upTo: number): Promise<RemoteMessage[]>;
}

export interface ReconcileStore {
  cursor(provider: string): Promise<number | null>;
  save(provider: string, rowid: number): Promise<void>;
  /** Event ids BubblePilot already received (observe mode). */
  known(eventIds: readonly string[]): Promise<Set<string>>;
  markReconciled(provider: string, eventId: string): Promise<void>;
}

export interface ReconcileStats {
  fetched: number;
  known: number;
  reconciled: number;
  late: number;
  skipped: number;
  failed: number;
  /** Observe mode: messages that would have been reconciled. */
  wouldReconcile: number;
}

/** What the dashboard shows; counts cover this process only. */
export interface ReconcileRuntimeStatus {
  mode: ReconcileMode;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  sinceStart: {
    reconciled: number;
    late: number;
    wouldReconcile: number;
    failed: number;
  };
}

export interface MessageReconcilerDependencies {
  mode: ReconcileMode;
  source: BlueBubblesMessageSource;
  store: ReconcileStore;
  ingest(payload: unknown, correlationId: string): Promise<IngestionOutcome>;
  automate(pending: PendingAutomation): Promise<void>;
  /** Completes link previews of archive-only messages (best effort). */
  prepare?(
    envelope: MessageEnvelope,
    messageId: string | null,
  ): Promise<unknown>;
  recordOutcome(
    provider: string,
    eventId: string,
    outcome: AutomationOutcome,
  ): Promise<unknown>;
  log?: (
    level: "info" | "warn" | "error",
    details: Record<string, unknown>,
    message: string,
  ) => void;
  now?: () => number;
  triggerWindowMs?: number;
  /** Messages younger than this are left to the webhook for now. */
  graceMs?: number;
  intervalMs?: number;
  pageSize?: number;
  perRun?: number;
  maxFailures?: number;
}

export const reconcileDefaults = {
  triggerWindowMs: 10 * 60_000,
  graceMs: 30_000,
  intervalMs: 60_000,
  pageSize: 100,
  perRun: 500,
  maxFailures: 5,
};

const provider = "bluebubbles";

export class MessageReconciler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<ReconcileStats> | null = null;
  private stopped = false;
  private readonly failures = new Map<string, number>();
  private readonly runtime: ReconcileRuntimeStatus;

  constructor(private readonly deps: MessageReconcilerDependencies) {
    this.runtime = {
      mode: deps.mode,
      lastRunAt: null,
      lastSuccessAt: null,
      lastErrorAt: null,
      sinceStart: { reconciled: 0, late: 0, wouldReconcile: 0, failed: 0 },
    };
  }

  status(): ReconcileRuntimeStatus {
    return { ...this.runtime, sinceStart: { ...this.runtime.sinceStart } };
  }

  start(): void {
    if (this.deps.mode === "off" || this.timer) return;
    this.timer = setInterval(
      () => void this.runOnce().catch(() => undefined),
      this.deps.intervalMs ?? reconcileDefaults.intervalMs,
    );
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  /** One reconciliation pass; overlapping calls share the running pass. */
  runOnce(): Promise<ReconcileStats> {
    if (this.running) return this.running;
    this.running = this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async pass(): Promise<ReconcileStats> {
    const stats: ReconcileStats = {
      fetched: 0,
      known: 0,
      reconciled: 0,
      late: 0,
      skipped: 0,
      failed: 0,
      wouldReconcile: 0,
    };
    if (this.deps.mode === "off" || this.stopped) return stats;
    const at = new Date(this.now()).toISOString();
    this.runtime.lastRunAt = at;
    let cursor: number;
    try {
      const start = await this.startingCursor();
      cursor = await this.reconcileFrom(start.cursor, start.max, stats);
      this.runtime.lastSuccessAt = at;
    } catch (error) {
      this.runtime.lastErrorAt = at;
      this.log(
        "warn",
        { error: errorName(error) },
        "Message reconcile unavailable",
      );
      return stats;
    } finally {
      const total = this.runtime.sinceStart;
      total.reconciled += stats.reconciled;
      total.late += stats.late;
      total.wouldReconcile += stats.wouldReconcile;
      total.failed += stats.failed;
    }
    if (stats.reconciled || stats.late || stats.wouldReconcile || stats.failed)
      this.log(
        stats.failed ? "warn" : "info",
        { mode: this.deps.mode, cursor, ...stats },
        "Message reconcile",
      );
    return stats;
  }

  /** Pages forward from `start` up to `max`; returns the saved cursor. */
  private async reconcileFrom(
    start: number,
    max: number,
    stats: ReconcileStats,
  ): Promise<number> {
    const pageSize = this.deps.pageSize ?? reconcileDefaults.pageSize;
    const perRun = this.deps.perRun ?? reconcileDefaults.perRun;
    let cursor = start;
    for (
      let pages = 0;
      !this.stopped && cursor < max && pages * pageSize < perRun;
      pages += 1
    ) {
      const upTo = Math.min(cursor + pageSize, max);
      const page = (await this.deps.source.range(cursor, upTo))
        .filter((m) => m.rowid > cursor && m.rowid <= upTo)
        .sort((a, b) => a.rowid - b.rowid);
      stats.fetched += page.length;
      const known =
        this.deps.mode === "observe"
          ? await this.deps.store.known(
              page.map((m) => `new-message:${m.guid}`),
            )
          : null;
      // The whole range is done unless a message stops it.
      let reached = upTo;
      for (const message of page) {
        // Leave the newest messages to the webhook; the next pass sees them.
        const ok =
          this.now() - message.dateCreated >= this.grace() &&
          (known
            ? this.observe(message, known, stats)
            : await this.ingest(message, stats));
        if (!ok) {
          reached = message.rowid - 1;
          break;
        }
      }
      if (reached > cursor) {
        cursor = reached;
        await this.deps.store.save(provider, cursor);
      }
      if (reached < upTo) break;
    }
    return cursor;
  }

  /** Saved cursor, or the current maximum on first run / after a reset. */
  private async startingCursor(): Promise<{ cursor: number; max: number }> {
    const saved = await this.deps.store.cursor(provider);
    const max = (await this.deps.source.maxRowid()) ?? 0;
    if (saved === null) {
      await this.deps.store.save(provider, max);
      this.log("info", { cursor: max }, "Message reconcile initialized");
      return { cursor: max, max };
    }
    if (max < saved) {
      // The BlueBubbles database was rebuilt or replaced: start over from now.
      await this.deps.store.save(provider, max);
      this.log(
        "warn",
        { previous: saved, cursor: max },
        "Message reconcile cursor reset",
      );
      return { cursor: max, max };
    }
    return { cursor: saved, max };
  }

  private observe(
    message: RemoteMessage,
    known: Set<string>,
    stats: ReconcileStats,
  ): boolean {
    const eventId = `new-message:${message.guid}`;
    if (known.has(eventId)) {
      stats.known += 1;
      return true;
    }
    stats.wouldReconcile += 1;
    const ageMs = this.now() - message.dateCreated;
    this.log(
      "info",
      {
        rowid: message.rowid,
        eventId,
        ageSeconds: Math.round(ageMs / 1000),
        wouldTrigger: ageMs <= this.window(),
      },
      "Message reconcile would ingest",
    );
    return true;
  }

  /** False when the message must be retried before the cursor moves on. */
  private async ingest(
    message: RemoteMessage,
    stats: ReconcileStats,
  ): Promise<boolean> {
    try {
      const outcome = await this.deps.ingest(
        { type: "new-message", data: message.data },
        randomUUID(),
      );
      this.failures.delete(message.guid);
      if (outcome.result.status === "duplicate") {
        stats.known += 1;
        return true;
      }
      if (outcome.result.status !== "archived") {
        stats.skipped += 1;
        return true;
      }
      await this.deps.store.markReconciled(provider, outcome.result.eventId);
      if (outcome.automationEnvelope === null) {
        stats.skipped += 1;
        return true;
      }
      const ageMs = this.now() - message.dateCreated;
      if (ageMs > this.window()) {
        await this.deps.recordOutcome(
          provider,
          outcome.result.eventId,
          "reconciled-late",
        );
        stats.late += 1;
        await this.deps
          .prepare?.(outcome.automationEnvelope, outcome.result.messageId)
          .catch(() => undefined);
        return true;
      }
      await this.deps.automate({
        provider,
        eventId: outcome.result.eventId,
        messageId: outcome.result.messageId,
        envelope: outcome.automationEnvelope,
        ...(outcome.contextTrigger === undefined
          ? {}
          : { contextTrigger: outcome.contextTrigger }),
        retryPending: false,
      });
      stats.reconciled += 1;
      return true;
    } catch (error) {
      const attempts = (this.failures.get(message.guid) ?? 0) + 1;
      this.failures.set(message.guid, attempts);
      stats.failed += 1;
      const maxFailures =
        this.deps.maxFailures ?? reconcileDefaults.maxFailures;
      if (attempts >= maxFailures) {
        this.failures.delete(message.guid);
        this.log(
          "error",
          { rowid: message.rowid, guid: message.guid, error: errorName(error) },
          "Message reconcile skipped a message after repeated failures",
        );
        return true;
      }
      return false;
    }
  }

  private now() {
    return (this.deps.now ?? Date.now)();
  }
  private grace() {
    return this.deps.graceMs ?? reconcileDefaults.graceMs;
  }
  private window() {
    return this.deps.triggerWindowMs ?? reconcileDefaults.triggerWindowMs;
  }
  private log(
    level: "info" | "warn" | "error",
    details: Record<string, unknown>,
    message: string,
  ) {
    try {
      this.deps.log?.(level, details, message);
    } catch {
      // Logging never changes reconciliation.
    }
  }
}

export class PostgresReconcileStore implements ReconcileStore {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async cursor(name: string): Promise<number | null> {
    const row = (
      await this.pool.query<{ last_rowid: string }>(
        "SELECT last_rowid FROM message_reconcile_cursors WHERE provider=$1",
        [name],
      )
    ).rows[0];
    return row ? Number(row.last_rowid) : null;
  }

  async save(name: string, rowid: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO message_reconcile_cursors(provider,last_rowid) VALUES($1,$2)
       ON CONFLICT(provider) DO UPDATE SET last_rowid=EXCLUDED.last_rowid,updated_at=now()`,
      [name, rowid],
    );
  }

  async known(eventIds: readonly string[]): Promise<Set<string>> {
    if (!eventIds.length) return new Set();
    const rows = await this.pool.query<{ external_event_id: string }>(
      "SELECT external_event_id FROM inbound_events WHERE provider='bluebubbles' AND external_event_id=ANY($1::text[])",
      [eventIds],
    );
    return new Set(rows.rows.map((r) => r.external_event_id));
  }

  async markReconciled(name: string, eventId: string): Promise<void> {
    await this.pool.query(
      "UPDATE inbound_events SET source='reconcile' WHERE provider=$1 AND external_event_id=$2",
      [name, eventId],
    );
  }
}

/** Reads the BlueBubbles message database through its REST API. */
export class BlueBubblesRestMessageSource implements BlueBubblesMessageSource {
  constructor(
    private readonly settings: () => Promise<{
      serverUrl: string;
      accessToken: string;
      requestTimeoutMs: number;
    }>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  /**
   * The query API sorts by send time, so the newest message is not always
   * the highest ROWID: rows above it were inserted late and are added.
   */
  async maxRowid(): Promise<number | null> {
    const newest = (await this.query({ limit: 1, sort: "DESC" }))[0]?.rowid;
    if (newest === undefined) return null;
    const late = await this.query({
      limit: 1_000,
      where: [{ statement: "message.ROWID > :rowid", args: { rowid: newest } }],
    });
    return Math.max(newest, ...late.map((m) => m.rowid));
  }

  range(after: number, upTo: number): Promise<RemoteMessage[]> {
    return this.query({
      limit: Math.max(1, upTo - after),
      sort: "ASC",
      with: ["chat", "handle", "attachment"],
      where: [
        {
          statement: "message.ROWID > :after AND message.ROWID <= :upTo",
          args: { after: Math.floor(after), upTo: Math.floor(upTo) },
        },
      ],
    });
  }

  private async query(body: Record<string, unknown>): Promise<RemoteMessage[]> {
    const s = await this.settings();
    const url = new URL(
      "/api/v1/message/query",
      `${s.serverUrl.replace(/\/+$/u, "")}/`,
    );
    url.searchParams.set("password", s.accessToken);
    const response = await this.fetcher(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(s.requestTimeoutMs),
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`BLUEBUBBLES_QUERY_HTTP_${response.status}`);
    const json = (await response.json()) as { data?: unknown };
    if (!Array.isArray(json.data)) throw new Error("BLUEBUBBLES_QUERY_INVALID");
    const items: unknown[] = json.data;
    return items.flatMap((item): RemoteMessage[] => {
      if (!item || typeof item !== "object") return [];
      const m = item as Record<string, unknown>;
      if (
        typeof m.originalROWID !== "number" ||
        typeof m.guid !== "string" ||
        typeof m.dateCreated !== "number"
      )
        return [];
      return [
        {
          rowid: m.originalROWID,
          guid: m.guid,
          dateCreated: m.dateCreated,
          data: item,
        },
      ];
    });
  }
}

function errorName(error: unknown): string {
  if (error && typeof error === "object" && "code" in error)
    return String(error.code);
  return error instanceof Error ? error.message.slice(0, 120) : "unknown";
}
