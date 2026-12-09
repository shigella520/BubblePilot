import { sql, type Kysely } from "kysely";
import type { Pool } from "pg";
import { z } from "zod";
import { ApplicationError } from "../shared/errors.js";
import { createKysely, type Database } from "../shared/kysely.js";

export const minExecutionDetailDays = 7;
export const maxExecutionDetailDays = 3650;
export const defaultExecutionDetailDays = 90;

export const dataRetentionUpdateSchema = z
  .object({
    executionDetailDays: z
      .number()
      .int()
      .min(minExecutionDetailDays)
      .max(maxExecutionDetailDays),
    expectedVersion: z.number().int().min(1),
  })
  .strict();

export interface DataRetentionView {
  executionDetailDays: number;
  version: number;
  updatedAt: string | null;
}

/** Retention of execution details, enforced by DataHousekeeping. */
export class DataRetentionSettingsRepository {
  private readonly db: Kysely<Database>;

  constructor(pool: Pool) {
    this.db = createKysely(pool);
  }

  async view(): Promise<DataRetentionView> {
    const row = await this.db
      .selectFrom("data_retention_settings")
      .select(["execution_detail_days", "version", "updated_at"])
      .where("id", "=", 1)
      .executeTakeFirst();
    return {
      executionDetailDays:
        row?.execution_detail_days ?? defaultExecutionDetailDays,
      version: row?.version ?? 0,
      updatedAt: row?.updated_at.toISOString() ?? null,
    };
  }

  async update(input: unknown): Promise<DataRetentionView> {
    const body = dataRetentionUpdateSchema.parse(input);
    // The migration creates the single row, so a save always updates it.
    const updated = await this.db
      .updateTable("data_retention_settings")
      .set({
        execution_detail_days: body.executionDetailDays,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", 1)
      .where("version", "=", body.expectedVersion)
      .executeTakeFirst();
    if (!updated.numUpdatedRows)
      throw new ApplicationError(
        "DATA_RETENTION_VERSION_CONFLICT",
        "Refresh data retention settings before saving.",
        409,
      );
    return this.view();
  }
}
