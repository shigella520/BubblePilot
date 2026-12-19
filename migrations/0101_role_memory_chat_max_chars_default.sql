-- Raise default CHAT_MEMORY hard limit from 1500 to 2000 characters
-- and widen configurable ceiling to 4000 characters.
ALTER TABLE role_memory_settings
  ALTER COLUMN chat_max_chars SET DEFAULT 2000;

ALTER TABLE role_memory_settings
  DROP CONSTRAINT IF EXISTS role_memory_settings_chat_max_chars_check;

ALTER TABLE role_memory_settings
  ADD CONSTRAINT role_memory_settings_chat_max_chars_check
  CHECK (chat_max_chars BETWEEN 500 AND 4000);
