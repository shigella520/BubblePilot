import { parseArgs } from "node:util";
import { Pool } from "pg";
import {
  repairRevokedTasks,
  revocationRegressionStart,
} from "../modules/scheduled-tasks/index.js";

// Restores scheduled tasks cancelled by the 0092 in-place workflow edit
// regression. Dry run by default; pass --apply to commit.
const { values } = parseArgs({
  options: {
    since: { type: "string" },
    apply: { type: "boolean", default: false },
  },
});
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");
const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const since = values.since
    ? new Date(values.since)
    : await revocationRegressionStart(pool);
  if (since === null || Number.isNaN(since.getTime()))
    throw new Error(
      "Migration 0092 has not been applied; pass --since <ISO timestamp> explicitly.",
    );
  const items = await repairRevokedTasks(pool, {
    since,
    apply: values.apply,
  });
  // Task content and request snapshots are sensitive; print identifiers only.
  for (const item of items)
    process.stdout.write(
      `${item.action}\t${item.id}\tworkflow=${item.workflowId}\tcancelled=${item.cancelledAt}\tnext=${item.nextScheduledAt ?? "-"}\t${item.reason}\n`,
    );
  const restorable = items.filter((item) => item.action === "restore").length;
  process.stdout.write(
    `${values.apply ? "Restored" : "Would restore"} ${restorable} of ${items.length} revoked task(s) since ${since.toISOString()}.${values.apply ? "" : " Re-run with --apply to commit."}\n`,
  );
} finally {
  await pool.end();
}
