-- Phase 4: Unify meme_reply_plans into outbound_reply_plans so composite
-- text+media deliveries share a single plan schema and lease/recovery engine.

ALTER TABLE outbound_reply_plans
  ALTER COLUMN artifact_id DROP NOT NULL,
  ADD COLUMN media_kind TEXT NOT NULL DEFAULT 'generated_image'
    CHECK (media_kind IN ('meme', 'generated_image')),
  ADD COLUMN media_optional BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE outbound_reply_plans
  ADD CONSTRAINT outbound_reply_plans_media_consistent
    CHECK ((media_kind = 'generated_image') = (artifact_id IS NOT NULL));

INSERT INTO outbound_reply_plans (
  id,
  execution_id,
  node_id,
  artifact_id,
  media_kind,
  media_optional,
  encrypted_text,
  text_delivery_id,
  image_delivery_id,
  created_at
)
SELECT
  gen_random_uuid(),
  t.execution_id,
  t.node_id,
  NULL,
  'meme',
  TRUE,
  p.encrypted_text,
  p.text_delivery_id,
  m.id,
  p.created_at
FROM meme_reply_plans p
JOIN outbound_deliveries t ON t.id = p.text_delivery_id
JOIN outbound_deliveries m ON m.parent_delivery_id = p.text_delivery_id AND m.kind = 'meme'
ON CONFLICT (execution_id, node_id) DO NOTHING;

CREATE INDEX outbound_reply_plans_media_kind_idx
  ON outbound_reply_plans (media_kind, created_at);

DROP TABLE meme_reply_plans;
