import { randomUUID } from "node:crypto";
import { afterAll, describe, it, expect } from "vitest";
import { BotIdentityService } from "../modules/identity/bot-identity-service.js";
import { ChatQueryRepository } from "../modules/memory/chat-query-repository.js";
import {
  chatCountQuerySchema,
  chatMessageQuerySchema,
} from "../modules/memory/chat-query-types.js";
import type { MemoryScope } from "../modules/memory/memory-types.js";
const url = process.env.TEST_DATABASE_URL;
describe.runIf(url)("Postgres Bot identity lifecycle", () => {
  const service = new BotIdentityService(url ?? "");
  const db = service.pool;
  const fixtureChats: string[] = [];
  afterAll(async () => {
    await service.close();
  });
  async function fixture() {
    const workflow = randomUUID(),
      version = randomUUID(),
      trigger = randomUUID(),
      chat = randomUUID(),
      event = randomUUID();
    await db.query(
      `INSERT INTO workflows(id,name,status) VALUES($1,'Fictional role','draft')`,
      [workflow],
    );
    await db.query(
      `INSERT INTO workflow_versions(id,workflow_id,version,status,definition) VALUES($1,$2,1,'validated','{}')`,
      [version, workflow],
    );
    await db.query(
      `INSERT INTO bot_triggers(id,name,workflow_version_id,conditions) VALUES($1,'fictional',$2,'{}')`,
      [trigger, version],
    );
    await db.query(
      `INSERT INTO chats(id,provider,provider_chat_id,type,enabled,next_message_index) VALUES($1::uuid,'bluebubbles',$1::text,'group',TRUE,100)`,
      [chat],
    );
    await db.query(
      `INSERT INTO inbound_events(id,provider,external_event_id,correlation_id,event_type,status,payload_hash) VALUES($1::uuid,'bluebubbles',$1::text,$1,'new-message','completed','fixture')`,
      [event],
    );
    fixtureChats.push(chat);
    async function execution() {
      const id = randomUUID();
      await db.query(
        `INSERT INTO workflow_executions(id,provider,external_event_id,trigger_id,workflow_version_id,correlation_id,status) VALUES($1::uuid,'bluebubbles',$1::text,$2,$3,$1,'created')`,
        [id, trigger, version],
      );
      return id;
    }
    async function message(index: number, guid = randomUUID()) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO messages(id,provider,provider_message_id,chat_id,sent_at,body,content_type,is_from_me,content_hash,source_event_id,message_index) VALUES($1,'bluebubbles',$2,$3,'2026-01-01','fictional reply','text',TRUE,'fixture',$4,$5)`,
        [id, guid, chat, event, index],
      );
      return { id, guid };
    }
    async function delivery(executionId: string, guid: string | null) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO outbound_deliveries(id,execution_id,node_id,idempotency_key,provider,provider_chat_id,body_hash,provider_temp_guid,provider_message_id,status) VALUES($1::uuid,$2,'reply',$1::text,'bluebubbles',$3,'fixture',$1,$4,'confirmed')`,
        [id, executionId, chat, guid],
      );
      return id;
    }
    async function link(mid: string) {
      const job = (
        await db.query<{ id: string }>(
          `SELECT id FROM bot_attribution_jobs WHERE message_id=$1 AND status='queued' ORDER BY created_at LIMIT 1`,
          [mid],
        )
      ).rows[0];
      expect(job).toBeDefined();
      await service.work(job!.id);
    }
    return {
      workflow,
      version,
      trigger,
      chat,
      execution,
      message,
      delivery,
      link,
    };
  }
  it("matches both arrival orders, preserves execution snapshots and first historical nickname", async () => {
    const f = await fixture(),
      e = await f.execution(),
      m = await f.message(1);
    await f.link(m.id);
    expect(
      (
        await db.query(
          "SELECT * FROM message_bot_attributions WHERE message_id=$1",
          [m.id],
        )
      ).rowCount,
    ).toBe(0);
    await f.delivery(e, m.guid);
    await f.link(m.id);
    expect(
      (
        await db.query<{ author: { workflowId: string; nickname: null } }>(
          "SELECT bot_message_author($1) author",
          [m.id],
        )
      ).rows[0]?.author,
    ).toMatchObject({ workflowId: f.workflow, nickname: null });
    await service.update(f.workflow, {
      nickname: "虚构甲",
      expectedVersion: 0,
    });
    const job = (
      await db.query<{ id: string }>(
        "SELECT id FROM bot_attribution_jobs WHERE workflow_id=$1 ORDER BY created_at DESC LIMIT 1",
        [f.workflow],
      )
    ).rows[0]!;
    for (let i = 0; i < 100; i++) {
      await service.work(job.id);
      if (
        (
          await db.query<{ status: string }>(
            "SELECT status FROM bot_attribution_jobs WHERE id=$1",
            [job.id],
          )
        ).rows[0]?.status === "succeeded"
      )
        break;
    }
    expect(
      (
        await db.query<{ nickname: string; basis: string }>(
          "SELECT nickname,basis FROM message_bot_attributions WHERE message_id=$1",
          [m.id],
        )
      ).rows[0],
    ).toEqual({ nickname: "虚构甲", basis: "historical-mapping" });
    const e2 = await f.execution();
    await service.update(f.workflow, {
      nickname: "虚构新名",
      expectedVersion: 1,
    });
    const guid = randomUUID();
    await f.delivery(e2, guid);
    const m2 = await f.message(2, guid);
    await f.link(m2.id);
    expect(
      (
        await db.query<{ nickname: string }>(
          "SELECT nickname FROM message_bot_attributions WHERE message_id=$1",
          [m2.id],
        )
      ).rows[0]?.nickname,
    ).toBe("虚构甲");
    await expect(
      service.update(f.workflow, { nickname: "冲突", expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: "BOT_IDENTITY_CONFLICT" });
    const scope = { chatId: f.chat, upperIndex: 3 } as MemoryScope;
    const rows = await new ChatQueryRepository(db).query(
      scope,
      chatMessageQuerySchema.parse({ botWorkflowId: f.workflow }),
      "UTC",
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0]?.message.author).toMatchObject({
      workflowId: f.workflow,
    });
    expect(
      (
        await new ChatQueryRepository(db).query(
          scope,
          chatMessageQuerySchema.parse({ botWorkflowId: randomUUID() }),
          "UTC",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("does not guess missing IDs or ambiguous deliveries and can associate redacted metadata", async () => {
    const f = await fixture(),
      e = await f.execution(),
      m = await f.message(1);
    await f.delivery(e, null);
    await f.link(m.id);
    expect(
      (
        await db.query(
          "SELECT 1 FROM message_bot_attributions WHERE message_id=$1",
          [m.id],
        )
      ).rowCount,
    ).toBe(0);
    await f.delivery(e, m.guid);
    await f.delivery(e, m.guid);
    await f.link(m.id);
    expect(
      (
        await db.query(
          "SELECT 1 FROM message_bot_attributions WHERE message_id=$1",
          [m.id],
        )
      ).rowCount,
    ).toBe(0);
    const m2 = await f.message(2);
    await db.query(
      "UPDATE messages SET body=NULL,content_redacted_at=now() WHERE id=$1",
      [m2.id],
    );
    await f.delivery(e, m2.guid);
    await f.link(m2.id);
    expect(
      (
        await db.query(
          "SELECT 1 FROM message_bot_attributions WHERE message_id=$1",
          [m2.id],
        )
      ).rowCount,
    ).toBe(1);
    expect(
      (
        await new ChatQueryRepository(db).query(
          { chatId: f.chat, upperIndex: 3 } as MemoryScope,
          chatMessageQuerySchema.parse({ botWorkflowId: f.workflow }),
          "UTC",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("revokes a previously unique author when a late duplicate delivery creates ambiguity", async () => {
    const f = await fixture(),
      e = await f.execution(),
      m = await f.message(1);
    await f.delivery(e, m.guid);
    await f.link(m.id);
    expect(
      (
        await db.query<{ author: { kind: string; reason?: string } }>(
          "SELECT bot_message_author($1) author",
          [m.id],
        )
      ).rows[0]?.author.kind,
    ).toBe("bot");
    await f.delivery(await f.execution(), m.guid);
    await f.link(m.id);
    expect(
      (
        await db.query<{ author: { kind: string; reason?: string } }>(
          "SELECT bot_message_author($1) author",
          [m.id],
        )
      ).rows[0]?.author,
    ).toMatchObject({ kind: "unknown-self", reason: "ambiguous" });
    expect(
      (
        await db.query(
          "SELECT bot_memory_rebuild_required FROM chats WHERE id=$1",
          [f.chat],
        )
      ).rows[0],
    ).toEqual({
      bot_memory_rebuild_required: true,
    });
    expect(
      (
        await new ChatQueryRepository(db).query(
          { chatId: f.chat, upperIndex: 2 } as MemoryScope,
          chatMessageQuerySchema.parse({ botWorkflowId: f.workflow }),
          "UTC",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("counts exact per-workflow candidates before and after binding, excluding unknown and ambiguous records", async () => {
    const f = await fixture(),
      e = await f.execution(),
      m = await f.message(1);
    await f.message(2);
    const ambiguous = await f.message(3);
    await f.delivery(e, ambiguous.guid);
    await f.delivery(e, ambiguous.guid);
    await f.delivery(e, m.guid);
    const coverage = async () =>
      (await service.workflowCoverage()).find(
        (r) => r.workflowId === f.workflow,
      );
    expect(await coverage()).toMatchObject({
      total: 1,
      bound: 0,
      unbound: 1,
      nicknamePending: 0,
    });
    await f.link(m.id);
    await service.update(f.workflow, {
      nickname: "虚构角色",
      expectedVersion: 0,
    });
    expect(await coverage()).toMatchObject({
      total: 1,
      bound: 1,
      unbound: 0,
      nicknamePending: 1,
    });
    // The nickname update is asynchronous and is distinct from origin binding.
    await db.query(
      "UPDATE message_bot_attributions SET nickname=$2 WHERE message_id=$1",
      [m.id, "虚构角色"],
    );
    expect(await coverage()).toMatchObject({
      total: 1,
      bound: 1,
      unbound: 0,
      nicknamePending: 0,
    });
  });
  it("scopes role status and backfill to the requested workflow", async () => {
    const f = await fixture(),
      other = await fixture();
    const own = await f.message(1),
      foreign = await other.message(1);
    await f.delivery(await f.execution(), own.guid);
    await other.delivery(await other.execution(), foreign.guid);
    const job = await service.startBackfill(f.workflow);
    const result = await service.status(f.workflow);
    expect(result.workflows.map((w) => w.workflowId)).toEqual([f.workflow]);
    expect(result.chats.map((c) => c.id)).toEqual([f.chat]);
    expect(result.preview).toBeUndefined();
    expect(result.jobs).toContainEqual(
      expect.objectContaining({ id: job?.id, workflow_id: f.workflow }),
    );
    expect(result.jobs.every((j) => j.workflow_id === f.workflow)).toBe(true);
    expect(result.memoryJobs.every((j) => j.chat_id === f.chat)).toBe(true);
    await expect(service.status(randomUUID())).rejects.toMatchObject({
      code: "WORKFLOW_NOT_FOUND",
    });
  });
  it("groups Bot identities separately on a shared gateway sender", async () => {
    const a = await fixture(),
      b = await fixture();
    const ma = await a.message(1),
      mb = await b.message(2),
      ea = await a.execution(),
      eb = await b.execution();
    await a.delivery(ea, ma.guid);
    const delivery = await b.delivery(eb, mb.guid);
    await db.query("UPDATE messages SET chat_id=$1 WHERE id=$2", [
      a.chat,
      mb.id,
    ]);
    await db.query(
      "UPDATE outbound_deliveries SET provider_chat_id=$1 WHERE id=$2",
      [a.chat, delivery],
    );
    await a.link(ma.id);
    await b.link(mb.id);
    await db.query(
      "UPDATE message_bot_attributions SET nickname='同名角色' WHERE message_id=ANY($1::uuid[])",
      [[ma.id, mb.id]],
    );
    const scope = { chatId: a.chat, upperIndex: 3 } as MemoryScope;
    for (const [authorKind, total] of [
      ["bot", 2],
      ["participant", 0],
      ["unknown", 0],
    ] as const) {
      const counts = await new ChatQueryRepository(db).aggregate(
        scope,
        chatCountQuerySchema.parse({ authorKind }),
        "UTC",
      );
      expect(counts.totalCount).toBe(total);
    }
    const combo = await new ChatQueryRepository(db).aggregate(
      scope,
      chatCountQuerySchema.parse({
        groupBy: "day",
        breakdownBy: "sender",
        authorKind: "bot",
        orderBy: "countDesc",
        from: "2026-01-01T00:00:00Z",
        to: "2026-01-01T23:59:59.999999Z",
      }),
      "UTC",
    );
    expect(combo.rows).toHaveLength(2);
    expect(new Set(combo.rows.map((r) => r.memberKey)).size).toBe(2);
    expect(combo.rows.map((r) => r.key)).toEqual(
      [...combo.rows.map((r) => r.key)].sort(),
    );
    const page = await new ChatQueryRepository(db).aggregate(
      scope,
      chatCountQuerySchema.parse({ groupBy: "sender" }),
      "UTC",
    );
    expect(page.rows).toHaveLength(2);
    expect(page.rows.map((r) => r.count)).toEqual([1, 1]);
    expect(
      new Set(
        page.rows.map((r) =>
          r.author?.kind === "bot" ? r.author.workflowId : null,
        ),
      ),
    ).toEqual(new Set([a.workflow, b.workflow]));
  });

  async function waitForBlockedAttribution(blocker: number) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const result = await db.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))
           AND (query LIKE 'UPDATE messages SET bot_attribution_issue%'
                OR query LIKE 'INSERT INTO message_bot_attributions%')`,
        [blocker],
      );
      if (result.rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(
      "Attribution job did not reach expected message lock barrier",
    );
  }

  it("attributes a bot message while an image summary holds the message lock and inserts its chat lease", async () => {
    const f = await fixture();
    await service.update(f.workflow, {
      nickname: "虚构兰博",
      expectedVersion: 0,
    });
    const e = await f.execution();
    const guid = randomUUID();
    await f.delivery(e, guid);
    const m = await f.message(1, guid);
    const imageJob = randomUUID();
    await db.query(
      `INSERT INTO message_image_summaries(id,message_id,source_type,source_key,attachment_ref,status)
       VALUES($1,$2,'attachment','fictional-image','fictional-image','processing')`,
      [imageJob, m.id],
    );
    const attrJob = (
      await db.query<{ id: string }>(
        `SELECT id FROM bot_attribution_jobs WHERE message_id=$1 AND status='queued' ORDER BY created_at LIMIT 1`,
        [m.id],
      )
    ).rows[0]!;
    const image = await db.connect();
    let pending: Promise<void> | undefined;
    try {
      await image.query("BEGIN");
      await image.query("SET LOCAL statement_timeout='2s'");
      const pid = (
        await image.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]!.pid;
      await image.query("SELECT id FROM messages WHERE id=$1 FOR UPDATE", [
        m.id,
      ]);
      await image.query(
        "SELECT id FROM message_image_summaries WHERE id=$1 FOR UPDATE",
        [imageJob],
      );
      pending = service.work(attrJob.id);
      void pending.catch(() => undefined);
      await waitForBlockedAttribution(pid);
      await image.query(
        `INSERT INTO image_summary_content_leases(chat_id,image_content_hash,strategy_fingerprint,job_id,token,expires_at)
         VALUES($1,'fictional-attr-hash','fictional-strategy',$2,$3,now()+interval '1 minute')
         ON CONFLICT(chat_id,image_content_hash,strategy_fingerprint) DO UPDATE
         SET job_id=EXCLUDED.job_id,token=EXCLUDED.token,expires_at=EXCLUDED.expires_at
         WHERE image_summary_content_leases.expires_at<=clock_timestamp() RETURNING token`,
        [f.chat, imageJob, randomUUID()],
      );
      await image.query("COMMIT");
      await pending;
      expect(
        (
          await db.query<{
            author: { kind: string; workflowId: string; nickname: string };
          }>("SELECT bot_message_author($1) author", [m.id])
        ).rows[0]?.author,
      ).toMatchObject({
        kind: "bot",
        workflowId: f.workflow,
        nickname: "虚构兰博",
      });
      expect(
        (
          await db.query<{ status: string }>(
            "SELECT status FROM bot_attribution_jobs WHERE id=$1",
            [attrJob.id],
          )
        ).rows[0]?.status,
      ).toBe("succeeded");
    } finally {
      await image.query("ROLLBACK").catch(() => undefined);
      image.release();
      await pending?.catch(() => undefined);
    }
  }, 10_000);

  it("queues and links a follow-up attribution job when delivery confirms while an earlier job is running", async () => {
    const f = await fixture();
    await service.update(f.workflow, {
      nickname: "虚构兰博",
      expectedVersion: 0,
    });
    const e = await f.execution();
    const deliveryId = await f.delivery(e, null);
    const m = await f.message(1);
    const firstJob = (
      await db.query<{ id: string }>(
        `SELECT id FROM bot_attribution_jobs WHERE message_id=$1 AND status='queued' ORDER BY created_at LIMIT 1`,
        [m.id],
      )
    ).rows[0]!;
    const blocker = await db.connect();
    let pending: Promise<void> | undefined;
    try {
      await blocker.query("BEGIN");
      const pid = (
        await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]!.pid;
      await blocker.query(
        "SELECT id FROM messages WHERE id=$1 FOR NO KEY UPDATE",
        [m.id],
      );
      pending = service.work(firstJob.id);
      void pending.catch(() => undefined);
      await waitForBlockedAttribution(pid);
      // Delivery confirms while firstJob is running after reading 0 matches.
      await db.query(
        "UPDATE outbound_deliveries SET provider_message_id=$2 WHERE id=$1",
        [deliveryId, m.guid],
      );
      const followUp = (
        await db.query<{ id: string }>(
          `SELECT id FROM bot_attribution_jobs WHERE message_id=$1 AND status='queued' AND id<>$2`,
          [m.id, firstJob.id],
        )
      ).rows[0];
      expect(followUp).toBeDefined();
      await blocker.query("COMMIT");
      await pending;
      await service.work(followUp!.id);
      expect(
        (
          await db.query<{
            author: { kind: string; workflowId: string; nickname: string };
          }>("SELECT bot_message_author($1) author", [m.id])
        ).rows[0]?.author,
      ).toMatchObject({
        kind: "bot",
        workflowId: f.workflow,
        nickname: "虚构兰博",
      });
      expect(
        (
          await db.query<{ bot_attribution_issue: string | null }>(
            "SELECT bot_attribution_issue FROM messages WHERE id=$1",
            [m.id],
          )
        ).rows[0]?.bot_attribution_issue,
      ).toBeNull();
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
      await pending?.catch(() => undefined);
    }
  }, 10_000);
});
