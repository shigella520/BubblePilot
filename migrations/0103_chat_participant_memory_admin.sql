ALTER TABLE chat_participant_identities
  ADD COLUMN IF NOT EXISTS memory_admin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE chat_participant_identities
  DROP CONSTRAINT IF EXISTS chat_participant_identities_check;

ALTER TABLE chat_participant_identities
  DROP CONSTRAINT IF EXISTS chat_participant_identities_non_empty_check;

ALTER TABLE chat_participant_identities
  ADD CONSTRAINT chat_participant_identities_non_empty_check
    CHECK (real_name IS NOT NULL OR nickname IS NOT NULL OR memory_admin = TRUE);
