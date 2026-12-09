import { randomUUID } from "node:crypto";
import {
  sql,
  type Expression,
  type ExpressionBuilder,
  type Kysely,
  type SqlBool,
} from "kysely";
import type { Pool } from "pg";
import { ApplicationError } from "../shared/errors.js";
import { createKysely, type Database } from "../shared/kysely.js";
import {
  collectionLimits,
  type MemeFilter,
  type MemeCollection,
  type MemeCollectionRepository,
  type MemeSelectionItem,
  type MemeBatchResult,
} from "./meme-collection-types.js";

export async function acquireMembershipLock(
  trx: Kysely<Database>,
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext('meme-collections'))`.execute(
    trx,
  );
}

export async function validateCollection(
  trx: Kysely<Database>,
  id: string | null | undefined,
): Promise<void> {
  if (!id) return;
  const row = await trx
    .selectFrom("meme_collections")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row)
    throw new ApplicationError(
      "MEME_COLLECTION_NOT_FOUND",
      "合集不存在，请刷新后重试。",
      404,
    );
}

export function applyMemeFilter(
  eb: ExpressionBuilder<Database, "meme_assets">,
  input: MemeFilter,
) {
  const conditions: Expression<SqlBool>[] = [eb("deleted_at", "is", null)];
  const q = input.query ?? "";
  if (q) {
    conditions.push(
      sql<boolean>`position(lower(${q}) in lower(name || ' ' || tags::text)) > 0`,
    );
  }
  if (input.enabled !== undefined) {
    conditions.push(eb("enabled", "=", input.enabled));
  }
  if (input.status !== undefined) {
    conditions.push(eb("summary_status", "=", input.status));
  }
  const collection = input.collection ?? "all";
  if (collection === "unclassified") {
    conditions.push(eb("collection_id", "is", null));
  } else if (collection !== "all") {
    conditions.push(sql<boolean>`collection_id::text = ${collection}`);
  }
  return eb.and(conditions);
}

function selectCollectionsQuery(db: Kysely<Database>) {
  return db
    .selectFrom("meme_collections as c")
    .select([
      "c.id",
      "c.name",
      "c.description",
      "c.cover_meme_id as coverMemeId",
      "c.version",
      sql<string>`c.created_at::text`.as("createdAt"),
      sql<string>`c.updated_at::text`.as("updatedAt"),
      sql<number>`(SELECT count(*)::int FROM meme_assets WHERE collection_id=c.id AND deleted_at IS NULL)`.as(
        "count",
      ),
      sql<
        string | null
      >`coalesce((SELECT id FROM meme_assets WHERE id=c.cover_meme_id AND collection_id=c.id AND deleted_at IS NULL),(SELECT id FROM meme_assets WHERE collection_id=c.id AND deleted_at IS NULL ORDER BY collection_joined_at,id LIMIT 1))`.as(
        "effectiveCoverMemeId",
      ),
    ]);
}

export class PostgresMemeCollections implements MemeCollectionRepository {
  protected readonly db: Kysely<Database>;

  constructor(readonly pool: Pool) {
    this.db = createKysely(pool);
  }

  async listCollections() {
    return this.db
      .transaction()
      .setIsolationLevel("repeatable read")
      .setAccessMode("read only")
      .execute(async (trx) => {
        const items: MemeCollection[] = await selectCollectionsQuery(trx)
          .orderBy("c.name")
          .orderBy("c.id")
          .execute();
        const counts = await trx
          .selectFrom("meme_assets")
          .select([
            sql<number>`count(*)::int`.as("total"),
            sql<number>`count(*) FILTER(WHERE collection_id IS NULL)::int`.as(
              "unclassified",
            ),
          ])
          .where("deleted_at", "is", null)
          .executeTakeFirstOrThrow();
        return { items, ...counts };
      });
  }

  private async changeCollection(
    id: string,
    input: Parameters<MemeCollectionRepository["createCollection"]>[0],
    version?: number,
  ): Promise<MemeCollection | null> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        await acquireMembershipLock(trx);
        if (input.coverMemeId) {
          const validCover = await trx
            .selectFrom("meme_assets")
            .select("id")
            .where("id", "=", input.coverMemeId)
            .where("collection_id", "=", id)
            .where("deleted_at", "is", null)
            .executeTakeFirst();
          if (!validCover)
            throw new ApplicationError(
              "MEME_COLLECTION_COVER_INVALID",
              "封面必须是当前合集内的素材。",
              400,
            );
        }
        const changed =
          version === undefined
            ? await trx
                .insertInto("meme_collections")
                .values({
                  id,
                  name: input.name,
                  description: input.description,
                })
                .returning("id")
                .executeTakeFirst()
            : await trx
                .updateTable("meme_collections")
                .set({
                  name: input.name,
                  description: input.description,
                  ...(input.coverMemeId !== undefined
                    ? { cover_meme_id: input.coverMemeId }
                    : {}),
                  version: sql`version + 1`,
                  updated_at: sql`now()`,
                })
                .where("id", "=", id)
                .where("version", "=", version)
                .returning("id")
                .executeTakeFirst();
        if (!changed) return null;
        return await selectCollectionsQuery(trx)
          .where("c.id", "=", id)
          .executeTakeFirstOrThrow();
      });
    } catch (e) {
      if ((e as { code?: string }).code === "23505")
        throw new ApplicationError(
          "MEME_COLLECTION_NAME_EXISTS",
          "已有同名合集。",
          409,
        );
      throw e;
    }
  }

  async createCollection(
    input: Parameters<MemeCollectionRepository["createCollection"]>[0],
  ) {
    return (await this.changeCollection(randomUUID(), input))!;
  }

  async editCollection(
    id: string,
    input: Parameters<MemeCollectionRepository["editCollection"]>[1],
  ) {
    return this.changeCollection(id, input, input.expectedVersion);
  }

  async removeCollection(id: string, version: number) {
    return this.db.transaction().execute(async (trx) => {
      await acquireMembershipLock(trx);
      const locked = await trx
        .selectFrom("meme_collections")
        .select("id")
        .where("id", "=", id)
        .where("version", "=", version)
        .forUpdate()
        .executeTakeFirst();
      if (!locked) return false;
      await trx
        .updateTable("meme_assets")
        .set({
          collection_id: null,
          collection_joined_at: null,
          version: sql`version + 1`,
          updated_at: sql`now()`,
        })
        .where("collection_id", "=", id)
        .execute();
      await trx.deleteFrom("meme_collections").where("id", "=", id).execute();
      return true;
    });
  }

  async selection(input: MemeFilter): Promise<MemeSelectionItem[]> {
    const rows = await this.db
      .selectFrom("meme_assets")
      .select(["id", "version as expectedVersion"])
      .where((eb) => applyMemeFilter(eb, input))
      .orderBy("created_at", "desc")
      .orderBy("id")
      .limit(collectionLimits.selection + 1)
      .execute();
    if (rows.length > collectionLimits.selection)
      throw new ApplicationError(
        "MEME_SELECTION_LIMIT",
        "匹配结果超过 5000 张，请缩小筛选范围。",
        400,
      );
    return rows;
  }

  async batch(
    input: Parameters<MemeCollectionRepository["batch"]>[0],
  ): Promise<MemeBatchResult[]> {
    return this.db.transaction().execute(async (trx) => {
      await acquireMembershipLock(trx);
      if (input.action.type === "move")
        await validateCollection(trx, input.action.collectionId);
      const results: MemeBatchResult[] = [];
      // Stable lock order for overlapping batches; response preserves requested order.
      for (const item of [...input.items].sort((a, b) =>
        a.id.localeCompare(b.id),
      )) {
        const row = await trx
          .selectFrom("meme_assets")
          .select("version")
          .where("id", "=", item.id)
          .where("deleted_at", "is", null)
          .forUpdate()
          .executeTakeFirst();
        if (!row) {
          results.push({ id: item.id, status: "missing" });
          continue;
        }
        if (row.version !== item.expectedVersion) {
          results.push({ id: item.id, status: "conflict" });
          continue;
        }
        const action = input.action;
        if (action.type === "move") {
          await trx
            .updateTable("meme_assets")
            .set({
              collection_joined_at: sql`CASE WHEN collection_id IS NOT DISTINCT FROM ${action.collectionId}::uuid THEN collection_joined_at WHEN ${action.collectionId}::uuid IS NULL THEN NULL ELSE now() END`,
              collection_id: action.collectionId,
              version: sql`version + 1`,
              updated_at: sql`now()`,
            })
            .where("id", "=", item.id)
            .execute();
        } else if (action.type === "enable") {
          await trx
            .updateTable("meme_assets")
            .set({
              enabled: action.enabled,
              version: sql`version + 1`,
              updated_at: sql`now()`,
            })
            .where("id", "=", item.id)
            .execute();
        } else {
          await trx
            .updateTable("meme_assets")
            .set({
              deleted_at: sql`now()`,
              enabled: false,
              version: sql`version + 1`,
              updated_at: sql`now()`,
            })
            .where("id", "=", item.id)
            .execute();
        }
        results.push({
          id: item.id,
          status: "succeeded",
          version: row.version + 1,
        });
      }
      return input.items.map((i) => results.find((r) => r.id === i.id)!);
    });
  }
}
