-- 0108: Materialize legacy `all` scope rules into explicit `group` and `direct`
-- root default policies so `group` and `direct` act as the deny-by-default roots
-- without exposing a separate global fallback layer in the UI.

-- 1. Expand workflow_interaction_policies `all` -> `group` & `direct`.
INSERT INTO workflow_interaction_policies (
  workflow_id,
  capability,
  chat_scope,
  chat_id,
  enabled,
  config
)
SELECT
  p.workflow_id,
  p.capability,
  scope.chat_scope,
  NULL,
  p.enabled,
  '{}'::jsonb
FROM workflow_interaction_policies p
CROSS JOIN (VALUES ('group'), ('direct')) AS scope(chat_scope)
WHERE p.chat_scope = 'all'
ON CONFLICT DO NOTHING;

-- Keep `all` rows only as disabled shared-config holders when they carry scheduled/idle parameters.
DELETE FROM workflow_interaction_policies
WHERE chat_scope = 'all'
  AND (config IS NULL OR config = '{}'::jsonb);

UPDATE workflow_interaction_policies
SET enabled = FALSE,
    updated_at = NOW()
WHERE chat_scope = 'all'
  AND enabled = TRUE;

-- 2. Expand plugin_authorizations `all` -> `group` & `direct`.
INSERT INTO plugin_authorizations (
  id,
  plugin_id,
  workflow_id,
  chat_scope,
  chat_id,
  allow_read,
  allow_write,
  allow_destructive,
  extra_allowed_tools,
  excluded_tools,
  enabled
)
SELECT
  gen_random_uuid(),
  pa.plugin_id,
  pa.workflow_id,
  scope.chat_scope,
  NULL,
  pa.allow_read,
  pa.allow_write,
  pa.allow_destructive,
  pa.extra_allowed_tools,
  pa.excluded_tools,
  pa.enabled
FROM plugin_authorizations pa
CROSS JOIN (VALUES ('group'), ('direct')) AS scope(chat_scope)
WHERE pa.chat_scope = 'all'
ON CONFLICT DO NOTHING;

DELETE FROM plugin_authorizations
WHERE chat_scope = 'all';
