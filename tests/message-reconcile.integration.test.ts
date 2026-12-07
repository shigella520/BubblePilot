import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresArchiveRepository } from "../modules/archive/postgres-archive-repository.js";
import { PostgresReconcileStore } from "../modules/integrations/bluebubbles/message-reconciler.js";
import { BlueBubblesWebhookAdapter } from "../modules/integrations/bluebubbles/webhook-adapter.js";
import { newMessageWebhook } from "./fixtures/bluebubbles.js";

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url !== undefined)("message reconcile store", () => {
  let pool: Pool;
  let archive: PostgresArchiveRepository;
  let store: PostgresReconcileStore;

  beforeAll(() => {
    pool = new Pool({ connectionString: url });
    archive = new PostgresArchiveRepository(url ?? "");
    store = new PostgresReconcileStore(pool);
  });
  afterAll(async () => {
    await archive.close();
    await pool.end();
  });

  async function archived() {
    const suffix = randomUUID();
    const text = `fictional-reconcile-body-${suffix}`;
    const normalized = new BlueBubblesWebhookAdapter().normalize(
      newMessageWebhook({
        messageGuid: `fictional-reconcile-${suffix}`,
        chatGuid: `iMessage;-;fictional-reconcile-${suffix}`,
        text,
      }),
      randomUUID(),
    );
    if (normalized.kind !== "message") throw new Error("fixture");
    await archive.ingestMessage(normalized.envelope, true);
    return { eventId: normalized.envelope.eventId, keyword: text };
  }

  it("keeps a cursor per gateway", async () => {
    const provider = `fictional-${randomUUID()}`;
    expect(await store.cursor(provider)).toBeNull();
    await store.save(provider, 75_622);
    await store.save(provider, 75_630);
    expect(await store.cursor(provider)).toBe(75_630);
  });

  it("knows webhook events and marks reconciled ones", async () => {
    const { eventId, keyword } = await archived();
    const missing = `new-message:fictional-missing-${randomUUID()}`;
    expect(await store.known([eventId, missing])).toEqual(new Set([eventId]));
    expect(await store.known([])).toEqual(new Set());

    // Other suites write events concurrently: look the event up by id.
    const event = async () =>
      (await archive.listInboundEvents({ limit: 500, cursor: null })).find(
        (e) => e.eventId === eventId,
      );
    expect(await event()).toMatchObject({ source: "webhook" });

    await store.markReconciled("bluebubbles", eventId);
    expect(
      await archive.recordAutomationOutcome(
        "bluebubbles",
        eventId,
        "reconciled-late",
      ),
    ).toBe("reconciled-late");
    expect(await event()).toMatchObject({
      source: "reconcile",
      automationOutcome: "reconciled-late",
    });
    const reconciledOnly = await archive.listInboundEvents({
      limit: 100,
      cursor: null,
      source: "reconcile",
    });
    expect(reconciledOnly.map((e) => e.eventId)).toContain(eventId);
    expect(reconciledOnly.every((e) => e.source === "reconcile")).toBe(true);
    const searched = await archive.searchMessages({
      chatId: null,
      keyword,
      senderId: null,
      sentFrom: null,
      sentTo: null,
      limit: 20,
      cursor: null,
    });
    const matchedMsg = searched.find(
      (m) => `new-message:${m.providerMessageId}` === eventId,
    );
    expect(matchedMsg?.reconciled).toBe(true);
    const counts = await archive.countReconciledEvents(
      new Date(Date.now() - 60_000),
    );
    expect(counts.late).toBeGreaterThanOrEqual(1);
    expect(
      await archive.countReconciledEvents(new Date(Date.now() + 60_000)),
    ).toEqual({ reconciled: 0, late: 0 });
  });
});
