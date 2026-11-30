-- Webhook responds after archiving; automation runs in the background and is
-- re-dispatched by a sweeper (doc/迭代需求-聊天并行编排.md §2.1).

-- Message envelope and context snapshot needed to re-dispatch an event that
-- is still awaiting evaluation. Cleared once the outcome is recorded or the
-- event expires, so no lasting copy of message content stays here.
ALTER TABLE inbound_events ADD COLUMN IF NOT EXISTS automation_payload JSONB;

ALTER TABLE inbound_events DROP CONSTRAINT IF EXISTS inbound_events_automation_outcome_check;
ALTER TABLE inbound_events ADD CONSTRAINT inbound_events_automation_outcome_check CHECK (
  automation_outcome IN (
    'unsupported-event',
    'chat-not-monitored',
    'evaluation-pending',
    'evaluation-expired',
    'not-evaluated',
    'no-active-triggers',
    'no-trigger-match',
    'matched'
  )
);

-- The sweeper reads only the (normally empty) pending set.
CREATE INDEX IF NOT EXISTS inbound_events_evaluation_pending_idx
  ON inbound_events (received_at)
  WHERE automation_outcome = 'evaluation-pending';

-- Events left pending by earlier restarts are too old to answer now.
UPDATE inbound_events
SET automation_outcome = 'evaluation-expired', automation_payload = NULL
WHERE automation_outcome = 'evaluation-pending'
  AND received_at < now() - interval '5 minutes';
