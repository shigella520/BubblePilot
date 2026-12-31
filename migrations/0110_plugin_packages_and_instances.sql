-- Separate declarative plugin packages (skills/docs/versions) from configured
-- plugin instances (connections/credentials/tool approvals/authorizations).
-- Existing installed plugins are migrated losslessly with their UUID id intact.

CREATE TABLE IF NOT EXISTS plugin_packages (
  package_name text PRIMARY KEY CHECK (length(package_name) >= 1 AND length(package_name) <= 64),
  active_hash text NOT NULL,
  active_version text NOT NULL,
  source jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plugin_package_versions (
  package_name text NOT NULL REFERENCES plugin_packages(package_name) ON DELETE CASCADE,
  hash text NOT NULL,
  package_version text NOT NULL,
  source jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (package_name, hash),
  UNIQUE (package_name, package_version)
);

-- Backfill plugin_packages from existing installed plugins.
INSERT INTO plugin_packages (
  package_name,
  active_hash,
  active_version,
  source,
  metadata,
  version,
  created_at,
  updated_at
)
SELECT
  p.name,
  p.revision,
  v.package_version,
  v.source,
  jsonb_strip_nulls(jsonb_build_object(
    'description', v.metadata->'description',
    'skills', v.metadata->'skills',
    'servers', v.metadata->'servers'
  )),
  1,
  p.created_at,
  p.updated_at
FROM plugins p
JOIN plugin_versions v ON v.plugin_id = p.id AND v.hash = p.revision
ON CONFLICT (package_name) DO NOTHING;

-- Backfill plugin_package_versions from all existing plugin_versions rows.
INSERT INTO plugin_package_versions (
  package_name,
  hash,
  package_version,
  source,
  metadata,
  created_at
)
SELECT
  p.name,
  v.hash,
  v.package_version,
  v.source,
  jsonb_strip_nulls(jsonb_build_object(
    'description', v.metadata->'description',
    'skills', v.metadata->'skills',
    'servers', v.metadata->'servers'
  )),
  v.created_at
FROM plugin_versions v
JOIN plugins p ON p.id = v.plugin_id
ON CONFLICT (package_name, hash) DO NOTHING;

ALTER TABLE plugins
  ADD COLUMN IF NOT EXISTS package_name text,
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS instance_note text;

UPDATE plugins
SET package_name = name
WHERE package_name IS NULL;

ALTER TABLE plugins
  ALTER COLUMN package_name SET NOT NULL,
  ADD CONSTRAINT plugins_package_name_fkey FOREIGN KEY (package_name) REFERENCES plugin_packages(package_name),
  ADD CONSTRAINT plugins_package_name_check CHECK (length(package_name) >= 1 AND length(package_name) <= 64),
  ADD CONSTRAINT plugins_display_name_check CHECK (
    display_name IS NULL OR (length(btrim(display_name)) >= 1 AND length(display_name) <= 80)
  ),
  ADD CONSTRAINT plugins_instance_note_check CHECK (
    instance_note IS NULL OR (length(btrim(instance_note)) >= 1 AND length(instance_note) <= 200)
  );

CREATE INDEX IF NOT EXISTS plugins_package_name_idx ON plugins (package_name);

ALTER TABLE plugin_imports
  ADD COLUMN IF NOT EXISTS installed_package_name text REFERENCES plugin_packages(package_name) ON DELETE SET NULL;
