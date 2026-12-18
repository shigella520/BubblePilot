CREATE TABLE IF NOT EXISTS plugin_authorizations (
  id UUID PRIMARY KEY,
  plugin_id UUID NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  chat_scope TEXT NOT NULL CHECK (chat_scope IN ('all', 'chat')),
  chat_id UUID REFERENCES chats(id) ON DELETE CASCADE,
  allow_read BOOLEAN NOT NULL DEFAULT TRUE,
  allow_write BOOLEAN NOT NULL DEFAULT FALSE,
  allow_destructive BOOLEAN NOT NULL DEFAULT FALSE,
  extra_allowed_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (chat_scope = 'all' AND chat_id IS NULL)
    OR (chat_scope = 'chat' AND chat_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_authorizations_scope_unique
  ON plugin_authorizations (
    plugin_id,
    workflow_id,
    chat_scope,
    COALESCE(chat_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX IF NOT EXISTS plugin_authorizations_workflow_idx
  ON plugin_authorizations (workflow_id, chat_scope, chat_id)
  WHERE enabled = TRUE;

-- Backfill existing workflow AI-node pluginIds bindings into workflow-wide authorizations
-- so live workflows keep working without interruption after moving authorization out of nodes.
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
  (
    substr(md5(w.id::text || ':' || pid.plugin_id), 1, 8) || '-' ||
    substr(md5(w.id::text || ':' || pid.plugin_id), 9, 4) || '-4' ||
    substr(md5(w.id::text || ':' || pid.plugin_id), 14, 3) || '-a' ||
    substr(md5(w.id::text || ':' || pid.plugin_id), 18, 3) || '-' ||
    substr(md5(w.id::text || ':' || pid.plugin_id), 21, 12)
  )::uuid,
  p.id,
  w.id,
  'all',
  NULL,
  TRUE,
  TRUE,
  TRUE,
  '[]'::jsonb,
  '[]'::jsonb,
  TRUE
FROM workflows w
CROSS JOIN LATERAL jsonb_array_elements(w.definition->'nodes') AS node
CROSS JOIN LATERAL jsonb_array_elements_text(
  COALESCE(node->'config'->'pluginIds', '[]'::jsonb)
) AS pid(plugin_id)
JOIN plugins p ON p.id::text = pid.plugin_id
WHERE w.deleted_at IS NULL
  AND node->>'type' = 'ai-chat'
ON CONFLICT DO NOTHING;
