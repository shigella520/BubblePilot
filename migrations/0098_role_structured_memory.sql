-- Role structured memory and idle/daily reflection
-- (doc/迭代需求-角色结构化记忆与闲置反思.md).
--
-- PostgreSQL is the sole authoritative store for role memory settings,
-- bounded Markdown documents (BOT_MEMORY / CHAT_MEMORY), immutable version
-- history, and background reflection jobs. No host filesystem .md files are
-- used. The slot_type column reserves future extension to fine-grained KV
-- entries without altering the isolation model.

ALTER TABLE ai_provider_attempts
  DROP CONSTRAINT IF EXISTS ai_provider_attempts_purpose_check;
ALTER TABLE ai_provider_attempts
  ADD CONSTRAINT ai_provider_attempts_purpose_check
  CHECK (
    purpose IN (
      'workflow-reply',
      'context-summary',
      'image-summary',
      'meme-summary',
      'memory-reflection'
    )
  );

ALTER TABLE ai_provider_attempts
  DROP CONSTRAINT IF EXISTS ai_provider_attempts_owner_check;
ALTER TABLE ai_provider_attempts
  ADD CONSTRAINT ai_provider_attempts_owner_check
  CHECK (
    (
      purpose IN (
        'context-summary',
        'image-summary',
        'meme-summary',
        'memory-reflection'
      )
      AND execution_id IS NULL
      AND background_operation_id IS NOT NULL
    )
    OR (
      purpose = 'workflow-reply'
      AND execution_id IS NOT NULL
      AND background_operation_id IS NULL
    )
  );

ALTER TABLE ai_route_traces
  DROP CONSTRAINT IF EXISTS ai_route_traces_purpose_check;
ALTER TABLE ai_route_traces
  ADD CONSTRAINT ai_route_traces_purpose_check
  CHECK (
    purpose IN (
      'workflow-reply',
      'context-summary',
      'image-summary',
      'meme-summary',
      'memory-reflection'
    )
  );

ALTER TABLE ai_route_traces
  DROP CONSTRAINT IF EXISTS ai_route_traces_owner_check;
ALTER TABLE ai_route_traces
  ADD CONSTRAINT ai_route_traces_owner_check
  CHECK (
    (
      purpose IN (
        'context-summary',
        'image-summary',
        'meme-summary',
        'memory-reflection'
      )
      AND execution_id IS NULL
      AND background_operation_id IS NOT NULL
    )
    OR (
      purpose = 'workflow-reply'
      AND execution_id IS NOT NULL
      AND background_operation_id IS NULL
    )
  );

CREATE TABLE role_memory_settings (
  workflow_id UUID PRIMARY KEY REFERENCES workflows (id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  reflection_route_id UUID REFERENCES ai_provider_routes (id) ON DELETE SET NULL,
  bot_memory_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  chat_memory_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  idle_threshold_minutes INTEGER NOT NULL DEFAULT 60
    CHECK (idle_threshold_minutes BETWEEN 15 AND 720),
  min_delta_messages INTEGER NOT NULL DEFAULT 10
    CHECK (min_delta_messages BETWEEN 3 AND 100),
  max_batch_messages INTEGER NOT NULL DEFAULT 200
    CHECK (max_batch_messages BETWEEN 50 AND 500),
  chat_max_chars INTEGER NOT NULL DEFAULT 1500
    CHECK (chat_max_chars BETWEEN 500 AND 3000),
  bot_max_chars INTEGER NOT NULL DEFAULT 800
    CHECK (bot_max_chars BETWEEN 300 AND 1500),
  daily_bot_reflection_hour SMALLINT NOT NULL DEFAULT 4
    CHECK (daily_bot_reflection_hour BETWEEN 0 AND 23),
  authorized_chat_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE role_memory_documents (
  id UUID PRIMARY KEY,
  workflow_id UUID NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('bot', 'chat')),
  chat_id UUID REFERENCES chats (id) ON DELETE CASCADE,
  slot_type TEXT NOT NULL DEFAULT 'markdown_block'
    CHECK (slot_type IN ('markdown_block', 'kv_entry')),
  slot_key TEXT NOT NULL CHECK (LENGTH(slot_key) BETWEEN 1 AND 120),
  active_version_id UUID,
  active_version_number INTEGER NOT NULL DEFAULT 0 CHECK (active_version_number >= 0),
  content_markdown TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL DEFAULT '',
  char_count INTEGER NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  last_reflected_message_index BIGINT NOT NULL DEFAULT 0 CHECK (last_reflected_message_index >= 0),
  staging_notes TEXT,
  last_reflected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (scope_type = 'bot' AND chat_id IS NULL)
    OR (scope_type = 'chat' AND chat_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX role_memory_documents_scope_slot_unique
  ON role_memory_documents (
    workflow_id,
    scope_type,
    COALESCE(chat_id, '00000000-0000-0000-0000-000000000000'::uuid),
    slot_key
  );

CREATE INDEX role_memory_documents_workflow_idx
  ON role_memory_documents (workflow_id, scope_type, updated_at DESC);

CREATE TABLE role_memory_document_versions (
  id UUID PRIMARY KEY,
  document_id UUID NOT NULL REFERENCES role_memory_documents (id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  status TEXT NOT NULL CHECK (status IN ('active', 'superseded')),
  source TEXT NOT NULL CHECK (source IN ('reflection', 'manual', 'rollback', 'clear')),
  content_markdown TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  char_count INTEGER NOT NULL CHECK (char_count >= 0),
  change_reason TEXT NOT NULL DEFAULT '',
  source_from_message_index BIGINT,
  source_to_message_index BIGINT,
  evidence_message_indexes BIGINT[] NOT NULL DEFAULT '{}'::bigint[],
  reflection_job_id UUID,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, version_number)
);

CREATE INDEX role_memory_document_versions_doc_idx
  ON role_memory_document_versions (document_id, version_number DESC);

CREATE TABLE role_memory_reflection_jobs (
  id UUID PRIMARY KEY,
  workflow_id UUID NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES role_memory_documents (id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('bot', 'chat')),
  chat_id UUID REFERENCES chats (id) ON DELETE CASCADE,
  trigger_kind TEXT NOT NULL
    CHECK (trigger_kind IN ('idle', 'burst_stage', 'daily_schedule', 'manual')),
  status TEXT NOT NULL
    CHECK (status IN ('queued', 'running', 'no_change', 'updated', 'staged', 'rejected', 'failed')),
  rejection_code TEXT,
  from_message_index BIGINT NOT NULL DEFAULT 0,
  to_message_index BIGINT NOT NULL DEFAULT 0,
  input_message_count INTEGER NOT NULL DEFAULT 0 CHECK (input_message_count >= 0),
  result_version_id UUID REFERENCES role_memory_document_versions (id) ON DELETE SET NULL,
  change_reason TEXT,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  duration_ms INTEGER,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  error_code TEXT,
  error_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX role_memory_reflection_jobs_active_doc_unique
  ON role_memory_reflection_jobs (document_id)
  WHERE status IN ('queued', 'running');

CREATE INDEX role_memory_reflection_jobs_workflow_idx
  ON role_memory_reflection_jobs (workflow_id, created_at DESC);
