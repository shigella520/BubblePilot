-- Configurable vCard contact name for iMessage invites.
-- When NULL, the invite falls back to the bound workflow's bot role nickname
-- (and then invite_settings.bot_display_name).

ALTER TABLE invite_settings
  ADD COLUMN IF NOT EXISTS vcard_name TEXT;
