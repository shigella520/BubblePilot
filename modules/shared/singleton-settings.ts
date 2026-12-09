import type { Pool, QueryResultRow } from "pg";

import { createPostgresPool } from "./postgres-pool.js";

export type SettingsSaveResult<TRecord> =
  { status: "ok"; value: TRecord } | { status: "conflict" };

export interface SingletonSettingsRepository<
  TRecord,
  TUpdate extends { expectedVersion: number },
> {
  find(): Promise<TRecord | null>;
  save(input: TUpdate): Promise<SettingsSaveResult<TRecord>>;
  isReady(): Promise<boolean>;
  close?(): Promise<void>;
}

export interface PostgresSingletonSettingsSpec<
  TRecord,
  TUpdate extends { expectedVersion: number },
  TRow extends QueryResultRow,
> {
  readonly table: string;
  readonly columns: readonly string[];
  readonly poolMax?: number;
  readonly requiredMigration?: string;
  readonly insertValueExpr?: (column: string, placeholder: string) => string;
  readonly updateValueExpr?: (column: string, placeholder: string) => string;
  toValues(input: TUpdate): readonly unknown[];
  fromRow(row: TRow): TRecord;
}

/**
 * Shared PostgreSQL optimistic-lock repository for `id = 1` singleton settings tables.
 */
export class PostgresSingletonSettingsRepository<
  TRecord,
  TUpdate extends { expectedVersion: number },
  TRow extends QueryResultRow,
> implements SingletonSettingsRepository<TRecord, TUpdate> {
  private readonly pool: Pool;
  private readonly selectSql: string;
  private readonly insertSql: string;
  private readonly updateSql: string;
  private readonly readySql: string;

  constructor(
    databaseUrl: string,
    private readonly spec: PostgresSingletonSettingsSpec<
      TRecord,
      TUpdate,
      TRow
    >,
    queryTimeoutMs?: number,
  ) {
    this.pool = createPostgresPool(
      databaseUrl,
      spec.poolMax ?? 3,
      queryTimeoutMs,
    );
    const returning = [...spec.columns, "version", "updated_at"].join(", ");
    const insertCols = ["id", ...spec.columns].join(", ");
    const insertPlaceholders = [
      "1",
      ...spec.columns.map((col, idx) =>
        spec.insertValueExpr
          ? spec.insertValueExpr(col, `$${idx + 1}`)
          : `$${idx + 1}`,
      ),
    ].join(", ");
    const updateAssignments = [
      ...spec.columns.map((col, idx) => {
        const expr = spec.updateValueExpr
          ? spec.updateValueExpr(col, `$${idx + 1}`)
          : `$${idx + 1}`;
        return `${col} = ${expr}`;
      }),
      "version = version + 1",
      "updated_at = NOW()",
    ].join(", ");
    const versionPlaceholder = `$${spec.columns.length + 1}`;

    this.selectSql = `SELECT ${returning} FROM ${spec.table} WHERE id = 1`;
    this.insertSql = `INSERT INTO ${spec.table} (${insertCols}) VALUES (${insertPlaceholders}) ON CONFLICT (id) DO NOTHING RETURNING ${returning}`;
    this.updateSql = `UPDATE ${spec.table} SET ${updateAssignments} WHERE id = 1 AND version = ${versionPlaceholder} RETURNING ${returning}`;
    this.readySql = spec.requiredMigration
      ? `SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE name = $1) AS present`
      : `SELECT 1 FROM ${spec.table} LIMIT 1`;
  }

  async find(): Promise<TRecord | null> {
    const result = await this.pool.query<TRow>(this.selectSql);
    const row = result.rows[0];
    return row === undefined ? null : this.spec.fromRow(row);
  }

  async save(input: TUpdate): Promise<SettingsSaveResult<TRecord>> {
    const values = [...this.spec.toValues(input)];
    const result =
      input.expectedVersion === 0
        ? await this.pool.query<TRow>(this.insertSql, values)
        : await this.pool.query<TRow>(this.updateSql, [
            ...values,
            input.expectedVersion,
          ]);
    const row = result.rows[0];
    return row === undefined
      ? { status: "conflict" }
      : { status: "ok", value: this.spec.fromRow(row) };
  }

  async isReady(): Promise<boolean> {
    try {
      if (this.spec.requiredMigration) {
        const result = await this.pool.query<{ present: boolean }>(
          this.readySql,
          [this.spec.requiredMigration],
        );
        return result.rows[0]?.present === true;
      }
      await this.pool.query(this.readySql);
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export type SingletonSettingsView<TRuntime> = TRuntime & {
  source: "defaults" | "database";
  version: number;
  updatedAt: string | null;
};

/**
 * Shared service base for singleton settings backed by defaults + DB override.
 */
export class SingletonSettingsService<
  TRuntime extends object,
  TUpdate extends { expectedVersion: number },
  TRecord extends TRuntime & { version: number; updatedAt: string | null },
> {
  constructor(
    readonly repository: SingletonSettingsRepository<TRecord, TUpdate>,
    protected readonly fallback: TRuntime,
    private readonly parseUpdate?: (input: TUpdate) => TUpdate,
    private readonly extractRuntime?: (record: TRecord) => TRuntime,
  ) {}

  async view(): Promise<SingletonSettingsView<TRuntime>> {
    const stored = await this.repository.find();
    return stored === null
      ? {
          ...this.fallback,
          source: "defaults",
          version: 0,
          updatedAt: null,
        }
      : { ...stored, source: "database" };
  }

  async resolve(): Promise<TRuntime> {
    const stored = await this.repository.find();
    if (stored === null) return this.fallback;
    return this.extractRuntime ? this.extractRuntime(stored) : stored;
  }

  async update(
    input: TUpdate,
  ): Promise<
    | { status: "ok"; value: SingletonSettingsView<TRuntime> }
    | { status: "conflict" }
  > {
    const validated = this.parseUpdate ? this.parseUpdate(input) : input;
    const result = await this.repository.save(validated);
    return result.status === "conflict"
      ? result
      : { status: "ok", value: { ...result.value, source: "database" } };
  }
}
