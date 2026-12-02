-- Message reconciliation with BlueBubbles (doc/迭代需求-消息补录对账.md).

-- Highest BlueBubbles message ROWID already reconciled, per gateway.
CREATE TABLE IF NOT EXISTS message_reconcile_cursors (
  provider TEXT PRIMARY KEY,
  last_rowid BIGINT NOT NULL CHECK (last_rowid >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Where an inbound event came from: the webhook or the reconciler.
ALTER TABLE inbound_events
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'webhook'
  CHECK (source IN ('webhook', 'reconcile'));

-- Reconciled messages sent more than 10 minutes ago are archived only.
ALTER TABLE inbound_events DROP CONSTRAINT IF EXISTS inbound_events_automation_outcome_check;
ALTER TABLE inbound_events ADD CONSTRAINT inbound_events_automation_outcome_check CHECK (
  automation_outcome IN (
    'unsupported-event',
    'chat-not-monitored',
    'evaluation-pending',
    'evaluation-expired',
    'reconciled-late',
    'not-evaluated',
    'no-active-triggers',
    'no-trigger-match',
    'matched'
  )
);

-- Dashboard filter and 24-hour counts of reconciled events.
CREATE INDEX IF NOT EXISTS inbound_events_reconcile_received_idx
  ON inbound_events (received_at DESC, id DESC)
  WHERE source = 'reconcile';
