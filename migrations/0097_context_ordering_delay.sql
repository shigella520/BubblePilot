-- Out-of-order delivery grace period for message executions.
-- BlueBubbles delivers webhooks asynchronously, so a message sent just before
-- the trigger (for example an image before its caption) can be archived
-- shortly after it. Before freezing the history boundary, load-context waits
-- until the trigger message has been archived for at least this many
-- milliseconds. 0 disables the wait. Idle and scheduled runs never wait.
ALTER TABLE conversation_context_settings
  ADD COLUMN ordering_delay_ms INTEGER NOT NULL DEFAULT 1000
    CHECK (ordering_delay_ms BETWEEN 0 AND 5000);
