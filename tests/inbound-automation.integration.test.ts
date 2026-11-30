import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresArchiveRepository } from "../modules/archive/postgres-archive-repository.js";
import { BlueBubblesWebhookAdapter } from "../modules/integrations/bluebubbles/webhook-adapter.js";
import { PendingAutomationStore } from "../modules/workflow/inbound-automation.js";
import { newMessageWebhook } from "./fixtures/bluebubbles.js";

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url !== undefined)("pending automation store", () => {
  let pool: Pool;
  let archive: PostgresArchiveRepository;
  let store: PendingAutomationStore;

  beforeAll(() => {
    pool = new Pool({ connectionString: url });
    archive = new PostgresArchiveRepository(url ?? "");
    store = new PendingAutomationStore(pool);
  });
  afterAll(async () => {
    await archive.close();
    await pool.end();
  });

  async function pendingEvent() {
    const suffix = randomUUID();
    const normalized = new BlueBubblesWebhookAdapter().normalize(
      newMessageWebhook({
        messageGuid: `fictional-pending-${suffix}`,
        chatGuid: `iMessage;-;fictional-pending-${suffix}`,
      }),
      randomUUID(),
    );
    if (normalized.kind !== "message") throw new Error("fixture");
    const saved = await archive.ingestMessage(normalized.envelope, true);
    expect(saved.automationOutcome).toBe("evaluation-pending");
    return {
      provider: "bluebubbles",
      eventId: normalized.envelope.eventId,
      messageId: saved.messageId,
      envelope: normalized.envelope,
      retryPending: false,
    };
  }
  const payload = (eventId: string) =>
    pool
      .query<{ automation_payload: unknown; automation_outcome: string }>(
        "SELECT automation_payload, automation_outcome FROM inbound_events WHERE external_event_id=$1",
        [eventId],
      )
      .then((r) => r.rows[0]!);

  it("keeps the payload only until the outcome is recorded", async () => {
    const event = await pendingEvent();
    await store.save(event);
    const due = await store.due(5 * 60_000, 500);
    expect(due.map((d) => d.eventId)).toContain(event.eventId);
    expect(
      due.find((d) => d.eventId === event.eventId)?.envelope.message.text,
    ).toBe(event.envelope.message.text);
    await archive.recordAutomationOutcome(
      "bluebubbles",
      event.eventId,
      "matched",
    );
    expect(await payload(event.eventId)).toEqual({
      automation_payload: null,
      automation_outcome: "matched",
    });
    expect(
      (await store.due(5 * 60_000, 500)).map((d) => d.eventId),
    ).not.toContain(event.eventId);
  });

  it("expires events older than the window and never answers them", async () => {
    const event = await pendingEvent();
    await store.save(event);
    await pool.query(
      "UPDATE inbound_events SET received_at = now() - interval '6 minutes' WHERE external_event_id=$1",
      [event.eventId],
    );
    expect(
      (await store.due(5 * 60_000, 500)).map((d) => d.eventId),
    ).not.toContain(event.eventId);
    expect(await store.expire(5 * 60_000)).toBeGreaterThanOrEqual(1);
    expect(await payload(event.eventId)).toEqual({
      automation_payload: null,
      automation_outcome: "evaluation-expired",
    });
    // A late outcome does not overwrite the expiry.
    await archive.recordAutomationOutcome(
      "bluebubbles",
      event.eventId,
      "matched",
    );
    expect((await payload(event.eventId)).automation_outcome).toBe(
      "evaluation-expired",
    );
  });
});
