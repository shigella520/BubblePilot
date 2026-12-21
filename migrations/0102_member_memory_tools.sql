-- A version carries ownership only for exact, unchanged personal entries.
-- Keep the request key independent of archive retention and execution retries.
ALTER TABLE role_memory_document_versions
  DROP CONSTRAINT role_memory_document_versions_source_check,
  ADD CONSTRAINT role_memory_document_versions_source_check
    CHECK (source IN ('reflection', 'manual', 'rollback', 'clear', 'member')),
  ADD COLUMN member_entries JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(member_entries) = 'object'),
  ADD COLUMN member_request_id UUID,
  ADD COLUMN member_request_hash TEXT,
  ADD COLUMN removed_entry_hash TEXT,
  ADD CONSTRAINT role_memory_member_request_check CHECK (
    (source = 'member' AND member_request_id IS NOT NULL AND member_request_hash IS NOT NULL)
    OR (source <> 'member' AND member_request_id IS NULL AND member_request_hash IS NULL
        AND removed_entry_hash IS NULL)
  );

CREATE UNIQUE INDEX role_memory_member_request_idx
  ON role_memory_document_versions (document_id, member_request_id)
  WHERE member_request_id IS NOT NULL;
