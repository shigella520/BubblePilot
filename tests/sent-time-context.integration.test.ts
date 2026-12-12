import { randomUUID } from "node:crypto";
import { memoryEmbeddingsDdl } from "../modules/memory/memory-embeddings-ddl.js";
import { readFile, readdir } from "node:fs/promises";
import { Client, Pool } from "pg";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { PostgresArchiveRepository } from "../modules/archive/postgres-archive-repository.js";
import { BlueBubblesWebhookAdapter } from "../modules/integrations/bluebubbles/webhook-adapter.js";
import { ConversationContextService } from "../modules/workflow/conversation-context-service.js";
import { ChatAttachmentSourceRepository } from "../modules/ai/chat-image-source.js";
import { MemoryRepository } from "../modules/memory/memory-repository.js";
import { defaultMemoryConfig } from "../modules/memory/memory-types.js";
import {
  chatMessageQuerySchema,
  chatCountQuerySchema,
  chatExtremaQuerySchema,
} from "../modules/memory/chat-query-types.js";
import { newMessageWebhook } from "./fixtures/bluebubbles.js";

const url = process.env.TEST_DATABASE_URL;
const settings = {
  includeFromMe: true,
  baseMessageWindow: 3,
  redundancyMessageWindow: 2,
  characterLimit: 6000,
};
describe.runIf(!!url)(
  "sent-time history boundaries (isolated PostgreSQL)",
  () => {
    const name = `sent_time_${randomUUID().replaceAll("-", "")}_test`;
    let admin: Client,
      db: Pool,
      archive: PostgresArchiveRepository,
      context: ConversationContextService,
      memory: MemoryRepository;
    let connection: string;
    beforeAll(async () => {
      admin = new Client({ connectionString: url });
      await admin.connect();
      await admin.query(`CREATE DATABASE "${name}"`);
      const address = new URL(url!);
      address.pathname = `/${name}`;
      connection = address.toString();
      db = new Pool({ connectionString: connection });
      for (const file of (
        await readdir(new URL("../migrations/", import.meta.url))
      )
        .filter((f) => f.endsWith(".sql"))
        .sort())
        await db.query(
          await readFile(
            new URL(`../migrations/${file}`, import.meta.url),
            "utf8",
          ),
        );
      await db.query("CREATE EXTENSION vector");
      for (const statement of memoryEmbeddingsDdl) await db.query(statement);
      archive = new PostgresArchiveRepository(connection);
      context = new ConversationContextService(connection);
      memory = new MemoryRepository(connection, "fictional-sent-time-key");
      await memory.saveSettings(
        { ...defaultMemoryConfig, dimensions: 2 },
        true,
        (await memory.settings()).version,
        undefined,
        "fixture-v1",
      );
    }, 30000);
    afterAll(async () => {
      await Promise.all([
        archive?.close(),
        context?.close(),
        memory?.close(),
        db?.end(),
      ]);
      if (admin) {
        await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
        await admin.end();
      }
    });
    async function fixture() {
      const chat = `fictional-late-${randomUUID()}`;
      async function send(text: string, seconds: number, attachment = false) {
        const guid = randomUUID();
        const payload = newMessageWebhook({
          chatGuid: chat,
          messageGuid: guid,
          text,
          dateCreated: Date.parse("2026-01-01T00:00:00Z") + seconds * 1000,
        });
        const normalized = new BlueBubblesWebhookAdapter().normalize(
          payload,
          randomUUID(),
        );
        if (normalized.kind !== "message") throw new Error("fixture");
        if (attachment)
          normalized.envelope.message.attachments = [
            {
              providerAttachmentId: `fictional-${guid}`,
              mimeType: "image/png",
              fileName: "fictional.png",
              sizeBytes: 4,
            },
          ];
        const result = await archive.ingestMessage(normalized.envelope, true);
        return { guid, id: result.messageId! };
      }
      const earlier = await send("Fictional earlier", 1);
      const trigger = await send("Fictional question", 20);
      const snapshot = (
        await context.snapshotForMessage({
          provider: "bluebubbles",
          providerChatId: chat,
          providerMessageId: trigger.guid,
          settings,
          settingsVersion: 1,
        })
      ).contextSnapshot;
      const w = randomUUID(),
        t = randomUUID(),
        execution = randomUUID();
      await db.query(
        "INSERT INTO workflows(id,name,status,revision,definition) VALUES($1,'fictional','draft',1,'{}')",
        [w],
      );
      await db.query(
        "INSERT INTO bot_triggers(id,name,workflow_id,conditions) VALUES($1,'fictional',$2,'{}')",
        [t, w],
      );
      await db.query(
        "INSERT INTO workflow_executions(id,provider,external_event_id,source_message_id,trigger_id,workflow_id,workflow_revision,definition_snapshot,correlation_id,status) VALUES($1::uuid,'bluebubbles',$1::text,$2,$3,$4,1,'{}'::jsonb,$1::uuid,'created')",
        [execution, trigger.id, t, w],
      );
      await memory.authorize(snapshot.chatId, true, 0);
      const scope = {
        provider: "bluebubbles",
        providerChatId: chat,
        triggerMessageId: trigger.guid,
        executionId: execution,
      };
      const load = () =>
        context.load({
          executionId: execution,
          provider: "bluebubbles",
          providerChatId: chat,
          beforeProviderMessageId: trigger.guid,
          settings,
          settingsVersion: 1,
          contextSnapshot: snapshot,
        });
      return { send, earlier, trigger, snapshot, execution, scope, load };
    }
    async function waitForBlockedContext(blocker: number) {
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline) {
        const result = await db.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))
           AND (query LIKE '%freeze_execution_history%' OR query LIKE 'UPDATE workflow_executions%')`,
          [blocker],
        );
        if (result.rowCount) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(
        "Context did not reach the expected database lock barrier",
      );
    }

    it("waits the ordering grace once so a late-archived earlier message joins the frozen context", async () => {
      const f = await fixture();
      const startedAt = Date.now();
      const pending = context.load({
        executionId: f.execution,
        provider: f.scope.provider,
        providerChatId: f.scope.providerChatId,
        beforeProviderMessageId: f.trigger.guid,
        settings,
        settingsVersion: 1,
        contextSnapshot: f.snapshot,
        orderingDelayMs: 800,
      });
      // Sent before the trigger, archived during the grace period.
      await new Promise((resolve) => setTimeout(resolve, 150));
      const late = await f.send("Fictional late image caption", 10, true);
      const loaded = await pending;
      expect(loaded.orderingWaitMs).toBeGreaterThan(0);
      expect(loaded.orderingWaitMs).toBeLessThanOrEqual(800);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(
        loaded.orderingWaitMs - 50,
      );
      expect(loaded.messages.map((m) => m.providerMessageId)).toEqual([
        f.earlier.guid,
        late.guid,
      ]);
      // Frozen now: a retry never waits again and keeps the same membership.
      const retried = await context.load({
        executionId: f.execution,
        provider: f.scope.provider,
        providerChatId: f.scope.providerChatId,
        beforeProviderMessageId: f.trigger.guid,
        settings,
        settingsVersion: 1,
        contextSnapshot: loaded.contextSnapshot,
        orderingDelayMs: 800,
      });
      expect(retried.orderingWaitMs).toBe(0);
      expect(retried.messages.map((m) => m.providerMessageId)).toEqual([
        f.earlier.guid,
        late.guid,
      ]);
    }, 10_000);

    it("does not wait when the trigger was archived longer ago than the grace period", async () => {
      const f = await fixture();
      await db.query(
        "UPDATE messages SET created_at=now()-interval '5 seconds' WHERE id=$1",
        [f.trigger.id],
      );
      const loaded = await context.load({
        executionId: f.execution,
        provider: f.scope.provider,
        providerChatId: f.scope.providerChatId,
        beforeProviderMessageId: f.trigger.guid,
        settings,
        settingsVersion: 1,
        contextSnapshot: f.snapshot,
        orderingDelayMs: 1_000,
      });
      expect(loaded.orderingWaitMs).toBe(0);
    });

    it("loads context while an image summary owns the source message and inserts its chat lease", async () => {
      const f = await fixture();
      const job = randomUUID();
      await db.query(
        `INSERT INTO message_image_summaries(id,message_id,source_type,source_key,attachment_ref,status)
         VALUES($1,$2,'attachment','fictional-image','fictional-image','processing')`,
        [job, f.trigger.id],
      );
      const image = await db.connect();
      let pending: ReturnType<typeof f.load> | undefined;
      try {
        await image.query("BEGIN");
        await image.query("SET LOCAL statement_timeout='2s'");
        const pid = (
          await image.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
        ).rows[0]!.pid;
        // Same order as PostgresImageSummaryRepository.withLockedJob:
        // message -> summary -> content lease (whose FK takes KEY SHARE on chat).
        await image.query("SELECT id FROM messages WHERE id=$1 FOR UPDATE", [
          f.trigger.id,
        ]);
        await image.query(
          "SELECT id FROM message_image_summaries WHERE id=$1 FOR UPDATE",
          [job],
        );
        pending = f.load();
        // Observe failures below after releasing locks; avoid an unhandled rejection
        // when deliberately running this regression against the pre-fix function.
        void pending.catch(() => undefined);
        await waitForBlockedContext(pid);
        await image.query(
          `INSERT INTO image_summary_content_leases(chat_id,image_content_hash,strategy_fingerprint,job_id,token,expires_at)
           VALUES($1,'fictional-hash','fictional-strategy',$2,$3,now()+interval '1 minute')
           ON CONFLICT(chat_id,image_content_hash,strategy_fingerprint) DO UPDATE
           SET job_id=EXCLUDED.job_id,token=EXCLUDED.token,expires_at=EXCLUDED.expires_at
           WHERE image_summary_content_leases.expires_at<=clock_timestamp() RETURNING token`,
          [f.snapshot.chatId, job, randomUUID()],
        );
        await image.query("COMMIT");
        const loaded = await pending;
        expect(loaded.messages.map((m) => m.providerMessageId)).toEqual([
          f.earlier.guid,
        ]);
        expect(loaded.contextSnapshot.contract).toBe("raw-context-v2");
        expect((await f.load()).contextSnapshot).toEqual(
          loaded.contextSnapshot,
        );
      } finally {
        await image.query("ROLLBACK");
        image.release();
        await pending?.catch(() => undefined);
      }
    }, 10_000);

    it("still waits for an in-flight chat index allocation before freezing history", async () => {
      const f = await fixture();
      const writer = await db.connect();
      let pending: ReturnType<typeof f.load> | undefined;
      try {
        await writer.query("BEGIN");
        const pid = (
          await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
        ).rows[0]!.pid;
        const updated = await writer.query<{ upper: string }>(
          "UPDATE chats SET next_message_index=next_message_index+1 WHERE id=$1 RETURNING next_message_index::text AS upper",
          [f.snapshot.chatId],
        );
        pending = f.load();
        void pending.catch(() => undefined);
        await waitForBlockedContext(pid);
        await writer.query("COMMIT");
        expect((await pending).contextSnapshot.historyUpperIndex).toBe(
          updated.rows[0]!.upper,
        );
      } finally {
        await writer.query("ROLLBACK");
        writer.release();
        await pending?.catch(() => undefined);
      }
    }, 10_000);

    it("includes late earlier images, excludes later and equal-time late messages, and freezes across restart", async () => {
      const f = await fixture();
      const image = await f.send("Fictional late picture", 10, true);
      const future = await f.send("Fictional future", 30, true);
      const equal = await f.send("Fictional same-time late", 20, true);
      const loaded = await f.load();
      expect(loaded.messages.map((m) => m.providerMessageId)).toEqual([
        f.earlier.guid,
        image.guid,
      ]);
      expect(loaded.contextSnapshot.contract).toBe("raw-context-v2");
      const sources = new ChatAttachmentSourceRepository(db);
      expect(
        await sources.resolve(f.scope, image.guid, 0, false),
      ).not.toBeNull();
      expect(
        await sources.resolve(f.scope, image.guid, 0, true),
      ).not.toBeNull();
      expect(await sources.authorized(f.scope, future.guid, false)).toBe(false);
      expect(await sources.authorized(f.scope, equal.guid, false)).toBe(false);
      const tooLate = await f.send("Fictional after freeze", 5, true);
      expect(await sources.authorized(f.scope, tooLate.guid, false)).toBe(
        false,
      );
      const restarted = new ConversationContextService(connection);
      try {
        const retry = await restarted.load({
          executionId: f.execution,
          provider: "bluebubbles",
          providerChatId: f.scope.providerChatId,
          beforeProviderMessageId: f.trigger.guid,
          settings: { ...settings, baseMessageWindow: 1 },
          settingsVersion: 99,
        });
        expect(retry.contextSnapshot).toEqual(loaded.contextSnapshot);
        expect(retry.messages.map((m) => m.providerMessageId)).toEqual(
          loaded.messages.map((m) => m.providerMessageId),
        );
      } finally {
        await restarted.close();
      }
      await db.query(
        "UPDATE messages SET content_redacted_at=now(),body=NULL,attachments='[]' WHERE id=$1",
        [image.id],
      );
      expect((await f.load()).messages.map((m) => m.providerMessageId)).toEqual(
        [f.earlier.guid],
      );
      expect(await sources.resolve(f.scope, image.guid, 0, false)).toBeNull();
      await db.query("UPDATE chats SET enabled=false WHERE id=$1", [
        f.snapshot.chatId,
      ]);
      await expect(f.load()).rejects.toThrow(/authorization/);
    });
    it("shares the frozen boundary with raw queries, counts, extrema and retrieval", async () => {
      const f = await fixture();
      const image = await f.send("Fictional searchable late picture", 10, true);
      const future = await f.send("Fictional searchable future", 30, true);
      await f.load();
      await f.send("Fictional searchable after freeze", 5, true);
      const scope = (await memory.scopeForEvent(
        "bluebubbles",
        f.trigger.guid,
        f.execution,
      ))!;
      expect(scope.sentTimeBoundary).toBe(true);
      const page = await memory.archiveQueries.query(
        scope,
        chatMessageQuerySchema.parse({ order: "asc", limit: 50 }),
        "UTC",
      );
      expect(page.rows.map((r) => r.message.id)).toEqual([
        f.earlier.id,
        image.id,
      ]);
      const count = await memory.archiveQueries.aggregate(
        scope,
        chatCountQuerySchema.parse({ groupBy: "none" }),
        "UTC",
      );
      expect(count.totalCount).toBe(2);
      const last = await memory.archiveQueries.aggregate(
        scope,
        chatExtremaQuerySchema.parse({ pick: "last", groupBy: "none" }),
        "UTC",
      );
      expect(last.rows[0]?.message?.message.id).toBe(image.id);
      expect(
        (await memory.unindexed(scope, { query: "searchable" })).map(
          (m) => m.id,
        ),
      ).toEqual([image.id]);
      expect((await memory.coverage(scope)).total).toBe(2);
      const around = await memory.surrounding(scope, 1, 1, 0, 20);
      expect(around.after.map((m) => m.id)).toEqual([image.id]);
      // Even a retained message quoting a future message must not disclose it.
      await db.query(
        "UPDATE messages SET reply_target_guid=$2,reply_part='0' WHERE id=$1",
        [image.id, future.guid],
      );
      const quoted = await memory.archiveQueries.query(
        scope,
        chatMessageQuerySchema.parse({ order: "asc" }),
        "UTC",
      );
      expect(quoted.rows.at(-1)?.message.replyTo?.status).toBe("unavailable");
    });
    it("keeps legacy executions on their original boundary", async () => {
      const f = await fixture();
      await db.query(
        "UPDATE workflow_executions SET history_boundary=NULL WHERE id=$1",
        [f.execution],
      );
      const image = await f.send("Fictional legacy late image", 10, true);
      expect((await f.load()).contextSnapshot.contract).toBe("raw-context-v1");
      expect((await f.load()).messages.map((m) => m.providerMessageId)).toEqual(
        [f.earlier.guid],
      );
      expect(
        await new ChatAttachmentSourceRepository(db).authorized(
          f.scope,
          image.guid,
          false,
        ),
      ).toBe(false);
    });
    it("serializes concurrent freezes and keeps each execution independent", async () => {
      const f = await fixture();
      await f.send("Fictional late", 10);
      const results = await Promise.all([f.load(), f.load(), f.load()]);
      expect(results[1]?.contextSnapshot).toEqual(results[0]?.contextSnapshot);
      expect(results[2]?.contextSnapshot).toEqual(results[0]?.contextSnapshot);
      const another = await fixture();
      await another.send("Fictional other", 10);
      expect(
        (await another.load()).messages.every(
          (m) =>
            !results[0]?.messages.some(
              (r) => r.providerMessageId === m.providerMessageId,
            ),
        ),
      ).toBe(true);
    });
  },
);
