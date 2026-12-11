import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { publicTask, type TaskRow } from "./task-service.js";
import { nextScheduledTime } from "./task-schedule.js";

/**
 * Repairs scheduled tasks that the 0092 in-place edit regression revoked.
 *
 * Saving an edit of an active workflow demoted it to draft, which made the
 * deferred scheduled_tasks_revoke() trigger cancel every task bound to it with
 * reason task-configuration-changed, even though the edit was published right
 * after. A task qualifies only when that system revocation is still its latest
 * event and the workflow's live definition binds the chat again today, so
 * member/admin cancellations and genuine unbinds are never resurrected.
 * Missed occurrences are not backfilled: the task resumes at its next
 * occurrence after `now`, exactly like a member "resume".
 */
export interface RevokedTaskRepairItem {
  id: string;
  workflowId: string;
  chatId: string;
  summary: string | null;
  cancelledAt: string;
  action: "restore" | "skip";
  reason: "restorable" | "no-future-occurrence";
  nextScheduledAt: string | null;
}

export const revokedTaskRepairReason = "task-revocation-repaired";

const candidatesSql = `
SELECT t.*, ev.created_at AS cancelled_at
FROM scheduled_tasks t
JOIN LATERAL (
  SELECT e.event_type, e.actor_type, e.reason_code, e.created_at
  FROM scheduled_task_events e
  WHERE e.task_id = t.id
  ORDER BY e.created_at DESC, e.id DESC
  LIMIT 1
) ev ON TRUE
WHERE t.lifecycle = 'cancelled'
  AND ev.event_type = 'cancelled'
  AND ev.actor_type = 'system'
  AND ev.reason_code = 'task-configuration-changed'
  AND ev.created_at >= $1
  AND EXISTS (
    SELECT 1
    FROM chats c
    JOIN workflows w ON w.id = t.workflow_id
    JOIN bot_triggers b ON b.workflow_id = w.id
    WHERE c.id = t.chat_id
      AND c.enabled AND c.deleted_at IS NULL
      AND w.status = 'active' AND w.deleted_at IS NULL AND w.published_at IS NOT NULL
      AND b.enabled AND b.deleted_at IS NULL
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(w.definition->'nodes') n
        WHERE n->>'type' = 'message-trigger'
          AND n->'config'->'scheduled'->>'enabled' = 'true'
          AND (n->'config'->'scheduled'->'chatIds') ? c.provider_chat_id
      )
  )
ORDER BY t.workflow_id, t.created_at, t.id
FOR UPDATE OF t`;

/** Default lower bound: when the de-versioning migration was applied. */
export async function revocationRegressionStart(
  pool: Pool,
): Promise<Date | null> {
  const row = (
    await pool.query<{ applied_at: Date }>(
      "SELECT applied_at FROM schema_migrations WHERE name='0092_deversion_workflows.sql'",
    )
  ).rows[0];
  return row?.applied_at ?? null;
}

export async function repairRevokedTasks(
  pool: Pool,
  options: { since: Date; apply: boolean; now?: Date },
): Promise<RevokedTaskRepairItem[]> {
  const now = options.now ?? new Date();
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const { catchup_minutes: catchup } = (
      await db.query<{ catchup_minutes: number }>(
        "SELECT catchup_minutes FROM scheduled_task_settings WHERE id=1",
      )
    ).rows[0] ?? { catchup_minutes: 1 };
    const rows = (
      await db.query<TaskRow & { cancelled_at: Date }>(candidatesSql, [
        options.since,
      ])
    ).rows;
    const items: RevokedTaskRepairItem[] = [];
    for (const task of rows) {
      const next = nextScheduledTime(
        task.schedule,
        task.timezone,
        now,
        task.consumed_count,
      );
      items.push({
        id: task.id,
        workflowId: task.workflow_id,
        chatId: task.chat_id,
        summary: task.summary ?? null,
        cancelledAt: task.cancelled_at.toISOString(),
        action: next ? "restore" : "skip",
        reason: next ? "restorable" : "no-future-occurrence",
        nextScheduledAt: next?.toISOString() ?? null,
      });
      if (!next || !options.apply) continue;
      const restored = (
        await db.query<TaskRow>(
          `UPDATE scheduled_tasks SET lifecycle='active',status='pending',scheduled_at=$2,expires_at=$3,version=version+1,execution_version=execution_version+1,finished_at=NULL,resume_after=NULL,updated_at=now() WHERE id=$1 AND lifecycle='cancelled' RETURNING *`,
          [
            task.id,
            next,
            new Date(next.getTime() + Math.max(1, catchup) * 60000),
          ],
        )
      ).rows[0]!;
      await db.query(
        `INSERT INTO scheduled_task_events(id,task_id,event_type,actor_type,actor_id,from_version,to_version,change_data,reason_code) VALUES($1,$2,'resume','system','task-revocation-repair',$3,$4,$5::jsonb,$6)`,
        [
          randomUUID(),
          task.id,
          task.version,
          restored.version,
          JSON.stringify({
            before: publicTask(task),
            after: publicTask(restored),
          }),
          revokedTaskRepairReason,
        ],
      );
    }
    await db.query(options.apply ? "COMMIT" : "ROLLBACK");
    return items;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
