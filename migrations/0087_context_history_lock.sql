-- Serialize with message index allocation without blocking foreign-key checks.
-- Image summary jobs lock their message before inserting a lease referencing chats.
-- FOR UPDATE here creates chat -> message / message -> chat lock inversion when
-- persisting the execution boundary checks its source-message foreign key.
-- NO KEY UPDATE still excludes chat updates/deletion and other freezes, but is
-- compatible with the KEY SHARE lock acquired by the lease foreign key.
CREATE OR REPLACE FUNCTION freeze_execution_history(execution UUID) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE boundary JSONB; chat UUID; upper_bound BIGINT; trigger_row public.messages%ROWTYPE;
BEGIN
  SELECT e.history_boundary,m.chat_id INTO boundary,chat
    FROM public.workflow_executions e JOIN public.messages m ON m.id=e.source_message_id
    WHERE e.id=execution;
  IF boundary IS NULL OR boundary ? 'upperIndex' THEN RETURN boundary; END IF;
  SELECT next_message_index INTO upper_bound FROM public.chats
    WHERE id=chat AND enabled AND deleted_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'History chat unavailable'; END IF;
  SELECT history_boundary INTO boundary FROM public.workflow_executions WHERE id=execution FOR UPDATE;
  IF boundary ? 'upperIndex' THEN RETURN boundary; END IF;
  SELECT m.* INTO trigger_row FROM public.messages m JOIN public.workflow_executions e ON e.source_message_id=m.id
    WHERE e.id=execution AND m.content_redacted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'History trigger unavailable'; END IF;
  boundary := jsonb_build_object('contract','sent-time-v1','upperIndex',upper_bound::text,
    'triggerIndex',trigger_row.message_index::text,
    'beforeSentAt',to_char(trigger_row.sent_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  UPDATE public.workflow_executions SET history_boundary=boundary WHERE id=execution;
  RETURN boundary;
END $$;

