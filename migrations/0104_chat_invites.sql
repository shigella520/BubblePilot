-- Single-use iMessage invite onboarding and automatic private-chat activation
-- (doc/迭代需求-iMessage邀请激活与用户引导.md).

CREATE TABLE invite_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  public_base_url TEXT,
  bot_imessage_address TEXT,
  bot_display_name TEXT NOT NULL DEFAULT 'BubblePilot 助理',
  bot_tagline TEXT NOT NULL DEFAULT '一个住在你 iMessage 里的私人助理',
  bot_avatar_data_url TEXT,
  privacy_notice TEXT NOT NULL DEFAULT '聊天消息仅保存在管理员自托管的 BubblePilot 实例中，并发送至配置的 AI 模型用于生成回复。',
  welcome_message_template TEXT NOT NULL DEFAULT E'你好 {{name}}，我是 {{botName}}，很高兴认识你！\n\n以后有任何待办提醒、想查的资料或发过来的文章图片，直接发给我就好。\n建议先把我存进通讯录（扫码页可下载名片），方便随时找到我。',
  brand_footer_text TEXT NOT NULL DEFAULT 'Powered by BubblePilot',
  brand_footer_url TEXT,
  default_expiry_hours INTEGER NOT NULL DEFAULT 72 CHECK (default_expiry_hours BETWEEN 1 AND 720),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO invite_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE chat_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT,
  page_token_hash TEXT NOT NULL UNIQUE,
  activation_code_hash TEXT NOT NULL UNIQUE,
  activation_code_hint TEXT NOT NULL,
  encrypted_page_token TEXT NOT NULL,
  encrypted_activation_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'activated', 'revoked', 'expired')),
  workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE RESTRICT,
  trigger_id UUID REFERENCES bot_triggers(id) ON DELETE SET NULL,
  enable_long_term_memory BOOLEAN NOT NULL DEFAULT TRUE,
  invitee_name TEXT,
  invitee_claimed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  activated_at TIMESTAMPTZ,
  activated_chat_id UUID REFERENCES chats(id) ON DELETE SET NULL,
  activated_provider_chat_id TEXT,
  activated_sender_id TEXT,
  activated_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  trigger_chat_added BOOLEAN NOT NULL DEFAULT FALSE,
  welcome_temp_guid UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  welcome_delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (welcome_delivery_status IN ('pending', 'sending', 'confirmed', 'failed', 'unknown')),
  welcome_provider_message_id TEXT,
  welcome_error_code TEXT,
  welcome_sent_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX chat_invites_status_expires_idx
  ON chat_invites (status, expires_at);
CREATE INDEX chat_invites_activated_chat_idx
  ON chat_invites (activated_chat_id)
  WHERE activated_chat_id IS NOT NULL;
