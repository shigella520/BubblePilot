import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import {
  PostgresMemeCollections,
  acquireMembershipLock,
  validateCollection,
  applyMemeFilter,
} from "./postgres-meme-collections.js";
import { createPostgresPool } from "../shared/postgres-pool.js";
import type {
  MemeAsset,
  MemeRepository,
  MemeSummaryJob,
} from "./meme-types.js";
import {
  memeNameSegmentSeparatorSql,
  tokenizeMemeQuery,
} from "./meme-search.js";

const memeColumnsSql = sql.raw(
  `usage_count::float8 AS "usageCount",last_used_at::text AS "lastUsedAt",collection_id AS "collectionId",(SELECT name FROM meme_collections WHERE id=meme_assets.collection_id) AS "collectionName",summary_input_version AS "summaryInputVersion",id,name,description,tags,summary,summary_manual AS "summaryManual",candidate_summary AS "candidateSummary",summary_status AS "summaryStatus",summary_error AS "summaryError",enabled,mime_type AS "mimeType",size,width,height,hash,storage_key AS "storageKey",version,created_at::text AS "createdAt",updated_at::text AS "updatedAt",deleted_at::text AS "deletedAt"`,
);

const memeSelectColumns = [
  sql<number>`usage_count::float8`.as("usageCount"),
  sql<string | null>`last_used_at::text`.as("lastUsedAt"),
  "collection_id as collectionId",
  sql<
    string | null
  >`(SELECT name FROM meme_collections WHERE id=meme_assets.collection_id)`.as(
    "collectionName",
  ),
  "summary_input_version as summaryInputVersion",
  "id",
  "name",
  "description",
  sql<string[]>`tags`.as("tags"),
  "summary",
  "summary_manual as summaryManual",
  "candidate_summary as candidateSummary",
  sql<MemeAsset["summaryStatus"]>`summary_status`.as("summaryStatus"),
  "summary_error as summaryError",
  "enabled",
  "mime_type as mimeType",
  "size",
  "width",
  "height",
  "hash",
  "storage_key as storageKey",
  "version",
  sql<string>`created_at::text`.as("createdAt"),
  sql<string>`updated_at::text`.as("updatedAt"),
  sql<string | null>`deleted_at::text`.as("deletedAt"),
] as const;

export class PostgresMemeRepository
  extends PostgresMemeCollections
  implements MemeRepository
{
  constructor(databaseUrl: string, timeoutMs?: number) {
    super(createPostgresPool(databaseUrl, 3, timeoutMs));
  }

  async get(id: string): Promise<MemeAsset | null> {
    const row = await this.db
      .selectFrom("meme_assets")
      .select(memeSelectColumns)
      .where("id", "=", id)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    return row ?? null;
  }

  async list(input: Parameters<MemeRepository["list"]>[0]) {
    let itemsQuery = this.db
      .selectFrom("meme_assets")
      .select(memeSelectColumns)
      .where((eb) => applyMemeFilter(eb, input));
    switch (input.sort ?? "newest") {
      case "oldest":
        itemsQuery = itemsQuery.orderBy("created_at", "asc").orderBy("id");
        break;
      case "most-used":
        itemsQuery = itemsQuery
          .orderBy("usage_count", "desc")
          .orderBy("created_at", "desc")
          .orderBy("id");
        break;
      case "least-used":
        itemsQuery = itemsQuery
          .orderBy("usage_count", "asc")
          .orderBy("created_at", "desc")
          .orderBy("id");
        break;
      case "recently-used":
        itemsQuery = itemsQuery
          .orderBy(sql`last_used_at DESC NULLS LAST`)
          .orderBy("created_at", "desc")
          .orderBy("id");
        break;
      default:
        itemsQuery = itemsQuery.orderBy("created_at", "desc").orderBy("id");
        break;
    }
    const items = await itemsQuery
      .limit(input.limit)
      .offset(input.offset)
      .execute();
    const total = await this.db
      .selectFrom("meme_assets")
      .select(sql<string>`count(*)`.as("total"))
      .where((eb) => applyMemeFilter(eb, input))
      .executeTakeFirst();
    return { items, total: Number(total?.total ?? 0) };
  }

  async create(input: Parameters<MemeRepository["create"]>[0]) {
    return this.db.transaction().execute(async (trx) => {
      await acquireMembershipLock(trx);
      // Serialize equal hashes, including concurrent duplicate uploads.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.hash}, 0))`.execute(
        trx,
      );
      const old = await trx
        .selectFrom("meme_assets")
        .select(memeSelectColumns)
        .where("hash", "=", input.hash)
        .where("deleted_at", "is", null)
        .executeTakeFirst();
      if (old) return { asset: old, created: false };
      await validateCollection(trx, input.collectionId);
      const id = randomUUID();
      const collectionId = input.collectionId ?? null;
      const asset = await trx
        .insertInto("meme_assets")
        .values({
          id,
          name: input.name,
          description: input.description,
          tags: JSON.stringify(input.tags),
          mime_type: input.mimeType,
          size: input.size,
          width: input.width,
          height: input.height,
          hash: input.hash,
          storage_key: input.storageKey,
          collection_id: collectionId,
          collection_joined_at: collectionId === null ? null : sql`now()`,
        })
        .returning(memeSelectColumns)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("meme_summary_jobs")
        .values({
          id: randomUUID(),
          meme_id: id,
          base_version: 1,
          input_version: 1,
        })
        .execute();
      return { asset, created: true };
    });
  }

  async edit(id: string, input: Parameters<MemeRepository["edit"]>[1]) {
    return this.db.transaction().execute(async (trx) => {
      await acquireMembershipLock(trx);
      await validateCollection(trx, input.collectionId);
      const tagsJson = JSON.stringify(input.tags);
      const summary = input.summary ?? null;
      const hasCollection = input.collectionId !== undefined;
      const collectionId = input.collectionId ?? null;
      const updated = await trx
        .updateTable("meme_assets")
        .set({
          summary_input_version: sql`summary_input_version + CASE WHEN name IS DISTINCT FROM ${input.name} OR description IS DISTINCT FROM ${input.description} OR tags IS DISTINCT FROM ${tagsJson}::jsonb OR ${summary}::text IS NOT NULL THEN 1 ELSE 0 END`,
          name: input.name,
          description: input.description,
          tags: tagsJson,
          ...(summary !== null ? { summary, summary_manual: true } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(hasCollection
            ? {
                collection_joined_at: sql`CASE WHEN collection_id IS NOT DISTINCT FROM ${collectionId}::uuid THEN collection_joined_at WHEN ${collectionId}::uuid IS NULL THEN NULL ELSE now() END`,
                collection_id: collectionId,
              }
            : {}),
          version: sql`version + 1`,
          updated_at: sql`now()`,
        })
        .where("id", "=", id)
        .where("version", "=", input.expectedVersion)
        .where("deleted_at", "is", null)
        .returning(memeSelectColumns)
        .executeTakeFirst();
      return updated ?? null;
    });
  }

  async remove(id: string, version: number) {
    const result = await this.db
      .updateTable("meme_assets")
      .set({
        deleted_at: sql`now()`,
        enabled: false,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .where("version", "=", version)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) === 1;
  }

  async enqueue(id: string, version: number, candidate: boolean) {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable("meme_assets")
        .set({
          summary_status: "pending",
          summary_error: null,
          version: sql`version + 1`,
          updated_at: sql`now()`,
        })
        .where("id", "=", id)
        .where("version", "=", version)
        .where("deleted_at", "is", null)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom("meme_summary_jobs")
                .select(sql`1`.as("one"))
                .where("meme_id", "=", id)
                .where("status", "in", ["pending", "processing"]),
            ),
          ),
        )
        .returning(["version", "summary_input_version"])
        .executeTakeFirst();
      if (!updated) return false;
      await trx
        .insertInto("meme_summary_jobs")
        .values({
          id: randomUUID(),
          meme_id: id,
          base_version: version + 1,
          candidate,
          input_version: updated.summary_input_version,
        })
        .execute();
      return true;
    });
  }

  async adopt(id: string, version: number) {
    const updated = await this.db
      .updateTable("meme_assets")
      .set({
        summary: sql`candidate_summary`,
        candidate_summary: null,
        summary_manual: true,
        summary_input_version: sql`summary_input_version + 1`,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .where("version", "=", version)
      .where("deleted_at", "is", null)
      .where("candidate_summary", "is not", null)
      .returning(memeSelectColumns)
      .executeTakeFirst();
    return updated ?? null;
  }

  async claim(owner: string): Promise<MemeSummaryJob | null> {
    // Exhausted crashed jobs are terminal rather than stuck in processing forever.
    await sql`WITH exhausted AS (UPDATE meme_summary_jobs SET status='failed',lease_owner=NULL WHERE status='processing' AND lease_until<now() AND attempt>=3 RETURNING meme_id) UPDATE meme_assets SET summary_status='failed',summary_error='MEME_SUMMARY_LEASE_EXHAUSTED' WHERE id IN (SELECT meme_id FROM exhausted)`.execute(
      this.db,
    );
    const result =
      await sql<MemeSummaryJob>`WITH picked AS (SELECT j.id FROM meme_summary_jobs j JOIN meme_assets a ON a.id=j.meme_id WHERE a.deleted_at IS NULL AND j.attempt<3 AND ((j.status='pending' AND j.next_attempt_at<=now()) OR (j.status='processing' AND j.lease_until<now())) ORDER BY j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1), claimed AS (UPDATE meme_summary_jobs SET status='processing',attempt=attempt+1,lease_owner=${owner},lease_until=now()+interval '10 minutes' WHERE id IN (SELECT id FROM picked) RETURNING id,meme_id,attempt,base_version,input_version,candidate), marked AS (UPDATE meme_assets SET summary_status='processing' WHERE id IN(SELECT meme_id FROM claimed)) SELECT id,meme_id AS "memeId",${owner}::text AS owner,attempt,base_version AS "baseVersion",input_version AS "inputVersion",candidate FROM claimed`.execute(
        this.db,
      );
    return result.rows[0] ?? null;
  }

  async complete(job: MemeSummaryJob, summary: string) {
    const result =
      await sql`WITH finished AS (UPDATE meme_summary_jobs SET status='succeeded',lease_owner=NULL WHERE id=${job.id} AND lease_owner=${job.owner} AND status='processing' AND lease_until>now() RETURNING meme_id) UPDATE meme_assets SET summary=CASE WHEN NOT ${job.candidate} AND NOT summary_manual AND (CASE WHEN ${job.inputVersion ?? null}::int IS NULL THEN version=${job.baseVersion} ELSE summary_input_version=${job.inputVersion ?? null} END) THEN ${summary} ELSE summary END,candidate_summary=CASE WHEN ${job.candidate} OR summary_manual OR (CASE WHEN ${job.inputVersion ?? null}::int IS NULL THEN version<>${job.baseVersion} ELSE summary_input_version<>${job.inputVersion ?? null} END) THEN ${summary} ELSE candidate_summary END,summary_status='succeeded',summary_error=NULL,version=version+1,updated_at=now() WHERE id IN(SELECT meme_id FROM finished) AND deleted_at IS NULL`.execute(
        this.db,
      );
    return Number(result.numAffectedRows) === 1;
  }

  async fail(job: MemeSummaryJob, code: string) {
    await sql`WITH failed AS (UPDATE meme_summary_jobs SET status=CASE WHEN attempt<3 THEN 'pending' ELSE 'failed' END,lease_owner=NULL,next_attempt_at=now()+interval '30 seconds' WHERE id=${job.id} AND lease_owner=${job.owner} AND status='processing' AND lease_until>now() RETURNING meme_id,status) UPDATE meme_assets SET summary_status=failed.status,summary_error=${code} FROM failed WHERE meme_assets.id=failed.meme_id AND deleted_at IS NULL`.execute(
      this.db,
    );
  }

  async search(query: string, limit: number): Promise<MemeAsset[]> {
    const words = tokenizeMemeQuery(query);
    if (!words.length) {
      return this.db
        .selectFrom("meme_assets")
        .select(memeSelectColumns)
        .where("deleted_at", "is", null)
        .where("enabled", "=", true)
        .orderBy("created_at", "desc")
        .orderBy("id")
        .limit(limit)
        .execute();
    }
    const separator = memeNameSegmentSeparatorSql;
    const result =
      await sql<MemeAsset>`SELECT ${memeColumnsSql} FROM meme_assets WHERE deleted_at IS NULL AND enabled AND EXISTS(SELECT 1 FROM unnest(${words}::text[]) w WHERE position(w in lower(name || ' ' || tags::text || ' ' || description || ' ' || coalesce(summary,'') || ' ' || coalesce((SELECT name FROM meme_collections WHERE id=meme_assets.collection_id),'')))>0) ORDER BY (SELECT sum((CASE WHEN lower(btrim(name))=w OR w=ANY(regexp_split_to_array(lower(name), ${separator})) THEN 24 WHEN position(w in lower(name))>0 THEN 8 ELSE 0 END)+(CASE WHEN EXISTS(SELECT 1 FROM jsonb_array_elements_text(tags) t WHERE lower(btrim(t))=w) THEN 12 WHEN EXISTS(SELECT 1 FROM jsonb_array_elements_text(tags) t WHERE position(w in lower(t))>0) THEN 3 ELSE 0 END)+(CASE WHEN position(w in lower(description))>0 THEN 2 ELSE 0 END)+(CASE WHEN position(w in lower(coalesce(summary,'')))>0 THEN 1 ELSE 0 END)+(CASE WHEN lower(btrim(coalesce((SELECT name FROM meme_collections WHERE id=meme_assets.collection_id),'')))=w THEN 6 WHEN position(w in lower(coalesce((SELECT name FROM meme_collections WHERE id=meme_assets.collection_id),'')))>0 THEN 2 ELSE 0 END)) FROM unnest(${words}::text[]) w) DESC,(SELECT count(*) FROM unnest(${words}::text[]) w WHERE position(w in lower(name || ' ' || tags::text || ' ' || description || ' ' || coalesce(summary,'') || ' ' || coalesce((SELECT name FROM meme_collections WHERE id=meme_assets.collection_id),'')))>0) DESC,char_length(name) ASC,id LIMIT ${limit}`.execute(
        this.db,
      );
    return result.rows;
  }

  async storageKeys() {
    const rows = await this.db
      .selectFrom("meme_assets as a")
      .select("a.storage_key")
      .where((eb) =>
        eb.or([
          eb("a.deleted_at", "is", null),
          sql<boolean>`a.deleted_at > now() - interval '24 hours'`,
          eb.exists(
            eb
              .selectFrom("outbound_deliveries as d")
              .innerJoin("workflow_executions as e", "e.id", "d.execution_id")
              .select(sql`1`.as("one"))
              .whereRef("d.meme_id", "=", "a.id")
              .where("d.closed_at", "is", null)
              .where("d.status", "in", [
                "pending",
                "sending",
                "unknown",
                "failed",
              ])
              .where((inner) =>
                inner.or([
                  inner("e.status", "<>", "closed"),
                  inner.and([
                    inner("e.startup_closure", "is not", null),
                    inner("d.status", "=", "unknown"),
                  ]),
                ]),
              ),
          ),
        ]),
      )
      .execute();
    return rows.map((row) => row.storage_key);
  }

  close() {
    return this.db.destroy();
  }
}
