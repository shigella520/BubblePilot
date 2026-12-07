ALTER TABLE ai_providers
  ADD COLUMN reasoning_passthrough TEXT NOT NULL DEFAULT 'disabled'
  CHECK (reasoning_passthrough IN ('disabled', 'same-provider'));
