-- Phase 2A: Drop dead tables/columns, tighten retired lifecycle states,
-- and flatten the redundant 1:1 ai_provider_route_versions table into ai_provider_routes.

DROP TABLE IF EXISTS idle_settings;

UPDATE idle_attempts SET state = 'reserved' WHERE state = 'accepted';
ALTER TABLE idle_attempts DROP CONSTRAINT IF EXISTS idle_attempts_state_check;
ALTER TABLE idle_attempts
  ADD CONSTRAINT idle_attempts_state_check
  CHECK (state IN ('reserved', 'confirmed', 'unknown', 'released'));

DROP INDEX IF EXISTS idle_attempts_quota;
ALTER TABLE idle_attempts DROP COLUMN IF EXISTS instance_day;
CREATE INDEX idle_attempts_quota
  ON idle_attempts (chat_id, workflow_day)
  WHERE state IN ('reserved', 'confirmed', 'unknown');

ALTER TABLE bot_attribution_jobs DROP COLUMN IF EXISTS cursor_index;

ALTER TABLE ai_image_input_settings DROP COLUMN IF EXISTS trusted_link_preview_hosts;

UPDATE memory_generations
SET status = 'retired', retired_at = COALESCE(retired_at, now())
WHERE status = 'building';
ALTER TABLE memory_generations DROP CONSTRAINT IF EXISTS memory_generations_status_check;
ALTER TABLE memory_generations
  ADD CONSTRAINT memory_generations_status_check
  CHECK (status IN ('active', 'retired', 'purged'));

-- Flatten ai_provider_route_versions directly onto ai_provider_routes.
ALTER TABLE ai_provider_routes
  ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN fallback_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN retry_policy JSONB NOT NULL DEFAULT '{"maxAttempts":2,"initialDelayMs":250,"maxDelayMs":2000}'::jsonb,
  ADD COLUMN degrade_policy JSONB NOT NULL DEFAULT '{"consecutiveFailures":3,"cooldownMs":60000}'::jsonb;

UPDATE ai_provider_routes r
SET version = rv.version,
    fallback_enabled = rv.fallback_enabled,
    retry_policy = rv.retry_policy,
    degrade_policy = rv.degrade_policy
FROM ai_provider_route_versions rv
WHERE rv.id = r.current_version_id;

ALTER TABLE ai_provider_route_members
  ADD COLUMN route_id UUID REFERENCES ai_provider_routes (id) ON DELETE CASCADE;

UPDATE ai_provider_route_members m
SET route_id = rv.route_id
FROM ai_provider_route_versions rv
WHERE rv.id = m.route_version_id;

DELETE FROM ai_provider_route_members m
WHERE NOT EXISTS (
  SELECT 1
  FROM ai_provider_routes r
  WHERE r.id = m.route_id
    AND r.current_version_id = m.route_version_id
);

ALTER TABLE ai_provider_route_members
  ALTER COLUMN route_id SET NOT NULL,
  DROP CONSTRAINT ai_provider_route_members_pkey,
  DROP CONSTRAINT IF EXISTS ai_provider_route_members_route_version_id_position_key,
  DROP CONSTRAINT IF EXISTS ai_provider_route_members_route_version_id_fkey,
  DROP COLUMN route_version_id,
  ADD PRIMARY KEY (route_id, provider_id),
  ADD UNIQUE (route_id, position);

ALTER TABLE ai_provider_routes
  DROP CONSTRAINT IF EXISTS ai_provider_routes_current_version_fk,
  DROP COLUMN current_version_id;

DROP TABLE ai_provider_route_versions;
