-- Unified capability authorization and workflow configuration consolidation
-- (doc/迭代需求-统一能力授权与工作流配置收敛.md).

CREATE TABLE IF NOT EXISTS workflow_interaction_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  capability TEXT NOT NULL
    CHECK (capability IN ('message', 'scheduled', 'role-memory', 'idle')),
  chat_scope TEXT NOT NULL
    CHECK (chat_scope IN ('all', 'chat')),
  chat_id UUID REFERENCES chats(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (chat_scope = 'all' AND chat_id IS NULL)
    OR (chat_scope = 'chat' AND chat_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS workflow_interaction_policies_scope_unique
  ON workflow_interaction_policies (
    workflow_id,
    capability,
    chat_scope,
    COALESCE(chat_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX IF NOT EXISTS workflow_interaction_policies_lookup_idx
  ON workflow_interaction_policies (workflow_id, capability, enabled);

-- Move web search source display style from per-node config to global settings.
ALTER TABLE ai_web_search_settings
  ADD COLUMN IF NOT EXISTS source_display TEXT NOT NULL DEFAULT 'full'
    CHECK (source_display IN ('full', 'compact', 'hidden'));

-- Backfill 1: Message response scope (`message`) from existing triggers/workflows.
-- Empty chatIds -> default all enabled=TRUE; non-empty chatIds -> default all enabled=FALSE + per-chat overrides.
INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT
  w.id,
  'message',
  'all',
  NULL,
  (jsonb_array_length(COALESCE(t.conditions->'chatIds', '[]'::jsonb)) = 0),
  '{}'::jsonb
FROM workflows w
JOIN bot_triggers t ON t.workflow_id = w.id AND t.deleted_at IS NULL
WHERE w.deleted_at IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT DISTINCT
  w.id,
  'message',
  'chat',
  c.id,
  TRUE,
  '{}'::jsonb
FROM workflows w
JOIN bot_triggers t ON t.workflow_id = w.id AND t.deleted_at IS NULL
CROSS JOIN LATERAL jsonb_array_elements_text(
  COALESCE(t.conditions->'chatIds', '[]'::jsonb)
) AS cid(provider_chat_id)
JOIN chats c ON c.provider_chat_id = cid.provider_chat_id AND c.deleted_at IS NULL
WHERE w.deleted_at IS NULL
  AND jsonb_array_length(COALESCE(t.conditions->'chatIds', '[]'::jsonb)) > 0
ON CONFLICT DO NOTHING;

-- Backfill 2: Scheduled reminder scope (`scheduled`) from existing message-trigger config.
INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT
  w.id,
  'scheduled',
  'all',
  NULL,
  FALSE,
  jsonb_build_object(
    'timeZone', COALESCE(NULLIF(n->'config'->'scheduled'->>'timeZone', ''), 'Asia/Shanghai'),
    'memberPendingLimit', COALESCE((n->'config'->'scheduled'->>'memberPendingLimit')::int, 20)
  )
FROM workflows w
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(w.definition->'nodes') = 'array' THEN w.definition->'nodes' ELSE '[]'::jsonb END
) AS n
WHERE w.deleted_at IS NULL
  AND n->>'type' = 'message-trigger'
  AND n->'config'->'scheduled'->>'enabled' = 'true'
ON CONFLICT DO NOTHING;

INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT DISTINCT
  w.id,
  'scheduled',
  'chat',
  c.id,
  TRUE,
  '{}'::jsonb
FROM workflows w
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(w.definition->'nodes') = 'array' THEN w.definition->'nodes' ELSE '[]'::jsonb END
) AS n
CROSS JOIN LATERAL jsonb_array_elements_text(
  COALESCE(n->'config'->'scheduled'->'chatIds', '[]'::jsonb)
) AS cid(provider_chat_id)
JOIN chats c ON c.provider_chat_id = cid.provider_chat_id AND c.deleted_at IS NULL
WHERE w.deleted_at IS NULL
  AND n->>'type' = 'message-trigger'
  AND n->'config'->'scheduled'->>'enabled' = 'true'
ON CONFLICT DO NOTHING;

-- Backfill 3: Idle conversation scope (`idle`) from existing message-trigger config.
INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT
  w.id,
  'idle',
  'all',
  NULL,
  FALSE,
  (n->'config'->'idle') - 'enabled' - 'chatIds'
FROM workflows w
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(w.definition->'nodes') = 'array' THEN w.definition->'nodes' ELSE '[]'::jsonb END
) AS n
WHERE w.deleted_at IS NULL
  AND n->>'type' = 'message-trigger'
  AND n->'config'->'idle'->>'enabled' = 'true'
ON CONFLICT DO NOTHING;

INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT DISTINCT
  w.id,
  'idle',
  'chat',
  c.id,
  TRUE,
  '{}'::jsonb
FROM workflows w
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(w.definition->'nodes') = 'array' THEN w.definition->'nodes' ELSE '[]'::jsonb END
) AS n
CROSS JOIN LATERAL jsonb_array_elements_text(
  COALESCE(n->'config'->'idle'->'chatIds', '[]'::jsonb)
) AS cid(provider_chat_id)
JOIN chats c ON c.provider_chat_id = cid.provider_chat_id AND c.deleted_at IS NULL
WHERE w.deleted_at IS NULL
  AND n->>'type' = 'message-trigger'
  AND n->'config'->'idle'->>'enabled' = 'true'
ON CONFLICT DO NOTHING;

-- Backfill 4: Role structured memory scope (`role-memory`) from role_memory_settings.authorized_chat_ids.
INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT
  s.workflow_id,
  'role-memory',
  'all',
  NULL,
  FALSE,
  '{}'::jsonb
FROM role_memory_settings s
JOIN workflows w ON w.id = s.workflow_id AND w.deleted_at IS NULL
WHERE s.enabled = TRUE
ON CONFLICT DO NOTHING;

INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT DISTINCT
  s.workflow_id,
  'role-memory',
  'chat',
  c.id,
  TRUE,
  '{}'::jsonb
FROM role_memory_settings s
JOIN workflows w ON w.id = s.workflow_id AND w.deleted_at IS NULL
CROSS JOIN LATERAL unnest(COALESCE(s.authorized_chat_ids, ARRAY[]::uuid[])) AS cid(chat_id)
JOIN chats c ON c.id = cid.chat_id AND c.deleted_at IS NULL
WHERE s.enabled = TRUE
ON CONFLICT DO NOTHING;

-- Update scheduled_tasks_revoke() to honor workflow_interaction_policies first
-- (falling back to legacy workflow JSON only when no `scheduled` policy exists yet).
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

DROP TRIGGER IF EXISTS scheduled_revoke_interaction_policy ON workflow_interaction_policies;
CREATE CONSTRAINT TRIGGER scheduled_revoke_interaction_policy
  AFTER INSERT OR UPDATE OR DELETE ON workflow_interaction_policies
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION scheduled_tasks_revoke();
