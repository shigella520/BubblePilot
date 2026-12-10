import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Pool } from "pg";

export const defaultDatabaseQueryTimeoutMs = 30_000;

let cachedMigrationNames: Promise<readonly string[]> | undefined;

async function expectedMigrationNames(): Promise<readonly string[]> {
  if (cachedMigrationNames === undefined) {
    const dir = resolve(process.cwd(), "migrations");
    cachedMigrationNames = readdir(dir)
      .then((entries) => entries.filter((name) => name.endsWith(".sql")).sort())
      .catch(() => []);
  }
  return cachedMigrationNames;
}

/**
 * Verifies that PostgreSQL is reachable and every migration in `migrations/`
 * has been recorded in `schema_migrations`.
 */
export async function areAllMigrationsApplied(pool: Pool): Promise<boolean> {
  try {
    const expected = await expectedMigrationNames();
    if (expected.length === 0) {
      await pool.query("SELECT 1");
      return true;
    }
    const result = await pool.query<{ applied: number }>(
      "SELECT COUNT(*)::int AS applied FROM schema_migrations WHERE name = ANY($1::text[])",
      [expected],
    );
    return result.rows[0]?.applied === expected.length;
  } catch {
    return false;
  }
}

export function createPostgresPool(
  databaseUrl: string,
  max: number,
  queryTimeoutMs = defaultDatabaseQueryTimeoutMs,
): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: queryTimeoutMs,
    query_timeout: queryTimeoutMs,
    statement_timeout: queryTimeoutMs,
  });
}
