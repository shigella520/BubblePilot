-- Phase 3: Unify scheduled-task-v2 events, explicit trigger-mode flags on bot_triggers,
-- and clean up scheduled-task-v1 references in execution_history_allows().

-- 1. Backfill historical scheduled-task-v1 execution trigger events to scheduled-task-v2.
UPDATE workflow_executions
SET trigger_event = jsonb_set(
  trigger_event,
  '{schemaVersion}',
  '"scheduled-task-v2"'::jsonb
)
WHERE trigger_event ->> 'schemaVersion' = 'scheduled-task-v1';

-- 2. Add explicit trigger-mode flags on bot_triggers so message / idle / scheduled
--    modes are first-class columns instead of overloading enabled + re-parsing JSONB.
ALTER TABLE bot_triggers
  ADD COLUMN message_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN idle_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN scheduled_enabled BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE bot_triggers t
SET message_enabled = COALESCE(
      (SELECT (n -> 'config' ->> 'enabled')::boolean
       FROM jsonb_array_elements(w.definition -> 'nodes') n
       WHERE n ->> 'type' = 'message-trigger'
       LIMIT 1),
      TRUE
    ),
    idle_enabled = COALESCE(
      (SELECT COALESCE((n -> 'config' -> 'idle' ->> 'enabled')::boolean, FALSE)
       FROM jsonb_array_elements(w.definition -> 'nodes') n
       WHERE n ->> 'type' = 'message-trigger'
       LIMIT 1),
      FALSE
    ),
    scheduled_enabled = COALESCE(
      (SELECT COALESCE((n -> 'config' -> 'scheduled' ->> 'enabled')::boolean, FALSE)
       FROM jsonb_array_elements(w.definition -> 'nodes') n
       WHERE n ->> 'type' = 'message-trigger'
       LIMIT 1),
      FALSE
    )
FROM workflows w
WHERE w.id = t.workflow_id;

-- 3. Remove scheduled-task-v1 from execution_history_allows() now that all rows are v2.
CREATE OR REPLACE FUNCTION execution_history_allows(
  execution UUID,
  message UUID,
  include_current BOOLEAN DEFAULT false
)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN execution IS NULL THEN true ELSE EXISTS(
    SELECT 1 FROM public.workflow_executions e
    JOIN public.messages m ON m.id=message
    LEFT JOIN public.messages t ON t.id=e.source_message_id
    WHERE e.id=execution AND (
      (t.id IS NOT NULL AND t.chat_id=m.chat_id AND t.provider=m.provider AND (
        (include_current AND m.id=t.id) OR
        CASE WHEN e.history_boundary ? 'upperIndex' THEN
          m.message_index < (e.history_boundary->>'upperIndex')::bigint
          AND (m.sent_at,m.message_index) < ((e.history_boundary->>'beforeSentAt')::timestamptz,(e.history_boundary->>'triggerIndex')::bigint)
        ELSE m.message_index<t.message_index END))
      OR (t.id IS NULL AND e.target_chat_id=m.chat_id
        AND e.trigger_event->>'schemaVersion' IN ('chat-idle-v1','scheduled-task-v2')
        AND m.message_index<(COALESCE(e.trigger_event->'idle'->>'upperMessageIndex',e.trigger_event->'scheduled'->>'upperMessageIndex'))::bigint)
    )
  ) END
$$;
