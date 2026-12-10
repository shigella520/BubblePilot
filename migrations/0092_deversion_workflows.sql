-- Phase 2B (Route X): De-version workflows into single in-place editable rows
-- with soft delete and immutable per-execution definition snapshots.

-- 0. Drop deferred constraint triggers before altering/backfilling workflows and bot_triggers
--    so PostgreSQL does not block subsequent ALTER TABLE statements with pending trigger events.
DROP TRIGGER IF EXISTS scheduled_binding_check ON workflows;
DROP TRIGGER IF EXISTS scheduled_revoke_workflow ON workflows;
DROP TRIGGER IF EXISTS scheduled_revoke_trigger ON bot_triggers;

-- 1. Move current definition and monotonic revision onto workflows directly.
ALTER TABLE workflows
  ADD COLUMN definition JSONB,
  ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  ADD COLUMN published_at TIMESTAMPTZ;

UPDATE workflows w
SET definition = COALESCE(pub.definition, latest.definition, '{}'::jsonb),
    revision = GREATEST(COALESCE(pub.version, 1), COALESCE(latest.version, 1)),
    published_at = COALESCE(pub.published_at, latest.published_at)
FROM (
  SELECT w2.id AS workflow_id, v.definition, v.version, v.published_at
  FROM workflows w2
  LEFT JOIN workflow_versions v ON v.id = w2.published_version_id
) pub
LEFT JOIN LATERAL (
  SELECT v2.definition, v2.version, v2.published_at
  FROM workflow_versions v2
  WHERE v2.workflow_id = pub.workflow_id
  ORDER BY v2.version DESC
  LIMIT 1
) latest ON TRUE
WHERE w.id = pub.workflow_id;

UPDATE workflows SET definition = '{}'::jsonb WHERE definition IS NULL;
ALTER TABLE workflows ALTER COLUMN definition SET NOT NULL;

-- 2. Repoint bot_triggers directly to workflows(id).
ALTER TABLE bot_triggers
  ADD COLUMN workflow_id UUID REFERENCES workflows (id) ON DELETE RESTRICT;

UPDATE bot_triggers t
SET workflow_id = v.workflow_id
FROM workflow_versions v
WHERE v.id = t.workflow_version_id;

ALTER TABLE bot_triggers ALTER COLUMN workflow_id SET NOT NULL;

-- 3. Snapshot workflow_id, workflow_revision, and definition_snapshot on workflow_executions.
ALTER TABLE workflow_executions
  ADD COLUMN workflow_id UUID REFERENCES workflows (id) ON DELETE RESTRICT,
  ADD COLUMN workflow_revision INTEGER NOT NULL DEFAULT 1 CHECK (workflow_revision > 0),
  ADD COLUMN definition_snapshot JSONB;

UPDATE workflow_executions e
SET workflow_id = v.workflow_id,
    workflow_revision = v.version,
    definition_snapshot = v.definition
FROM workflow_versions v
WHERE v.id = e.workflow_version_id;

ALTER TABLE workflow_executions
  ALTER COLUMN workflow_id SET NOT NULL,
  ALTER COLUMN definition_snapshot SET NOT NULL;

DO $$
DECLARE
  con_name TEXT;
BEGIN
  SELECT c.conname INTO con_name
  FROM pg_constraint c
  WHERE c.conrelid = 'workflow_executions'::regclass
    AND c.contype = 'u'
    AND pg_get_constraintdef(c.oid) LIKE '%workflow_version_id%';
  IF con_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE workflow_executions DROP CONSTRAINT %I', con_name);
  END IF;
END $$;

ALTER TABLE workflow_executions
  ADD CONSTRAINT workflow_executions_idempotency_key
  UNIQUE (provider, external_event_id, trigger_id, workflow_id, workflow_revision);

-- 4. Update message_bot_attributions to record workflow_revision instead of workflow_version_id.
ALTER TABLE message_bot_attributions
  ADD COLUMN workflow_revision INTEGER NOT NULL DEFAULT 1 CHECK (workflow_revision > 0);

UPDATE message_bot_attributions a
SET workflow_revision = v.version
FROM workflow_versions v
WHERE v.id = a.workflow_version_id;

-- 5. Repoint idle_attempts and idle_trigger_checks to workflow_id + workflow_revision.
ALTER TABLE idle_attempts
  ADD COLUMN workflow_id UUID REFERENCES workflows (id) ON DELETE RESTRICT,
  ADD COLUMN workflow_revision INTEGER NOT NULL DEFAULT 1 CHECK (workflow_revision > 0);

UPDATE idle_attempts a
SET workflow_id = v.workflow_id,
    workflow_revision = v.version
FROM workflow_versions v
WHERE v.id = a.workflow_version_id;

ALTER TABLE idle_attempts ALTER COLUMN workflow_id SET NOT NULL;

ALTER TABLE idle_trigger_checks
  ADD COLUMN workflow_id UUID REFERENCES workflows (id) ON DELETE RESTRICT,
  ADD COLUMN workflow_revision INTEGER NOT NULL DEFAULT 1 CHECK (workflow_revision > 0);

UPDATE idle_trigger_checks c
SET workflow_id = v.workflow_id,
    workflow_revision = v.version
FROM workflow_versions v
WHERE v.id = c.workflow_version_id;

ALTER TABLE idle_trigger_checks ALTER COLUMN workflow_id SET NOT NULL;

-- 6. Repoint scheduled_task_runs to workflow_id + workflow_revision.
ALTER TABLE scheduled_task_runs
  ADD COLUMN workflow_id UUID REFERENCES workflows (id) ON DELETE RESTRICT,
  ADD COLUMN workflow_revision INTEGER NOT NULL DEFAULT 1 CHECK (workflow_revision > 0);

UPDATE scheduled_task_runs r
SET workflow_id = v.workflow_id,
    workflow_revision = v.version
FROM workflow_versions v
WHERE v.id = r.workflow_version_id;

ALTER TABLE scheduled_task_runs ALTER COLUMN workflow_id SET NOT NULL;

-- 7. Simplify inbound_events reply_wake references onto reply_wake_workflow_id + reply_wake_workflow_revision.
ALTER TABLE inbound_events
  DROP CONSTRAINT IF EXISTS reply_wake_choice_consistent,
  ADD COLUMN reply_wake_workflow_revision INTEGER CHECK (reply_wake_workflow_revision > 0);

UPDATE inbound_events i
SET reply_wake_workflow_id = COALESCE(i.reply_wake_workflow_id, v.workflow_id),
    reply_wake_workflow_revision = v.version
FROM workflow_versions v
WHERE v.id = i.reply_wake_workflow_version_id;

ALTER TABLE inbound_events
  DROP COLUMN IF EXISTS reply_wake_workflow_version_id,
  ADD CONSTRAINT reply_wake_choice_consistent CHECK (
    (reply_wake_decision = 'reply' AND reply_wake_trigger_id IS NOT NULL AND reply_wake_workflow_id IS NOT NULL AND reply_wake_workflow_revision IS NOT NULL)
    OR (reply_wake_decision IS DISTINCT FROM 'reply' AND reply_wake_trigger_id IS NULL AND reply_wake_workflow_revision IS NULL)
  );

-- 8. Rewrite PostgreSQL triggers/functions to read workflows directly.
CREATE OR REPLACE FUNCTION bot_execution_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.retry_of_execution_id IS NOT NULL THEN
    SELECT bot_identity INTO NEW.bot_identity FROM workflow_executions WHERE id = NEW.retry_of_execution_id;
    RETURN NEW;
  END IF;
  SELECT jsonb_build_object('workflowId', NEW.workflow_id, 'nickname', i.nickname, 'version', COALESCE(i.version, 0))
  INTO NEW.bot_identity
  FROM (SELECT 1) x
  LEFT JOIN workflow_bot_identities i ON i.workflow_id = NEW.workflow_id;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION scheduled_tasks_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH invalid AS (
    UPDATE scheduled_tasks t
    SET lifecycle = 'cancelled',
        status = 'cancelled',
        version = version + 1,
        finished_at = now(),
        updated_at = now()
    WHERE t.lifecycle IN ('active', 'paused')
      AND NOT EXISTS (
        SELECT 1
        FROM chats c
        JOIN workflows w ON w.id = t.workflow_id
        JOIN bot_triggers b ON b.workflow_id = w.id
        WHERE c.id = t.chat_id
          AND c.enabled
          AND c.deleted_at IS NULL
          AND w.status = 'active'
          AND w.deleted_at IS NULL
          AND b.enabled
          AND b.deleted_at IS NULL
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements(w.definition->'nodes') n
            WHERE n->>'type' = 'message-trigger'
              AND n->'config'->'scheduled'->>'enabled' = 'true'
              AND (n->'config'->'scheduled'->'chatIds') ? c.provider_chat_id
          )
      )
    RETURNING id, version
  )
  INSERT INTO scheduled_task_events(id, task_id, event_type, actor_type, to_version, reason_code)
  SELECT gen_random_uuid(), id, 'cancelled', 'system', version, 'task-configuration-changed' FROM invalid;

  UPDATE scheduled_task_occurrences o
  SET status = 'cancelled', reason_code = 'task-configuration-changed', finished_at = now()
  FROM scheduled_tasks t
  WHERE o.task_id = t.id
    AND t.lifecycle = 'cancelled'
    AND o.status IN ('pending', 'running')
    AND NOT EXISTS (
      SELECT 1 FROM scheduled_task_runs r
      WHERE r.occurrence_id = o.id AND r.phase = 'sending' AND r.outcome IS NULL
    );

  UPDATE workflow_executions e
  SET status = 'skipped', completed_at = now(), error_code = 'TASK_CONFIGURATION_CHANGED'
  FROM scheduled_task_runs r
  JOIN scheduled_task_occurrences o ON o.id = r.occurrence_id
  WHERE r.execution_id = e.id
    AND o.status = 'cancelled'
    AND r.outcome IS NULL
    AND e.status IN ('created', 'running', 'retrying');

  UPDATE scheduled_task_runs r
  SET outcome = 'cancelled', reason_code = 'task-configuration-changed', phase = 'finished', finished_at = now()
  FROM scheduled_task_occurrences o
  WHERE o.id = r.occurrence_id
    AND o.status = 'cancelled'
    AND r.outcome IS NULL;

  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION scheduled_binding_unique() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('scheduled-task-bindings', 0));
  IF EXISTS (
    SELECT chat_id
    FROM (
      SELECT DISTINCT w.id AS workflow_id,
        jsonb_array_elements_text(n->'config'->'scheduled'->'chatIds') AS chat_id
      FROM workflows w,
      LATERAL jsonb_array_elements(w.definition->'nodes') n
      WHERE w.status = 'active'
        AND w.deleted_at IS NULL
        AND n->>'type' = 'message-trigger'
        AND n->'config'->'scheduled'->>'enabled' = 'true'
    ) bindings
    GROUP BY chat_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'TASK_CHAT_WORKFLOW_CONFLICT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- 9. Drop old workflow_version_id / published_version_id columns and retire workflow_versions table.
ALTER TABLE workflows
  DROP CONSTRAINT IF EXISTS workflows_published_version_fk,
  DROP COLUMN IF EXISTS published_version_id;

ALTER TABLE bot_triggers DROP COLUMN IF EXISTS workflow_version_id;
ALTER TABLE workflow_executions DROP COLUMN IF EXISTS workflow_version_id;
ALTER TABLE message_bot_attributions DROP COLUMN IF EXISTS workflow_version_id;
ALTER TABLE idle_attempts DROP COLUMN IF EXISTS workflow_version_id;
ALTER TABLE idle_trigger_checks DROP COLUMN IF EXISTS workflow_version_id;
ALTER TABLE scheduled_task_runs DROP COLUMN IF EXISTS workflow_version_id;

DROP TABLE workflow_versions;

CREATE CONSTRAINT TRIGGER scheduled_binding_check
  AFTER INSERT OR UPDATE ON workflows
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION scheduled_binding_unique();

CREATE CONSTRAINT TRIGGER scheduled_revoke_workflow
  AFTER UPDATE ON workflows
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.status IS DISTINCT FROM NEW.status
    OR OLD.revision IS DISTINCT FROM NEW.revision
    OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
  )
  EXECUTE FUNCTION scheduled_tasks_revoke();

CREATE CONSTRAINT TRIGGER scheduled_revoke_trigger
  AFTER UPDATE ON bot_triggers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.enabled IS DISTINCT FROM NEW.enabled
    OR OLD.workflow_id IS DISTINCT FROM NEW.workflow_id
    OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
  )
  EXECUTE FUNCTION scheduled_tasks_revoke();
