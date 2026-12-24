import { chatDisplayNameSql } from "../archive/index.js";
import type { BotIdentity } from "./bot-identity.js";
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { createKysely, type Database } from "../shared/kysely.js";
import { createPostgresPool } from "../shared/postgres-pool.js";
import { ApplicationError } from "../shared/errors.js";

export const botIdentityUpdateSchema = z
  .object({
    nickname: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export class BotIdentityService {
  readonly pool: Pool;
  private readonly db: Kysely<Database>;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;

  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    this.pool = createPostgresPool(databaseUrl, 3, queryTimeoutMs);
    this.db = createKysely(this.pool);
  }

  async view(workflowId: string) {
    const row = await this.db
      .selectFrom("workflows as w")
      .leftJoin("workflow_bot_identities as i", "i.workflow_id", "w.id")
      .select([
        "w.id as workflowId",
        "i.nickname",
        sql<number>`coalesce(i.version, 0)`.as("version"),
        "i.updated_at as updatedAt",
        "i.first_nickname as firstNickname",
      ])
      .where("w.id", "=", workflowId)
      .where("w.deleted_at", "is", null)
      .executeTakeFirst();
    if (!row)
      throw new ApplicationError(
        "WORKFLOW_NOT_FOUND",
        "Workflow unavailable.",
        404,
      );
    return row;
  }

  async update(
    workflowId: string,
    input: z.infer<typeof botIdentityUpdateSchema>,
  ) {
    await this.db.transaction().execute(async (trx) => {
      const workflow = await trx
        .selectFrom("workflows")
        .select("id")
        .where("id", "=", workflowId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!workflow)
        throw new ApplicationError(
          "WORKFLOW_NOT_FOUND",
          "Workflow unavailable.",
          404,
        );
      const old = await trx
        .selectFrom("workflow_bot_identities")
        .select("version")
        .where("workflow_id", "=", workflowId)
        .executeTakeFirst();
      if ((old?.version ?? 0) !== input.expectedVersion)
        throw new ApplicationError(
          "BOT_IDENTITY_CONFLICT",
          "Role changed; refresh before saving.",
          409,
        );
      await trx
        .insertInto("workflow_bot_identities")
        .values({
          workflow_id: workflowId,
          nickname: input.nickname,
          first_nickname: input.nickname,
        })
        .onConflict((oc) =>
          oc.column("workflow_id").doUpdateSet({
            nickname: input.nickname,
            version: sql`workflow_bot_identities.version + 1`,
            updated_at: sql`now()`,
          }),
        )
        .execute();
      if (!old) await this.queue(trx, workflowId);
    });
    return this.view(workflowId);
  }

  private async queue(db: Kysely<Database>, workflowId: string | null) {
    const result = await sql<{
      id: string;
    }>`INSERT INTO bot_attribution_jobs(workflow_id,through_index) SELECT ${workflowId},coalesce(max(message_index),0) FROM messages RETURNING id`.execute(
      db,
    );
    return result.rows[0];
  }

  async startBackfill(workflowId?: string) {
    if (workflowId) await this.view(workflowId);
    return this.queue(this.db, workflowId ?? null);
  }

  async preview() {
    const result = await sql<{
      total: number;
      matchable: number;
      unknown: number;
      conflicts: number;
      linked: number;
    }>`WITH candidates AS (SELECT m.id,count(d.id) n FROM messages m JOIN chats c ON c.id=m.chat_id LEFT JOIN outbound_deliveries d ON d.provider=m.provider AND d.provider_chat_id=c.provider_chat_id AND d.provider_message_id=m.provider_message_id WHERE m.is_from_me GROUP BY m.id) SELECT count(*)::int total,count(*) FILTER(WHERE n=1)::int matchable,count(*) FILTER(WHERE n=0)::int unknown,count(*) FILTER(WHERE n>1)::int conflicts,(SELECT count(*)::int FROM message_bot_attributions) linked FROM candidates`.execute(
      this.db,
    );
    return result.rows[0];
  }

  async workflowCoverage() {
    const result = await sql<{
      workflowId: string;
      name: string;
      nickname: string | null;
      total: number;
      bound: number;
      unbound: number;
      nicknamePending: number;
    }>`WITH matched AS (
      SELECT
        m.id AS message_id,
        d.id AS delivery_id,
        e.workflow_id,
        count(*) OVER (PARTITION BY m.id) AS match_count
      FROM messages m
      JOIN chats c ON c.id = m.chat_id
      JOIN outbound_deliveries d
        ON d.provider = m.provider
       AND d.provider_chat_id = c.provider_chat_id
       AND d.provider_message_id = m.provider_message_id
      JOIN workflow_executions e ON e.id = d.execution_id
      WHERE m.is_from_me
    ), counts AS (
      SELECT
        u.workflow_id,
        count(*)::int AS total,
        count(*) FILTER (WHERE a.delivery_id = u.delivery_id AND a.workflow_id = u.workflow_id)::int AS bound,
        count(*) FILTER (WHERE a.delivery_id = u.delivery_id AND a.workflow_id = u.workflow_id AND a.nickname IS NULL)::int AS bound_without_nickname
      FROM matched u
      LEFT JOIN message_bot_attributions a ON a.message_id = u.message_id
      WHERE u.match_count = 1
      GROUP BY u.workflow_id
    )
    SELECT w.id AS "workflowId", w.name, i.nickname,
      coalesce(c.total, 0)::int AS total,
      coalesce(c.bound, 0)::int AS bound,
      (coalesce(c.total, 0) - coalesce(c.bound, 0))::int AS unbound,
      CASE WHEN i.nickname IS NOT NULL THEN coalesce(c.bound_without_nickname, 0) ELSE 0 END::int AS "nicknamePending"
    FROM workflows w
    LEFT JOIN counts c ON c.workflow_id = w.id
    LEFT JOIN workflow_bot_identities i ON i.workflow_id = w.id
    WHERE w.deleted_at IS NULL OR c.total > 0
    ORDER BY w.name, w.id`.execute(this.db);
    return result.rows;
  }

  async status(workflowId?: string) {
    if (workflowId) await this.view(workflowId);
    const relatedChats = workflowId
      ? (
          await this.db
            .selectFrom("chats as c")
            .innerJoin("outbound_deliveries as d", (join) =>
              join
                .onRef("d.provider", "=", "c.provider")
                .onRef("d.provider_chat_id", "=", "c.provider_chat_id"),
            )
            .innerJoin("workflow_executions as e", "e.id", "d.execution_id")
            .select("c.id")
            .distinct()
            .where("e.workflow_id", "=", workflowId)
            .where("c.deleted_at", "is", null)
            .execute()
        ).map((c) => c.id)
      : null;

    let jobsQuery = this.db
      .selectFrom("bot_attribution_jobs")
      .select([
        "id",
        "workflow_id",
        "status",
        "processed",
        "linked",
        "unknown_count",
        "conflict_count",
        "error_code",
        "created_at",
        "updated_at",
      ]);
    if (workflowId) {
      jobsQuery = jobsQuery.where("workflow_id", "=", workflowId);
    }
    const jobs = (await jobsQuery
      .orderBy("created_at", "desc")
      .limit(50)
      .execute()) as Record<string, unknown>[];

    const displayNameExpr = sql.raw(chatDisplayNameSql("c"));
    const memoryJobs =
      relatedChats && relatedChats.length === 0
        ? []
        : ((await this.db
            .selectFrom("memory_jobs as j")
            .innerJoin("chats as c", "c.id", "j.chat_id")
            .select([
              "j.id",
              "j.chat_id",
              sql<string>`${displayNameExpr}`.as("display_name"),
              "j.status",
              "j.cursor_index",
              "j.through_index",
              "j.error_code",
            ])
            .where("j.reason", "=", "rebuild")
            .$if(relatedChats !== null, (qb) =>
              qb.where("j.chat_id", "in", relatedChats!),
            )
            .orderBy("j.created_at", "desc")
            .limit(30)
            .execute()) as Record<string, unknown>[]);

    const chats =
      relatedChats && relatedChats.length === 0
        ? []
        : ((await this.db
            .selectFrom("chats as c")
            .select([
              "c.id",
              sql<string>`${displayNameExpr}`.as("display_name"),
              "c.bot_identity_revision",
              "c.bot_memory_rebuild_required",
            ])
            .where("c.deleted_at", "is", null)
            .$if(relatedChats !== null, (qb) =>
              qb.where("c.id", "in", relatedChats!),
            )
            .$if(relatedChats === null, (qb) =>
              qb.where("c.bot_memory_rebuild_required", "=", true),
            )
            .execute()) as Record<string, unknown>[]);

    const result = {
      preview: await this.preview(),
      workflows: await this.workflowCoverage(),
      jobs,
      memoryJobs,
      chats,
    };
    if (!relatedChats) return result;
    return {
      ...result,
      preview: undefined,
      workflows: result.workflows.filter((w) => w.workflowId === workflowId),
      memoryJobs: result.memoryJobs.filter((j) =>
        relatedChats.includes(String(j.chat_id)),
      ),
    };
  }

  async retry(id: string) {
    const row = await this.db
      .updateTable("bot_attribution_jobs")
      .set({
        status: "queued",
        error_code: null,
        lease_owner: null,
        lease_until: null,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .where("status", "=", "failed")
      .where((eb) =>
        eb.or([
          eb("message_id", "is", null),
          eb.not(
            eb.exists(
              eb
                .selectFrom("bot_attribution_jobs as q")
                .select(sql`1`.as("one"))
                .whereRef(
                  "q.message_id",
                  "=",
                  "bot_attribution_jobs.message_id",
                )
                .where("q.status", "=", "queued"),
            ),
          ),
        ]),
      )
      .returning("id")
      .executeTakeFirst();
    return row ?? null;
  }

  start(afterWork?: () => Promise<void>) {
    if (this.timer) return;
    const tick = () => {
      if (this.running) return;
      this.running = this.work()
        .then(() => afterWork?.())
        .catch(() => undefined)
        .finally(() => {
          this.running = null;
        });
    };
    this.timer = setInterval(tick, 1000);
    this.timer.unref();
    tick();
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
    await this.db.destroy();
  }

  async rebuild(chatId: string) {
    return this.db.transaction().execute(async (trx) => {
      const c = await trx
        .selectFrom("chats")
        .select("bot_identity_revision")
        .where("id", "=", chatId)
        .where("enabled", "=", true)
        .where("deleted_at", "is", null)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (!c)
        throw new ApplicationError("CHAT_NOT_FOUND", "Chat unavailable.", 404);
      const busy =
        await sql`SELECT 1 FROM bot_attribution_jobs j WHERE j.status IN ('queued','running') AND ((j.message_id IS NOT NULL AND EXISTS(SELECT 1 FROM messages m WHERE m.id=j.message_id AND m.chat_id=${chatId})) OR (j.message_id IS NULL AND (j.workflow_id IS NULL OR EXISTS(SELECT 1 FROM outbound_deliveries d JOIN workflow_executions e ON e.id=d.execution_id JOIN chats c ON c.provider=d.provider AND c.provider_chat_id=d.provider_chat_id WHERE e.workflow_id=j.workflow_id AND c.id=${chatId})))) LIMIT 1`.execute(
          trx,
        );
      if (busy.rows.length)
        throw new ApplicationError(
          "BOT_ATTRIBUTION_BUSY",
          "Finish attribution before rebuilding.",
          409,
        );
      const result = { memory: false };
      const memory = await trx
        .selectFrom("memory_generations as g")
        .select("g.id")
        .where("g.status", "=", "active")
        .where((eb) =>
          eb.exists(
            eb
              .selectFrom("memory_settings")
              .select(sql`1`.as("one"))
              .where("enabled", "=", true),
          ),
        )
        .where((eb) =>
          eb.exists(
            eb
              .selectFrom("memory_chats")
              .select(sql`1`.as("one"))
              .where("chat_id", "=", chatId)
              .where("enabled", "=", true),
          ),
        )
        .executeTakeFirst();
      if (memory) {
        await trx
          .updateTable("memory_jobs")
          .set({ status: "superseded", lease_owner: null })
          .where("chat_id", "=", chatId)
          .where("status", "in", ["queued", "running", "paused"])
          .execute();
        await trx
          .updateTable("memory_chunks")
          .set({ valid: false })
          .where("chat_id", "=", chatId)
          .execute();
        await sql`DELETE FROM memory_indexed_messages i USING messages m WHERE i.message_id=m.id AND m.chat_id=${chatId}`.execute(
          trx,
        );
        await trx
          .updateTable("chats")
          .set({ bot_memory_rebuild_required: false })
          .where("id", "=", chatId)
          .execute();
        await sql`INSERT INTO memory_jobs(chat_id,generation_id,reason,from_index,through_index,cursor_index) SELECT c.id,${memory.id},'rebuild',1,c.next_message_index-1,0 FROM chats c WHERE c.id=${chatId} AND c.next_message_index>1`.execute(
          trx,
        );
        result.memory = true;
      }
      return result;
    });
  }

  private async isMessageDerived(
    db: PoolClient,
    chatId: string,
    messageId: string,
    messageIndex: string,
  ): Promise<boolean> {
    const derived = await db.query(
      `SELECT 1 FROM memory_chunks c
       JOIN memory_chunk_sources s ON s.chunk_id=c.id
       WHERE c.chat_id=$1 AND s.message_id=$2 AND c.valid
       UNION ALL
       SELECT 1 FROM memory_indexed_messages WHERE message_id=$2
       UNION ALL
       SELECT 1 FROM memory_jobs
       WHERE chat_id=$1 AND status='running' AND cursor_index<$3 AND through_index>=$3
       LIMIT 1`,
      [chatId, messageId, messageIndex],
    );
    return (derived.rowCount ?? 0) > 0;
  }

  private async invalidateIndexedMessage(
    db: PoolClient,
    message: {
      id: string;
      chat_id: string;
      message_index: string;
      content_redacted_at: Date | null;
    },
  ): Promise<void> {
    // Serialize with any in-flight MemoryRepository.publish() covering this message
    // using the same chats -> memory_jobs lock order so a concurrent publish either
    // sees the updated author hash or commits before we check indexed chunks.
    await db.query(
      `SELECT id FROM memory_jobs
       WHERE chat_id=$1 AND status='running' AND cursor_index<$2 AND through_index>=$2
       ORDER BY id FOR SHARE`,
      [message.chat_id, message.message_index],
    );
    const chunks = (
      await db.query<{
        id: string;
        from_index: string;
        through_index: string;
      }>(
        `SELECT c.id, c.from_index::text, c.through_index::text
         FROM memory_chunks c
         JOIN memory_chunk_sources s ON s.chunk_id=c.id
         WHERE s.message_id=$1 AND c.valid`,
        [message.id],
      )
    ).rows;
    const indexed = await db.query(
      "SELECT 1 FROM memory_indexed_messages WHERE message_id=$1 LIMIT 1",
      [message.id],
    );
    if (!chunks.length && !indexed.rowCount) return;

    const indexNum = BigInt(message.message_index);
    let affectedFrom = indexNum;
    let affectedThrough = indexNum;
    for (const chunk of chunks) {
      const from = BigInt(chunk.from_index);
      const through = BigInt(chunk.through_index);
      if (from < affectedFrom) affectedFrom = from;
      if (through > affectedThrough) affectedThrough = through;
    }

    if (chunks.length) {
      const chunkIds = chunks.map((c) => c.id);
      await db.query(
        `DELETE FROM memory_indexed_messages i
         USING memory_chunk_sources s, memory_chunks c
         WHERE i.message_id=s.message_id
           AND i.generation_id=c.generation_id
           AND s.chunk_id=c.id
           AND c.id=ANY($1::uuid[])`,
        [chunkIds],
      );
      await db.query(
        `UPDATE memory_chunks
         SET valid=FALSE, text=NULL, keywords=''::tsvector
         WHERE id=ANY($1::uuid[])`,
        [chunkIds],
      );
    }
    await db.query("DELETE FROM memory_indexed_messages WHERE message_id=$1", [
      message.id,
    ]);
    if (
      message.content_redacted_at === null ||
      affectedFrom !== affectedThrough
    ) {
      await db.query(
        `INSERT INTO memory_jobs(chat_id,generation_id,reason,from_index,through_index,cursor_index,next_attempt_at)
         SELECT $1, g.id, 'incremental', $2::bigint, $3::bigint, $2::bigint - 1, now() + interval '60 seconds'
         FROM memory_generations g
         JOIN memory_chats mc ON mc.chat_id=$1 AND mc.enabled
         JOIN chats c ON c.id=mc.chat_id AND c.enabled AND c.deleted_at IS NULL
         WHERE g.status='active'
           AND EXISTS(SELECT 1 FROM memory_settings WHERE enabled)
         ON CONFLICT(chat_id,generation_id) WHERE reason='incremental' AND status='queued'
         DO UPDATE SET
           from_index=LEAST(memory_jobs.from_index, EXCLUDED.from_index),
           cursor_index=LEAST(memory_jobs.cursor_index, EXCLUDED.cursor_index),
           through_index=GREATEST(memory_jobs.through_index, EXCLUDED.through_index),
           next_attempt_at=now() + interval '60 seconds',
           updated_at=now()`,
        [message.chat_id, affectedFrom.toString(), affectedThrough.toString()],
      );
    }
  }

  async work(jobId?: string) {
    const owner = randomUUID();
    const job = (
      await this.pool.query<{
        id: string;
        through_index: string;
        message_id: string | null;
        cursor_message: string | null;
        workflow_id: string | null;
      }>(
        `UPDATE bot_attribution_jobs SET status='running',lease_owner=$1,lease_until=now()+interval '60 seconds' WHERE id=(SELECT id FROM bot_attribution_jobs j WHERE ($2::uuid IS NULL OR j.id=$2) AND (j.status='queued' OR (j.status='running' AND j.lease_until<now())) AND (j.message_id IS NULL OR NOT EXISTS(SELECT 1 FROM bot_attribution_jobs r WHERE r.message_id=j.message_id AND r.id<>j.id AND r.status='running' AND r.lease_until>=now())) ORDER BY j.created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
        [owner, jobId ?? null],
      )
    ).rows[0];
    if (!job) return;
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const db = await this.pool.connect();
      try {
        await db.query("BEGIN");
        const owned = await db.query(
          "SELECT id FROM bot_attribution_jobs WHERE id=$1 AND lease_owner=$2 FOR UPDATE",
          [job.id, owner],
        );
        if (!owned.rowCount) {
          await db.query("ROLLBACK");
          return;
        }
        const rows = (
          await db.query<{
            id: string;
            chat_id: string;
            message_index: string;
            content_redacted_at: Date | null;
          }>(
            `SELECT m.id,m.chat_id,m.message_index,m.content_redacted_at FROM messages m WHERE m.is_from_me AND m.message_index<=$1 AND ($2::uuid IS NULL OR m.id=$2) AND ($3::uuid IS NULL OR m.id>$3) AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM chats c JOIN outbound_deliveries d ON d.provider=c.provider AND d.provider_chat_id=c.provider_chat_id JOIN workflow_executions e ON e.id=d.execution_id WHERE c.id=m.chat_id AND d.provider_message_id=m.provider_message_id AND e.workflow_id=$4)) ORDER BY m.id LIMIT 200`,
            [
              job.through_index,
              job.message_id,
              job.cursor_message,
              job.workflow_id,
            ],
          )
        ).rows;
        if (rows.length)
          await db.query(
            "SELECT id FROM chats WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE",
            [[...new Set(rows.map((m) => m.chat_id))]],
          );
        let linked = 0,
          unknown = 0,
          conflicts = 0;
        const changedMessages: Array<{
          id: string;
          chat_id: string;
          message_index: string;
          content_redacted_at: Date | null;
        }> = [];
        for (const m of rows) {
          const matches = (
            await db.query<{
              id: string;
              execution_id: string;
              workflow_revision: number;
              workflow_id: string;
              node_id: string;
              bot_identity: BotIdentity | null;
              first_nickname: string | null;
            }>(
              `SELECT d.id,d.execution_id,e.workflow_revision,e.workflow_id,d.node_id,d.bot_identity,i.first_nickname FROM messages m JOIN chats c ON c.id=m.chat_id JOIN outbound_deliveries d ON d.provider=m.provider AND d.provider_chat_id=c.provider_chat_id AND d.provider_message_id=m.provider_message_id JOIN workflow_executions e ON e.id=d.execution_id LEFT JOIN workflow_bot_identities i ON i.workflow_id=e.workflow_id WHERE m.id=$1`,
              [m.id],
            )
          ).rows;
          if (matches.length !== 1) {
            await db.query(
              "UPDATE messages SET bot_attribution_issue=$2 WHERE id=$1 AND bot_attribution_issue IS DISTINCT FROM $2",
              [m.id, matches.length ? "ambiguous" : "unmatched"],
            );
            if (matches.length) conflicts++;
            else unknown++;
            const removed = await db.query(
              "DELETE FROM message_bot_attributions WHERE message_id=$1 RETURNING message_id",
              [m.id],
            );
            if (removed.rowCount) changedMessages.push(m);
            continue;
          }
          const d = matches[0]!;
          if (job.workflow_id && d.workflow_id !== job.workflow_id) continue;
          await db.query(
            "UPDATE messages SET bot_attribution_issue=NULL WHERE id=$1 AND bot_attribution_issue IS NOT NULL",
            [m.id],
          );
          const nickname = d.bot_identity?.nickname ?? d.first_nickname ?? null;
          const changed = await db.query(
            `INSERT INTO message_bot_attributions(message_id,delivery_id,execution_id,workflow_id,workflow_revision,node_id,nickname,identity_version,basis) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(message_id) DO UPDATE SET nickname=EXCLUDED.nickname,identity_version=EXCLUDED.identity_version,basis=EXCLUDED.basis,revision=message_bot_attributions.revision+1 WHERE message_bot_attributions.delivery_id=EXCLUDED.delivery_id AND message_bot_attributions.nickname IS NULL AND EXCLUDED.nickname IS NOT NULL RETURNING message_id`,
            [
              m.id,
              d.id,
              d.execution_id,
              d.workflow_id,
              d.workflow_revision,
              d.node_id,
              nickname,
              d.bot_identity?.nickname
                ? d.bot_identity.version
                : nickname
                  ? 1
                  : 0,
              d.bot_identity?.nickname ? "send-snapshot" : "historical-mapping",
            ],
          );
          if (changed.rowCount) {
            linked++;
            changedMessages.push(m);
          }
        }
        if (job.message_id !== null) {
          for (const m of changedMessages) {
            await this.invalidateIndexedMessage(db, m);
          }
        } else {
          const affected = new Set<string>();
          for (const m of changedMessages) {
            if (affected.has(m.chat_id)) continue;
            if (
              await this.isMessageDerived(db, m.chat_id, m.id, m.message_index)
            ) {
              affected.add(m.chat_id);
            }
          }
          for (const chatId of affected)
            await db.query(
              `UPDATE chats SET bot_identity_revision=bot_identity_revision+1,bot_memory_rebuild_required=TRUE WHERE id=$1`,
              [chatId],
            );
        }
        await db.query(
          `UPDATE bot_attribution_jobs SET status=$3,cursor_message=coalesce($4,cursor_message),processed=processed+$5,linked=linked+$6,unknown_count=unknown_count+$7,conflict_count=conflict_count+$8,lease_owner=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_owner=$2`,
          [
            job.id,
            owner,
            rows.length < 200 ? "succeeded" : "queued",
            rows.at(-1)?.id ?? null,
            rows.length,
            linked,
            unknown,
            conflicts,
          ],
        );
        await db.query("COMMIT");
        return;
      } catch (e) {
        await db.query("ROLLBACK").catch(() => undefined);
        const code =
          e !== null && typeof e === "object" && "code" in e ? e.code : null;
        if (
          attempt < maxAttempts &&
          (code === "40P01" || code === "40001" || code === "55P03")
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
          continue;
        }
        await this.pool.query<{
          id: string;
          through_index: string;
          message_id: string | null;
          cursor_message: string | null;
          workflow_id: string | null;
        }>(
          `UPDATE bot_attribution_jobs SET status='failed',error_code='ATTRIBUTION_FAILED',lease_owner=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_owner=$2`,
          [job.id, owner],
        );
        throw e;
      } finally {
        db.release();
      }
    }
  }
}
