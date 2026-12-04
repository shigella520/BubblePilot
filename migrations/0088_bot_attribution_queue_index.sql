-- Allow a follow-up attribution job to be queued when an outbound delivery
-- records provider_message_id while an earlier attribution job for the same
-- message is already running with a pre-confirmation snapshot. Still deduplicate
-- multiple queued jobs for the same message.
DROP INDEX IF EXISTS bot_attribution_message_pending;
CREATE UNIQUE INDEX bot_attribution_message_pending
  ON bot_attribution_jobs(message_id)
  WHERE status = 'queued' AND message_id IS NOT NULL;
