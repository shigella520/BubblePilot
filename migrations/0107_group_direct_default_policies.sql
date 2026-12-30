-- 0107: Support independent group / direct chat default policies in both
-- Model 2 (workflow_interaction_policies) and Model 3 (plugin_authorizations).
-- Precedence: chat (explicit override) > group / direct (chat-type default) > all (global fallback).

DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'workflow_interaction_policies'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) LIKE '%chat_scope%'
      )
  LOOP
    EXECUTE format(
      'ALTER TABLE workflow_interaction_policies DROP CONSTRAINT %I',
      rec.conname
    );
  END LOOP;
END $$;

ALTER TABLE workflow_interaction_policies
  ADD CONSTRAINT workflow_interaction_policies_chat_scope_check
    CHECK (chat_scope IN ('all', 'group', 'direct', 'chat')),
  ADD CONSTRAINT workflow_interaction_policies_scope_chat_id_check
    CHECK (
      (chat_scope IN ('all', 'group', 'direct') AND chat_id IS NULL)
      OR (chat_scope = 'chat' AND chat_id IS NOT NULL)
    );

DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'plugin_authorizations'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) LIKE '%chat_scope%'
      )
  LOOP
    EXECUTE format(
      'ALTER TABLE plugin_authorizations DROP CONSTRAINT %I',
      rec.conname
    );
  END LOOP;
END $$;

ALTER TABLE plugin_authorizations
  ADD CONSTRAINT plugin_authorizations_chat_scope_check
    CHECK (chat_scope IN ('all', 'group', 'direct', 'chat')),
  ADD CONSTRAINT plugin_authorizations_scope_chat_id_check
    CHECK (
      (chat_scope IN ('all', 'group', 'direct') AND chat_id IS NULL)
      OR (chat_scope = 'chat' AND chat_id IS NOT NULL)
    );

-- Update scheduled_tasks_revoke() so revoking a group/direct default or chat override
-- immediately cancels affected pending scheduled tasks.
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
          AND (
            CASE
              WHEN EXISTS (
                SELECT 1
                FROM workflow_interaction_policies p
                WHERE p.workflow_id = w.id AND p.capability = 'scheduled'
              ) THEN COALESCE(
                (
                  SELECT p.enabled
                  FROM workflow_interaction_policies p
                  WHERE p.workflow_id = w.id
                    AND p.capability = 'scheduled'
                    AND p.chat_scope = 'chat'
                    AND p.chat_id = c.id
                  LIMIT 1
                ),
                (
                  SELECT p.enabled
                  FROM workflow_interaction_policies p
                  WHERE p.workflow_id = w.id
                    AND p.capability = 'scheduled'
                    AND p.chat_scope = c.type
                    AND c.type IN ('group', 'direct')
                  LIMIT 1
                ),
                (
                  SELECT p.enabled
                  FROM workflow_interaction_policies p
                  WHERE p.workflow_id = w.id
                    AND p.capability = 'scheduled'
                    AND p.chat_scope = 'all'
                  LIMIT 1
                ),
                FALSE
              )
              ELSE EXISTS (
                SELECT 1
                FROM jsonb_array_elements(w.definition->'nodes') n
                WHERE n->>'type' = 'message-trigger'
                  AND n->'config'->'scheduled'->>'enabled' = 'true'
                  AND (n->'config'->'scheduled'->'chatIds') ? c.provider_chat_id
              )
            END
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
