import type { Pool } from "pg";
import type {
  AutomationOutcome,
  ArchiveRepository,
} from "../archive/archive-repository.js";
import type { MessageEnvelope } from "../ingestion/message-envelope.js";
import type { ConversationContextTrigger } from "./conversation-context-service.js";
import type { AutomationOptions, AutomationResult } from "./workflow-engine.js";

/**
 * Background message automation (doc/迭代需求-聊天并行编排.md §2.1).
 *
 * The webhook answers once the message is archived. The event stays
 * `evaluation-pending` with the envelope it needs until every matched
 * workflow has its execution; a sweeper re-dispatches pending events that
 * this process is not handling (restart, queue timeout, queue full) and
 * expires those older than the window so stale messages are never answered.
 */
export interface PendingAutomation {
  provider: string;
  eventId: string;
  messageId: string | null;
  envelope: MessageEnvelope;
  contextTrigger?: ConversationContextTrigger;
  retryPending: boolean;
}

export const redispatchWindowMs = 5 * 60_000;
export const sweepIntervalMs = 30_000;

export class PendingAutomationStore {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  /** Keeps the payload only while the event is still awaiting evaluation. */
  async save(pending: PendingAutomation): Promise<void> {
    await this.pool.query(
      `UPDATE inbound_events SET automation_payload = $3::jsonb
       WHERE provider = $1 AND external_event_id = $2
         AND automation_outcome = 'evaluation-pending'`,
      [pending.provider, pending.eventId, JSON.stringify(pending)],
    );
  }

  async due(windowMs: number, limit = 50): Promise<PendingAutomation[]> {
    const rows = await this.pool.query<{ payload: PendingAutomation }>(
      `SELECT automation_payload AS payload FROM inbound_events
       WHERE automation_outcome = 'evaluation-pending'
         AND automation_payload IS NOT NULL
         AND received_at >= now() - make_interval(secs => $1::float8 / 1000)
       ORDER BY received_at LIMIT $2`,
      [windowMs, limit],
    );
    return rows.rows.map((row) => row.payload);
  }

  async expire(windowMs: number): Promise<number> {
    const result = await this.pool.query(
      `UPDATE inbound_events
       SET automation_outcome = 'evaluation-expired', automation_payload = NULL
       WHERE automation_outcome = 'evaluation-pending'
         AND received_at < now() - make_interval(secs => $1::float8 / 1000)`,
      [windowMs],
    );
    return result.rowCount ?? 0;
  }
}

export function automationDecision(
  result: AutomationResult,
): AutomationOutcome {
  return result.activeTriggerCount === 0
    ? "no-active-triggers"
    : result.matchedTriggerIds.length === 0
      ? "no-trigger-match"
      : "matched";
}

export interface InboundAutomationDependencies {
  store: Pick<PendingAutomationStore, "save" | "due" | "expire">;
  prepare(
    envelope: MessageEnvelope,
    messageId: string | null,
  ): Promise<MessageEnvelope>;
  dispatch(
    envelope: MessageEnvelope,
    options: AutomationOptions,
  ): Promise<AutomationResult>;
  record: ArchiveRepository["recordAutomationOutcome"];
  log?: (
    level: "info" | "warn",
    details: Record<string, unknown>,
    message: string,
  ) => void;
  windowMs?: number;
  intervalMs?: number;
}

export class InboundAutomation {
  private readonly inFlight = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: InboundAutomationDependencies) {}

  /** Persists what re-dispatch needs, then starts processing (not awaited). */
  async accept(pending: PendingAutomation): Promise<void> {
    await this.deps.store.save(pending);
    this.launch(pending);
  }

  /** Resolves once every event handled by this process has settled. */
  async idle(): Promise<void> {
    while (this.inFlight.size)
      await Promise.allSettled([...this.inFlight.values()]);
  }

  start(): void {
    if (this.timer) return;
    // Pick up events left pending by the previous process right away.
    void this.sweep();
    this.timer = setInterval(
      () => void this.sweep(),
      this.deps.intervalMs ?? sweepIntervalMs,
    );
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.sweeping;
  }

  async sweep(): Promise<void> {
    if (this.stopped || this.sweeping) return this.sweeping ?? undefined;
    this.sweeping = (async () => {
      const windowMs = this.deps.windowMs ?? redispatchWindowMs;
      try {
        const expired = await this.deps.store.expire(windowMs);
        if (expired)
          this.deps.log?.(
            "warn",
            { expired },
            "Inbound automation expired unanswered events",
          );
        for (const pending of await this.deps.store.due(windowMs))
          if (!this.inFlight.has(key(pending)))
            this.launch({ ...pending, retryPending: true });
      } catch (error) {
        this.deps.log?.(
          "warn",
          { error: errorCode(error) },
          "Inbound automation sweep failed",
        );
      }
    })().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  private launch(pending: PendingAutomation): void {
    const id = key(pending);
    if (this.inFlight.has(id) || this.stopped) return;
    const run = this.process(pending).finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, run);
  }

  private async process(pending: PendingAutomation): Promise<void> {
    try {
      const envelope = await this.deps.prepare(
        pending.envelope,
        pending.messageId,
      );
      await this.deps.dispatch(envelope, {
        ...(pending.contextTrigger
          ? { contextTrigger: pending.contextTrigger }
          : {}),
        ...(pending.retryPending ? { retryPending: true } : {}),
        onEvaluated: async (result) => {
          await this.deps.record(
            pending.provider,
            pending.eventId,
            automationDecision(result),
            result.replyWake,
          );
        },
      });
    } catch (error) {
      // The event stays pending; the sweeper retries it within the window.
      this.deps.log?.(
        "warn",
        { eventId: pending.eventId, error: errorCode(error) },
        "Inbound automation deferred",
      );
    }
  }
}

function key(pending: Pick<PendingAutomation, "provider" | "eventId">) {
  return `${pending.provider}\u0000${pending.eventId}`;
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error)
    return String(error.code);
  return error instanceof Error ? error.name : "unknown";
}
