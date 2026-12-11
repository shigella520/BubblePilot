-- Route X follow-up: keep the live (published) definition untouched while an
-- edit is pending. 0092 edited workflows in place and demoted active workflows
-- to draft on every save; the deferred scheduled_revoke_workflow trigger then
-- cancelled every scheduled task bound to the workflow and the bot stopped
-- matching messages until the edit was published.
--
-- definition / revision / published_at / status remain the single source of
-- truth for runtime. A pending edit of a published workflow lives in the draft
-- slot and replaces the live columns only when that revision is published.

ALTER TABLE workflows
  ADD COLUMN draft_definition JSONB,
  ADD COLUMN draft_revision INTEGER,
  ADD COLUMN draft_created_at TIMESTAMPTZ,
  ADD CONSTRAINT workflows_draft_slot_consistent CHECK (
    (draft_definition IS NULL AND draft_revision IS NULL AND draft_created_at IS NULL)
    OR (draft_definition IS NOT NULL AND draft_revision IS NOT NULL AND draft_created_at IS NOT NULL
        AND draft_revision > revision)
  );
