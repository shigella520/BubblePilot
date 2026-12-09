import { Kysely, PostgresDialect, sql, type RawBuilder } from "kysely";
import type { Pool } from "pg";

import type { Database } from "./database-schema.generated.js";

export type { Database } from "./database-schema.generated.js";

/**
 * Create a lightweight, zero-overhead Kysely instance backed by an existing `pg.Pool`.
 * Compiles directly to single parameterized SQL statements with compile-time schema verification (INV-08).
 */
export function createKysely(pool: Pool): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  });
}

/**
 * Parameterized PostgreSQL tuple keyset predicate `(tsColumn, idColumn) < (timestamp, id)`.
 */
export function beforeKeysetCursor(
  tsColumn: string,
  idColumn: string,
  cursor: { readonly timestamp: Date; readonly id: string },
): RawBuilder<boolean> {
  return sql<boolean>`(${sql.ref(tsColumn)}, ${sql.ref(idColumn)}) < (${cursor.timestamp.toISOString()}::timestamptz, ${cursor.id}::uuid)`;
}
