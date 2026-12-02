import { describe, expect, it } from "vitest";
import type { AutomationOutcome } from "../modules/archive/archive-repository.js";
import type { IngestionOutcome } from "../modules/ingestion/ingestion-service.js";
import {
  BlueBubblesRestMessageSource,
  MessageReconciler,
  type MessageReconcilerDependencies,
  type ReconcileStore,
  type RemoteMessage,
} from "../modules/integrations/bluebubbles/message-reconciler.js";
import type { PendingAutomation } from "../modules/workflow/inbound-automation.js";

const now = 1_800_000_000_000;
const minute = 60_000;

function message(rowid: number, ageMs = 2 * minute): RemoteMessage {
  const guid = `fictional-guid-${rowid}`;
  return {
    rowid,
    guid,
    dateCreated: now - ageMs,
    data: { guid, originalROWID: rowid },
  };
}

class FakeSource {
  messages: RemoteMessage[] = [];
  queries: number[] = [];
  unavailable = false;
  maxRowid() {
    if (this.unavailable) return Promise.reject(new Error("offline"));
    return Promise.resolve(
      this.messages.length
        ? Math.max(...this.messages.map((m) => m.rowid))
        : null,
    );
  }
  range(after: number, upTo: number) {
    this.queries.push(after);
    if (this.unavailable) return Promise.reject(new Error("offline"));
    // BlueBubbles sorts by send time, not ROWID.
    return Promise.resolve(
      this.messages
        .filter((m) => m.rowid > after && m.rowid <= upTo)
        .sort((a, b) => a.dateCreated - b.dateCreated),
    );
  }
}

class FakeStore implements ReconcileStore {
  saved: number | null = null;
  knownIds = new Set<string>();
  reconciled: string[] = [];
  cursor() {
    return Promise.resolve(this.saved);
  }
  save(_provider: string, rowid: number) {
    this.saved = rowid;
    return Promise.resolve();
  }
  known(ids: readonly string[]) {
    return Promise.resolve(new Set(ids.filter((id) => this.knownIds.has(id))));
  }
  markReconciled(_provider: string, eventId: string) {
    this.reconciled.push(eventId);
    return Promise.resolve();
  }
}

function setup(overrides: Partial<MessageReconcilerDependencies> = {}) {
  const source = new FakeSource();
  const store = new FakeStore();
  const ingested = new Set<string>();
  const failing = new Map<string, number>();
  const automated: PendingAutomation[] = [];
  const outcomes: [string, AutomationOutcome][] = [];
  const logs: string[] = [];
  const reconciler = new MessageReconciler({
    mode: "ingest",
    source,
    store,
    ingest: (payload) => {
      const guid = (payload as { data: { guid: string } }).data.guid;
      const remaining = failing.get(guid) ?? 0;
      if (remaining > 0) {
        failing.set(guid, remaining - 1);
        return Promise.reject(new Error("database unavailable"));
      }
      const eventId = `new-message:${guid}`;
      const duplicate = ingested.has(guid);
      ingested.add(guid);
      return Promise.resolve({
        result: {
          status: duplicate ? "duplicate" : "archived",
          eventId,
          correlationId: "fictional",
          messageId: duplicate ? null : `message-${guid}`,
          automationOutcome: "evaluation-pending",
        },
        automationEnvelope: duplicate
          ? null
          : ({ eventId, provider: "bluebubbles" } as never),
      } as IngestionOutcome);
    },
    automate: (pending) => {
      automated.push(pending);
      return Promise.resolve();
    },
    recordOutcome: (_provider, eventId, outcome) => {
      outcomes.push([eventId, outcome]);
      return Promise.resolve(outcome);
    },
    log: (_level, _details, text) => logs.push(text),
    now: () => now,
    ...overrides,
  });
  return {
    reconciler,
    source,
    store,
    ingested,
    failing,
    automated,
    outcomes,
    logs,
  };
}

describe("message reconciler", () => {
  it("starts at the current newest message without backfilling history", async () => {
    const t = setup();
    t.source.messages = [message(1), message(2)];
    expect(await t.reconciler.runOnce()).toMatchObject({ fetched: 0 });
    expect(t.store.saved).toBe(2);
    expect(t.ingested.size).toBe(0);
    expect(t.logs).toContain("Message reconcile initialized");
  });

  it("ingests a late message, triggers it within 10 minutes and archives older ones only", async () => {
    const t = setup();
    t.store.saved = 10;
    // ROWID order is insertion order: a late insert carries an old send time.
    t.source.messages = [
      message(9),
      message(11, 9 * minute),
      message(12, 11 * minute),
    ];
    const stats = await t.reconciler.runOnce();
    expect(stats).toMatchObject({ fetched: 2, reconciled: 1, late: 1 });
    expect(t.automated.map((p) => p.eventId)).toEqual([
      "new-message:fictional-guid-11",
    ]);
    expect(t.automated[0]).toMatchObject({
      messageId: "message-fictional-guid-11",
      retryPending: false,
    });
    expect(t.outcomes).toEqual([
      ["new-message:fictional-guid-12", "reconciled-late"],
    ]);
    expect(t.store.reconciled).toEqual([
      "new-message:fictional-guid-11",
      "new-message:fictional-guid-12",
    ]);
    expect(t.store.saved).toBe(12);
  });

  it("processes a page in ROWID order whatever order BlueBubbles returns", async () => {
    const t = setup();
    t.store.saved = 0;
    // ROWID 3 was inserted late: its send time is the oldest.
    t.source.messages = [
      message(1, 5 * minute),
      message(2, 4 * minute),
      message(3, 8 * minute),
    ];
    await t.reconciler.runOnce();
    expect(t.automated.map((p) => p.eventId)).toEqual([
      "new-message:fictional-guid-1",
      "new-message:fictional-guid-2",
      "new-message:fictional-guid-3",
    ]);
    expect(t.store.saved).toBe(3);
  });

  it("moves past gaps in ROWIDs", async () => {
    const t = setup();
    t.store.saved = 0;
    t.source.messages = [message(450)];
    await t.reconciler.runOnce();
    expect(t.store.saved).toBe(450);
    expect(t.ingested.has("fictional-guid-450")).toBe(true);
  });

  it("skips messages the webhook already delivered", async () => {
    const t = setup();
    t.store.saved = 0;
    t.ingested.add("fictional-guid-1");
    t.source.messages = [message(1), message(2)];
    expect(await t.reconciler.runOnce()).toMatchObject({
      known: 1,
      reconciled: 1,
    });
    expect(t.automated.map((p) => p.eventId)).toEqual([
      "new-message:fictional-guid-2",
    ]);
    expect(t.store.reconciled).toEqual(["new-message:fictional-guid-2"]);
  });

  it("leaves messages younger than the grace period to the webhook", async () => {
    const t = setup();
    t.store.saved = 0;
    t.source.messages = [message(1), message(2, 10_000), message(3)];
    await t.reconciler.runOnce();
    expect([...t.ingested]).toEqual(["fictional-guid-1"]);
    expect(t.store.saved).toBe(1);
  });

  it("does not move the cursor while BlueBubbles is unreachable", async () => {
    const t = setup();
    t.store.saved = 5;
    t.source.messages = [message(6)];
    t.source.unavailable = true;
    await t.reconciler.runOnce();
    expect(t.store.saved).toBe(5);
    expect(t.logs).toContain("Message reconcile unavailable");
    t.source.unavailable = false;
    await t.reconciler.runOnce();
    expect(t.store.saved).toBe(6);
  });

  it("reports its last run, failures and totals since start", async () => {
    const t = setup();
    expect(t.reconciler.status()).toMatchObject({
      mode: "ingest",
      lastRunAt: null,
      sinceStart: { reconciled: 0 },
    });
    t.store.saved = 0;
    t.source.messages = [message(1), message(2, 12 * minute)];
    t.source.unavailable = true;
    await t.reconciler.runOnce();
    const failed = t.reconciler.status();
    expect(failed.lastErrorAt).toBe(new Date(now).toISOString());
    expect(failed.lastSuccessAt).toBeNull();
    t.source.unavailable = false;
    await t.reconciler.runOnce();
    expect(t.reconciler.status()).toMatchObject({
      lastSuccessAt: new Date(now).toISOString(),
      sinceStart: { reconciled: 1, late: 1, wouldReconcile: 0, failed: 0 },
    });
  });

  it("resets the cursor when the BlueBubbles database was replaced", async () => {
    const t = setup();
    t.store.saved = 900;
    t.source.messages = [message(3)];
    await t.reconciler.runOnce();
    expect(t.store.saved).toBe(3);
    expect(t.ingested.size).toBe(0);
    expect(t.logs).toContain("Message reconcile cursor reset");
  });

  it("stops before a failing message and skips it after five failures", async () => {
    const t = setup();
    t.store.saved = 0;
    t.source.messages = [message(1), message(2), message(3)];
    t.failing.set("fictional-guid-2", 100);
    await t.reconciler.runOnce();
    expect(t.store.saved).toBe(1);
    expect(t.ingested.has("fictional-guid-3")).toBe(false);
    for (let attempt = 2; attempt <= 4; attempt += 1) {
      await t.reconciler.runOnce();
      expect(t.store.saved).toBe(1);
    }
    const stats = await t.reconciler.runOnce();
    expect(stats.failed).toBe(1);
    expect(t.store.saved).toBe(3);
    expect(t.ingested.has("fictional-guid-3")).toBe(true);
    expect(t.logs).toContain(
      "Message reconcile skipped a message after repeated failures",
    );
  });

  it("recovers a message that fails only transiently", async () => {
    const t = setup();
    t.store.saved = 0;
    t.source.messages = [message(1)];
    t.failing.set("fictional-guid-1", 1);
    await t.reconciler.runOnce();
    expect(t.store.saved).toBe(0);
    await t.reconciler.runOnce();
    expect(t.store.saved).toBe(1);
    expect(t.automated).toHaveLength(1);
  });

  it("works through a backlog in pages, at most 500 messages per pass", async () => {
    const t = setup();
    t.store.saved = 0;
    t.source.messages = Array.from({ length: 650 }, (_, i) => message(i + 1));
    expect(await t.reconciler.runOnce()).toMatchObject({ fetched: 500 });
    expect(t.source.queries).toEqual([0, 100, 200, 300, 400]);
    expect(t.store.saved).toBe(500);
    expect(await t.reconciler.runOnce()).toMatchObject({ fetched: 150 });
    expect(t.store.saved).toBe(650);
    expect(t.ingested.size).toBe(650);
  });

  it("only reports what it would reconcile in observe mode", async () => {
    const t = setup({ mode: "observe" });
    t.store.saved = 0;
    t.store.knownIds.add("new-message:fictional-guid-1");
    t.source.messages = [message(1), message(2, 3 * minute)];
    expect(await t.reconciler.runOnce()).toMatchObject({
      known: 1,
      wouldReconcile: 1,
    });
    expect(t.ingested.size).toBe(0);
    expect(t.automated).toHaveLength(0);
    expect(t.store.saved).toBe(2);
    expect(t.logs).toContain("Message reconcile would ingest");
  });

  it("does nothing when off and shares a running pass", async () => {
    const off = setup({ mode: "off" });
    off.source.messages = [message(1)];
    await off.reconciler.runOnce();
    expect(off.store.saved).toBeNull();

    const t = setup();
    t.store.saved = 0;
    t.source.messages = [message(1)];
    const [a, b] = [t.reconciler.runOnce(), t.reconciler.runOnce()];
    expect(a).toBe(b);
    await a;
    expect(t.ingested.size).toBe(1);
  });
});

describe("BlueBubbles REST message source", () => {
  it("queries by ROWID in ascending order with the webhook relations", async () => {
    const requests: { url: string; body: unknown }[] = [];
    const fetcher = ((url: URL, init: RequestInit) => {
      requests.push({
        url: url.toString(),
        body: JSON.parse(init.body as string),
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              { guid: "fictional-a", originalROWID: 41, dateCreated: 5 },
              { guid: "fictional-no-rowid", dateCreated: 6 },
            ],
          }),
        ),
      );
    }) as unknown as typeof fetch;
    const source = new BlueBubblesRestMessageSource(
      () =>
        Promise.resolve({
          serverUrl: "http://bluebubbles.invalid:1234/",
          accessToken: "fictional-token",
          requestTimeoutMs: 1_000,
        }),
      fetcher,
    );
    const messages = await source.range(40, 140);
    expect(messages).toEqual([
      {
        rowid: 41,
        guid: "fictional-a",
        dateCreated: 5,
        data: { guid: "fictional-a", originalROWID: 41, dateCreated: 5 },
      },
    ]);
    expect(requests[0]?.url).toBe(
      "http://bluebubbles.invalid:1234/api/v1/message/query?password=fictional-token",
    );
    expect(requests[0]?.body).toEqual({
      limit: 100,
      sort: "ASC",
      with: ["chat", "handle", "attachment"],
      where: [
        {
          statement: "message.ROWID > :after AND message.ROWID <= :upTo",
          args: { after: 40, upTo: 140 },
        },
      ],
    });
    expect(await source.maxRowid()).toBe(41);
    // Newest by send time, then any rows inserted after it.
    expect(requests[1]?.body).toEqual({ limit: 1, sort: "DESC" });
    expect(requests[2]?.body).toEqual({
      limit: 1_000,
      where: [{ statement: "message.ROWID > :rowid", args: { rowid: 41 } }],
    });
  });

  it("fails on HTTP errors so the cursor stays put", async () => {
    const source = new BlueBubblesRestMessageSource(
      () =>
        Promise.resolve({
          serverUrl: "http://bluebubbles.invalid:1234",
          accessToken: "fictional-token",
          requestTimeoutMs: 1_000,
        }),
      () => Promise.resolve(new Response("", { status: 500 })),
    );
    await expect(source.range(1, 10)).rejects.toThrow(
      "BLUEBUBBLES_QUERY_HTTP_500",
    );
  });
});
