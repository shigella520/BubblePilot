-- Voice message transcription (doc/迭代需求-语音消息识别与润色.md).
--
-- asr_providers: administrator-defined speech recognition services, like
-- ai_providers. Endpoint, model and options are data; the protocol column
-- selects the application adapter (first version: DashScope HTTP only). API
-- keys are encrypted with the settings cipher and never returned.
-- message_audio_transcripts: derived text bound to one archived message and one
-- attachment. The archived message, envelope and body are never rewritten.

CREATE TABLE asr_providers (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL CHECK (LENGTH(name) BETWEEN 1 AND 100),
  protocol TEXT NOT NULL CHECK (protocol IN ('dashscope')),
  endpoint TEXT NOT NULL CHECK (LENGTH(endpoint) BETWEEN 8 AND 500),
  model TEXT NOT NULL CHECK (LENGTH(model) BETWEEN 1 AND 200),
  request_format TEXT NOT NULL DEFAULT 'auto' CHECK (request_format IN ('auto', 'input-audio', 'audio')),
  encrypted_api_key TEXT NOT NULL CHECK (LENGTH(encrypted_api_key) > 0),
  polish BOOLEAN NOT NULL DEFAULT TRUE,
  request_timeout_ms INTEGER NOT NULL CHECK (request_timeout_ms BETWEEN 5000 AND 120000),
  max_audio_bytes INTEGER NOT NULL CHECK (max_audio_bytes BETWEEN 65536 AND 20971520),
  vocabulary JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(vocabulary) = 'array'),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX asr_providers_active_name_idx
  ON asr_providers (LOWER(name)) WHERE deleted_at IS NULL;

CREATE TABLE message_audio_transcripts (
  id UUID PRIMARY KEY,
  message_id UUID NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  provider_attachment_id TEXT NOT NULL CHECK (LENGTH(provider_attachment_id) BETWEEN 1 AND 500),
  attachment_index SMALLINT NOT NULL CHECK (attachment_index BETWEEN 0 AND 99),
  config_fingerprint TEXT NOT NULL CHECK (LENGTH(config_fingerprint) BETWEEN 1 AND 128),
  status TEXT NOT NULL CHECK (status IN ('processing', 'succeeded', 'no-speech', 'failed')),
  text TEXT CHECK (text IS NULL OR LENGTH(text) BETWEEN 1 AND 20000),
  text_kind TEXT CHECK (text_kind IS NULL OR text_kind IN ('polished', 'raw')),
  audio_content_hash TEXT,
  audio_format TEXT,
  audio_bytes INTEGER CHECK (audio_bytes IS NULL OR audio_bytes >= 0),
  asr_provider_id UUID REFERENCES asr_providers (id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  request_id TEXT,
  usage JSONB,
  error_code TEXT,
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 100),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (message_id, provider_attachment_id, config_fingerprint),
  CHECK (status <> 'succeeded' OR (text IS NOT NULL AND text_kind IS NOT NULL)),
  CHECK (status <> 'processing' OR (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL))
);

CREATE INDEX message_audio_transcripts_message_idx
  ON message_audio_transcripts (message_id, attachment_index, completed_at DESC);

-- Derived text must never outlive the content it was derived from: edits,
-- retractions and retention redaction drop every transcript of that message.
CREATE FUNCTION drop_message_audio_transcripts() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.content_hash IS DISTINCT FROM OLD.content_hash
     OR NEW.attachments IS DISTINCT FROM OLD.attachments
     OR NEW.revision_state IS DISTINCT FROM OLD.revision_state
     OR NEW.content_redacted_at IS DISTINCT FROM OLD.content_redacted_at THEN
    DELETE FROM message_audio_transcripts WHERE message_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER messages_drop_audio_transcripts
  AFTER UPDATE OF content_hash, attachments, revision_state, content_redacted_at ON messages
  FOR EACH ROW EXECUTE FUNCTION drop_message_audio_transcripts();

ALTER TABLE workflow_executions
  DROP CONSTRAINT IF EXISTS workflow_executions_message_match_source_check;
ALTER TABLE workflow_executions
  ADD CONSTRAINT workflow_executions_message_match_source_check
  CHECK (message_match_source IN ('ordinary', 'reply', 'voice'));
