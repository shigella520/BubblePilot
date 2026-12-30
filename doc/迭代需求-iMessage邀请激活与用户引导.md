# 迭代需求与技术方案：iMessage 邀请激活与用户引导（Onboarding）

> 状态：已实现 Phase 1～4（迁移 `0104`），待部署 dev 环境真机联调验收（Phase 5）  
> 关联文档：[产品与范围](产品与范围.md) · [技术设计](技术设计.md) · [事件与工作流设计](事件与工作流设计.md) · [BlueBubbles 集成说明](BlueBubbles集成说明.md) · [接口与配置契约](接口与配置契约.md)

---

## 1. 背景与目标

当前新用户想通过 iMessage 使用 BubblePilot 的 AI 助理时，管理员必须先让对方发一条消息、再手动在后台找到该私聊开启监听、手动维护成员称呼、手动调整触发器与长期检索，过程繁琐且缺乏产品仪式感。

本次迭代目标是提供一套**完全独立于管理后台的 iMessage 扫码邀请与自动激活闭环**：

- **30 秒完成首次连接**：免安装 App、免注册账号、免配置模型，让受邀人感觉像“认识并添加了一位新联系人”；
- **零人工值守初始化**：管理员在后台创建一条单人一次性邀请（链接 + 二维码），受邀人扫码填写称呼并一键唤起 iMessage 发送带激活码的首条消息后，系统自动完成监听开通、称呼建档、工作流绑定、长期检索开启与固定欢迎语回复；
- **安全与权限天然受控**：复用现有私聊会话数据隔离与「按聊天插件权限默认只读档」，杜绝公网接口被刷导致误开监听。

### 已确认的 5 项产品与架构边界

| 编号 | 边界项 | 已确认决策 |
| --- | --- | --- |
| D1 | 邀请名额模式 | **仅单人一次性邀请**：每个链接/二维码仅供 1 人使用，生命周期清晰、便于追溯与撤销 |
| D2 | 激活后开通能力 | 自动开启私聊监听 + 写入成员称呼 + 绑定指定工作流/触发器 + 默认开启长期检索 + 复用现有插件默认档（只读）；**不规划独立 Token 限额** |
| D3 | 公开引导页托管 | **由 BubblePilot 主服务提供独立公开路由（`/invite/:token`）**，与管理后台完全隔离，原生支持服务端动态 OG 富链接预览与 `.vcf` 通讯录名片 |
| D4 | 联系地址与首轮回复 | 后台配置一次 Bot 对外 iMessage 账号、展示名、头像与欢迎模板；**激活成功先由系统发出固定欢迎模板 + 名片说明**，不消耗首轮 AI Token，从下一条消息起交由绑定工作流正常对话 |
| D5 | 隐私与数据治理 | 复用现有按私聊会话隔离（独立上下文 / 长期检索 / 角色记忆）；引导页明示自托管存储与模型说明；后台支持一键停用/撤销邀请 |

---

## 2. 范围与非目标

### 一期（MVP）范围

1. **后台「邀请设置」与「邀请管理」**：
   - 全局配置 Bot 对外展示资料（公开访问基址、iMessage 联系地址、角色展示名、一句话简介、头像、隐私告知摘要、固定欢迎语模板、页脚品牌署名）；
   - 创建单人一次性邀请（备注标签、有效期、目标工作流/触发器、是否自动开启长期检索），展示专属邀请链接与二维码，支持一键复制与导出 Apple 风格完整邀请卡片 PNG（含品牌图标/头像、角色问候、简介、高清二维码、iPhone 扫码指引与有效期）；
   - 查看邀请状态（待激活 / 已激活 / 已过期 / 已撤销）与激活后的私聊入口；支持一键撤销未激活邀请，或一键停用已激活邀请（联动关闭该私聊监听并移出自动追加的触发器白名单）；对「已撤销」或「已过期」的终态记录支持敏感验证后删除（`DELETE /api/v1/invites/:inviteId`，写入 `invite.delete` 审计记录，历史审计日志继续保留）。
2. **独立公开引导页（`/invite/:token`）**：
   - 服务端直接渲染轻量独立 HTML（零管理后台 JS/CSS），内嵌 iMessage 富链接预览所需 Open Graph 标签；
   - Apple 风格深浅色自适应界面：角色头像与微动效、3 组仿原生 iMessage 气泡能力演示、简明隐私与数据说明、称呼输入框、「在 iMessage 中开始对话」主按钮、通讯录名片（`.vcf`）下载按钮与页脚品牌署名；
   - iOS / macOS `sms:` URL Scheme 适配，并针对微信内置浏览器提供「用 Safari 打开」提示与「一键复制账号和激活码」兜底。
3. **Webhook 入站自动激活与幂等欢迎投递**：
   - 仅针对**私聊（`direct`）且非自身发出（`!isFromMe`）**的入站消息识别激活码；
   - 原子核销邀请并自动完成全套初始化，抑制本条激活消息触发 AI 工作流，幂等发出系统固定欢迎语。

### 明确非目标（本期不做）

- 不做多人共享邀请码或公开自注册入口；
- 不做受邀用户独立 Token 每日限额或计费系统；
- 不做受邀用户在 iMessage 内自助导出/删除全部数据的指令（保留由管理员在现有审计与二次密码体系下操作）；
- 不做多租户“推荐人角色”（推荐人仅转发链接/二维码，无权查看受邀人任何聊天数据）；
- 不自动修改已存在群聊或已有监听私聊的插件高危权限。

---

## 3. 端到端交互流程与状态机

### 3.1 完整交互时序

```mermaid
sequenceDiagram
    autonumber
    actor Admin as 管理员
    participant BP as BubblePilot 后台/服务
    actor User as 受邀人 (iPhone)
    participant IM as iMessage / BlueBubbles

    Admin->>BP: 创建单人邀请 (工作流/有效期/备注)
    BP-->>Admin: 返回邀请链接 /invite/:token 与二维码
    Admin->>User: 转发链接(带富预览) 或 面对面扫码

    User->>BP: GET /invite/:token
    BP-->>User: 返回独立 Apple 风格引导页 + 隐私说明
    User->>BP: POST /api/v1/public/invites/:token/claim (提交称呼)
    BP-->>User: 暂存称呼，返回激活短码 #BP-XXXXXXXX 与 sms: 链接
    Note over BP: 此时绝不开启监听，防公网刷接口

    User->>IM: 点击按钮唤起信息 App，发送预填激活消息
    IM->>BP: Webhook new-message (direct, 含 #BP-XXXXXXXX)

    rect rgb(238, 246, 255)
        Note over BP: 单事务原子核销 + 自动初始化
        BP->>BP: 校验短码/有效期/pending 状态 → 置为 activated
        BP->>BP: chats.enabled=true + 写入成员称呼 + 开启长期检索并入队首条回填任务
        BP->>BP: 按需加入绑定触发器 chatIds 白名单 + 写入审计日志
    end

    BP->>IM: 通过 ReplyGateway 幂等发送固定欢迎模板 + 名片说明
    IM-->>User: 收到固定欢迎语（本条不触发 AI 工作流）
    User->>IM: 发送第一条真实需求消息
    IM->>BP: Webhook new-message → 正常进入绑定 AI 工作流
```

### 3.2 邀请生命周期状态机

```mermaid
stateDiagram-v2
    [*] --> pending: 管理员创建邀请
    pending --> pending: 受邀人打开页面并提交/更新称呼
    pending --> expired: 超过 expires_at 未激活
    pending --> revoked: 管理员主动撤销
    pending --> activated: 私聊收到有效激活码并原子核销
    activated --> revoked: 管理员一键停用/撤销\n(联动关闭该私聊监听并解除触发器绑定)
    revoked --> [*]
    expired --> [*]
```

---

## 4. 公开引导页（`/invite/:token`）体验与兼容设计

### 4.1 与管理后台严格隔离

- 引导页路由挂在 `/invite/:token`（及配套静态/动态资源 `/invite/:token/og-image`、`/invite/:token/contact.vcf`），由服务端直接输出独立精简 HTML + 内联 CSS/少量原生 JS，**不加载 `apps/web` 管理台 bundle、不携带管理台导航、不读取任何管理员会话 Cookie**；
- 失效/已激活/已撤销/不存在的邀请统一返回温和的品牌态提示页（不泄露内部原因细节，如“该邀请链接已失效或已被使用，请联系邀请人重新获取”），响应头带 `Cache-Control: no-store` 与 `X-Robots-Tag: noindex, nofollow`。

### 4.2 iMessage 富链接预览（Open Graph）

当链接在 iMessage 中转发时，苹果服务端爬虫会抓取 `GET /invite/:token` 响应头部的 `<meta>` 标签：

- `og:title`：`{角色名} · 你的私人 iMessage AI 助理`（优先取所绑定工作流的角色昵称 `workflow_bot_identities.nickname`，未设置时兜底使用全局 `bot_display_name`）
- `og:description`：`{botTagline}`（例如：“免安装、免注册，30 秒在信息里开始对话。”）
- `og:image`：`{publicBaseUrl}/invite/og-cover.png`（使用 `assets/brand/invite-og-cover.png` 官方 BubblePilot 图标封面，固定 1200×630）
- `og:type`：`website`

### 4.3 页面结构与交互细节

1. **顶部品牌与头像区**：居中显示配置头像，未上传时默认展示 BubblePilot 官方图标（`/invite/brand-icon.png`，同时作为页面 favicon / apple-touch-icon），尊重系统减少动态效果设置、角色标题（「你好，我是{角色名}」）、一句话副标题。
2. **仿原生 iMessage 场景演示**：点击「懂你」「读链」「创作」「提醒」切换 4 组仿原生对话气泡（内置迷你链接卡片、语音波形条、生成图片预览与定时提醒确认徽章），直观展示核心差异化能力，统一最小高度防止切换跳动，并支持深色/浅色系统主题自适应（`prefers-color-scheme`）。
3. **称呼录入与简明隐私须知**：
   - 必填输入框：「怎么称呼你？」（1–40 字符，过滤控制字符）；
   - 折叠或精简卡片明示：消息保存在管理员自托管的 BubblePilot 实例、当前消息保留期策略、以及消息会交由配置的 AI 模型处理。
4. **主操作区**：
   - 主按钮：「在 iMessage 中开始对话」——先调用 `POST /api/v1/public/invites/:token/claim` 暂存称呼并拿到激活短码，再立即跳转 `sms:` URL Scheme；
   - 次按钮：「保存联系人」——下载标准 vCard 3.0 文件，iOS Safari 点击可直接唤起系统「通讯录」一键存入头像、名称与 iMessage 地址。名片名称与文件名支持在全局配置中自定义 `vcardName`（迁移 `0105_invite_vcard_name.sql`），留空时默认取绑定工作流的角色昵称（兜底取全局 `botDisplayName`）。
5. **页脚品牌署名**：按浏览器本地时间显示邀请有效期，展示可配置的开发者署名与产品主页链接（默认 `Powered by BubblePilot`）。

### 4.4 `sms:` URL Scheme 跨平台兼容与微信兜底

| 客户端环境 | 实际行为与适配方案 |
| --- | --- |
| **iOS Safari（iOS 15+）** | 使用 `sms:{address}&body={encodeURIComponent(prefillText)}`（注意 iOS 标准使用 `&body=` 而非 `?body=`）；预填内容如 `你好，我是{称呼} #BP-7K4M9Q2X` |
| **macOS Safari / Chrome** | 使用 `sms:{address}&body=...`（macOS「信息」同样兼容 `sms:`，也可按 UA 兼容） |
| **微信 / 企业微信内置浏览器** | 微信 WebView 会拦截 `sms:` 自定义协议。前端通过 UA 检测微信环境：顶部弹出清晰指引「请点击右上角 … 选择在默认浏览器（Safari）中打开」，填写称呼并点击「获取激活口令」后，收起演示并展示**兜底复制卡片**（显示 Bot 的 iMessage 账号 + 一键复制按钮、预填激活口令 + 一键复制按钮） |
| **非 Apple 设备（Android / Windows）** | 给出温和提示「本助理运行在 iMessage，请在 iPhone / iPad / Mac 上打开此链接」，仍保留复制信息 |

> 注：不同 iOS 版本的 `sms:` 预填兼容性必须在 Phase 5 使用真实 iPhone（Safari + 相机直接扫码 + 微信扫码）实测验收，不以桌面模拟替代。

---

## 5. 系统架构与模块边界

严格遵守仓库四层模块化单体拓扑与 `pnpm contracts:check` 静态不变量（详见 [迭代需求：架构治理与代码瘦身](迭代需求-架构治理与代码瘦身.md)）：

- **新增模块**：`modules/invites/`，在 `scripts/check-architecture-invariants.mjs` 中注册为 **`layer2`**（与 `identity`、`role-memory`、`scheduled-tasks` 同层）：
  - `invite-types.ts`：Zod Schema、状态枚举、激活码生成/校验纯函数（Crockford Base32 8 位短码 `#BP-XXXXXXXX`）；
  - `invite-repository.ts` / `postgres-invite-repository.ts`：PostgreSQL 持久化、事务原子核销、联动操作 `chats` / `chat_participant_identities` / `memory_chats` / `bot_triggers`；
  - `invite-service.ts`：邀请设置管理、邀请创建/列表/撤销/停用、公开页预登记、入站激活协调与欢迎消息幂等发送；
  - `invite-page-renderer.ts`：独立 HTML 引导页与 `.vcf` vCard 渲染（严格 HTML/vCard 转义，防 XSS 与注入）；
  - `index.ts`：模块唯一公共出口。
- **依赖方向**：
  - `modules/invites`（layer2）仅依赖 `layer0`（`shared`、`reliability`）和 `layer1`（`archive`、`ingestion`、`auth`）；
  - 通过接口注入到 `IngestionService`（与现有 `RevisionIngestion` / `ImageSummaryScheduler` 注入模式一致）与 `app/routes/invite-routes.ts`，**零循环依赖、零越层依赖**；
  - 欢迎消息发送通过 `ReplyGateway` 接口注入，业务模块不直接接触 BlueBubbles HTTP 细节。
- **公开路由白名单（`INV-06`）**：
  - 在 `scripts/check-openapi-routes.mjs` 的 `allowedPublicRoutes` 与 `contracts/openapi.yaml` 中显式登记公开路由：
    1. `get /invite/{token}`（公开引导页 HTML + OG 预览）
    2. `get /invite/{token}/contact.vcf`（公开通讯录名片下载）
    3. `get /invite/og-cover.png`（公开 OG 封面图）
    4. `get /invite/brand-icon.png`（公开 BubblePilot 官方品牌图标）
    5. `post /api/v1/public/invites/{token}/claim`（提交称呼并获取激活短码与 `sms:` 链接，带独立限流）
  - 其余全部管理端接口均要求管理员会话认证；写操作（修改全局邀请设置、创建邀请、撤销/停用邀请）一律要求**敏感操作二次密码**并写入 `audit_events`。

---

## 6. 数据库设计（迁移 `0104_chat_invites.sql`）

### 6.1 `invite_settings`（单行全局邀请配置）

```sql
CREATE TABLE invite_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  public_base_url TEXT,                          -- 公开访问域名，如 https://bp.example.com
  bot_imessage_address TEXT,                     -- 对外公开的 Bot iMessage 账号（Apple ID / 手机号）
  bot_display_name TEXT NOT NULL DEFAULT 'BubblePilot 助理',
  bot_tagline TEXT NOT NULL DEFAULT '一个住在你 iMessage 里的私人助理',
  bot_avatar_data_url TEXT,                      -- 可选小尺寸压缩头像（<= 128 KiB，限 png/jpeg/webp）
  privacy_notice TEXT NOT NULL DEFAULT '聊天消息仅保存在管理员自托管的 BubblePilot 实例中，并发送至配置的 AI 模型用于生成回复。',
  welcome_message_template TEXT NOT NULL DEFAULT '你好 {{name}}，我是 {{botName}}，很高兴认识你！\n\n以后有任何待办提醒、想查的资料或发过来的文章图片，直接发给我就好。\n建议先把我存进通讯录（扫码页可下载名片），方便随时找到我。',
  brand_footer_text TEXT NOT NULL DEFAULT 'Powered by BubblePilot',
  brand_footer_url TEXT,
  default_expiry_hours INTEGER NOT NULL DEFAULT 72 CHECK (default_expiry_hours BETWEEN 1 AND 720),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO invite_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
```

### 6.2 `chat_invites`（单人一次性邀请记录）

```sql
CREATE TABLE chat_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT,                                    -- 管理员备注（如“老张-产品体验”），不向受邀人展示
  page_token_hash TEXT NOT NULL UNIQUE,          -- SHA-256(32字节高熵 URL token)，防库泄露直接复用
  activation_code_hash TEXT NOT NULL UNIQUE,     -- SHA-256(标准化8位短码，如 BP-7K4M9Q2X)
  activation_code_hint TEXT NOT NULL,            -- 仅用于管理端核对的前4位提示，如 BP-7K**
  encrypted_page_token TEXT NOT NULL,            -- SettingsCipher 加密保存，供管理员后台重新复制链接/二维码
  encrypted_activation_code TEXT NOT NULL,       -- SettingsCipher 加密保存，供公开页 claim 返回
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'activated', 'revoked', 'expired')),
  workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE RESTRICT,
  trigger_id UUID REFERENCES bot_triggers(id) ON DELETE SET NULL,
  enable_long_term_memory BOOLEAN NOT NULL DEFAULT TRUE,
  invitee_name TEXT,                             -- 受邀人在引导页填写的称呼（1..40字）
  invitee_claimed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  -- 激活绑定事实
  activated_at TIMESTAMPTZ,
  activated_chat_id UUID REFERENCES chats(id) ON DELETE SET NULL,
  activated_provider_chat_id TEXT,
  activated_sender_id TEXT,
  activated_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  trigger_chat_added BOOLEAN NOT NULL DEFAULT FALSE, -- 标记激活时是否向 trigger.conditions.chatIds 追加过该私聊，用于撤销时精准回滚
  -- 固定欢迎语幂等投递状态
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

CREATE INDEX chat_invites_status_expires_idx ON chat_invites (status, expires_at);
CREATE INDEX chat_invites_activated_chat_idx ON chat_invites (activated_chat_id) WHERE activated_chat_id IS NOT NULL;
```

> 设计要点：
> 1. `page_token` 与 `activation_code` 在数据库中既存 SHA-256 哈希（用于 O(1) 索引查验与常量时间比对），又用现有 `SettingsCipher`（AES-256-GCM）加密保存，避免明文落库；
> 2. 遵循仓库规则，后续代码生成同步更新 `modules/shared/database-schema.generated.ts`。

---

## 7. 关键链路设计与安全边界

### 7.1 双码解耦与防刷保护

- **公开链接 Token（192-bit URL-safe Base64）**：防暴力遍历枚举；
- **iMessage 激活短码（`#BP-XXXXXXXX`，8 位 Crockford Base32，排除易混淆字符 `I/L/O/U/0/1`）**：40-bit 熵值，兼顾短小美观与抗猜测；
- **预登记不改后台状态**：`POST /api/v1/public/invites/:token/claim` 仅校验 `status = 'pending' AND expires_at > now()`，清洗并保存 `invitee_name`（1–40 字符，禁止控制字符与换行），返回预填文案与 `sms:` 链接；**不创建聊天、不开监听、不写触发器**；
- **独立限流**：对 `/invite/*` 与 `/api/v1/public/invites/*` 挂独立 IP 级限流（例如每分钟 30 次），避免公开入口被扫描。

### 7.2 Webhook 入站自动激活钩子（`IngestionService`）

在 [ingestion-service.ts](../modules/ingestion/ingestion-service.ts) 处理 `new-message` 时，顺序如下：

1. **快速前置过滤**（零额外开销，不影响正常消息）：
   - 仅当 `envelope.chat.type === "direct"`、且 `!envelope.message.isFromMe`、且 `envelope.message.body` 匹配正则 `/#BP-([0-9A-HJKMNP-TV-Z]{8})\b/i` 时，调用 `inviteActivation.tryActivate(envelope)`；
   - 群聊消息（`type === "group"`）即使有人转发激活码也会直接忽略，绝不会误把群聊绑到单人邀请上。
2. **单事务原子核销与初始化**：
   - 按 `activation_code_hash = sha256(normalizedCode)` 查 `chat_invites WHERE status = 'pending' AND expires_at > now() FOR UPDATE`；
   - 若未命中或 `invite_settings.enabled = false`，直接返回 `not-activated`，按原有未监听/已监听逻辑继续；
   - 若命中，在同一数据库事务内依次完成：
     1. 确保 `chats` 中存在该私聊记录并置 `enabled = TRUE`（若 `display_name` 为空且 `invitee_name` 非空，同时写入 `display_name`）；
     2. 以常规归档流程入库本条激活消息（`archiveEnabled = true`，确保消息留档与幂等去重）；
     3. 若 `invitee_name` 非空且 `envelope.message.senderId` 非空，写入 `chat_participant_identities`（`nickname = invitee_name`）；
     4. 若 `enable_long_term_memory = true`，执行 `INSERT INTO memory_chats(chat_id, enabled, from_index) VALUES ($1, TRUE, 0) ON CONFLICT (chat_id) DO UPDATE SET enabled = TRUE`；
     5. 检查绑定的 `trigger_id`（需存在且所属工作流已激活）：若其 `conditions.chatIds` 为**非空数组**且尚未包含 `providerChatId`（且未达 100 上限），原子追加 `providerChatId` 并置 `trigger_chat_added = TRUE`；若其 `conditions.chatIds` 为空数组（匹配全部已监听聊天），则无需修改触发器；
     6. 更新 `chat_invites` 为 `status = 'activated'`，记录 `activated_chat_id`、`activated_provider_chat_id`、`activated_sender_id`、`activated_message_id`、`activated_at`；
     7. 写入审计事件 `invite.activated`（`actor_type = 'system'`，metadata 仅含 `inviteId`、`chatId`、`workflowId`，**不记录任何消息正文**）。
3. **抑制首条 AI 工作流 + 幂等发送固定欢迎语**：
   - 激活成功返回 `{ activated: true, inviteId, suppressWorkflowAutomation: true }`；
   - `IngestionService` 将 `automationEnvelope` 置为 `null`（本条仅含激活口令的消息**不触发 AI 节点**）；
   - 随后异步/独立步骤按 `welcome_delivery_status = 'pending' → 'sending'` 状态机调用 `ReplyGateway.sendReply`（携带持久化 `welcome_temp_guid` 与幂等键 `invite-welcome:{inviteId}`）发送渲染后的固定欢迎模板（替换 `{{name}}`、`{{botName}}`）；
   - 若发送返回 `confirmed` → 更新 `welcome_delivery_status = 'confirmed'`；返回 `unknown` → 保持 `unknown` **绝不自动重发**，在后台邀请列表标出状态供管理员核对；返回可重试 `failed` → 允许管理员在后台手动点「重发欢迎语」。

### 7.3 撤销与停用机制

管理员点击「撤销 / 停用邀请」（需二次密码验证 + 写 `audit_events`）：

- 若当前为 `pending`：原子更新为 `status = 'revoked'`、`revoked_at = now()`，二维码和激活码立即失效；
- 若当前为 `activated`：原子更新为 `status = 'revoked'`，同时自动执行：
  1. 将 `activated_chat_id` 的 `chats.enabled` 置为 `FALSE`（立即停止监听与自动回复）；
  2. 若 `trigger_chat_added = TRUE` 且 `trigger_id` 仍存在，从该触发器的 `conditions.chatIds` 中精准移除 `activated_provider_chat_id`；
  3. 保留历史归档与审计记录（如需彻底清理聊天数据，复用现有带二次密码与审计的聊天清理能力）。

---

## 8. HTTP API 与管理后台 UI 设计

### 8.1 API 清单（同步写入 `contracts/openapi.yaml`）

| 路径 | 方法 | 权限与审计 | 说明 |
| --- | --- | --- | --- |
| `/invite/:token` | `GET` | 公开白名单 + 限流 | 独立公开引导页 HTML（含 OG 预览元数据） |
| `/invite/:token/contact.vcf` | `GET` | 公开白名单 + 限流 | 下载 Bot 通讯录 vCard 名片 |
| `/invite/og-cover.png` | `GET` | 公开白名单 | 公开 OG 封面图 |
| `/api/v1/public/invites/:token/claim` | `POST` | 公开白名单 + 限流 | 提交受邀人称呼，返回激活短码、预填文案与 `sms:` 链接 |
| `/api/v1/invites/settings` | `GET` | 管理员会话 | 读取全局邀请设置 |
| `/api/v1/invites/settings` | `PUT` | 管理员 + **二次密码 + 审计** | 更新全局邀请设置（带乐观锁 `version`） |
| `/api/v1/invites` | `GET` | 管理员会话 | 分页/状态筛选邀请列表（自动将过期 `pending` 投影为 `expired`） |
| `/api/v1/invites` | `POST` | 管理员 + **二次密码 + 审计** | 创建单人一次性邀请，返回完整邀请链接与激活短码提示 |
| `/api/v1/invites/:id/revoke` | `POST` | 管理员 + **二次密码 + 审计** | 撤销未激活邀请，或停用已激活邀请并关闭私聊监听 |
| `/api/v1/invites/:id/retry-welcome` | `POST` | 管理员 + **二次密码 + 审计** | 仅对 `welcome_delivery_status = 'failed'` 重发固定欢迎语 |

### 8.2 管理台 UI 入口

在现有设置或自动化导航中新增「**邀请管理**」面板（遵循 `apps/web/src/styles/tokens.css` 令牌规范）：

1. **邀请配置**：首次设置或尚未启用时展开，已启用时从标题旁的「邀请配置」展开。配置公开域名、Bot iMessage 账号、角色展示名、头像、固定欢迎语模板（带变量预览）和隐私声明；未配置公开域名或 iMessage 账号时禁用“创建邀请”并给出清晰引导。
2. **创建邀请表单**：填写备注标签、选择目标工作流及触发器、选择有效期（24h / 72h / 7 天 / 30 天或自定义默认值）、勾选是否默认开长期检索；创建成功后立即弹出**专属二维码卡片**（原生对话框，前端生成矢量 SVG 二维码，支持复制邀请链接、保存二维码 PNG，超出编码容量时仍可分享链接）。
3. **邀请记录列表**：展示备注、目标工作流、状态徽章（待激活 / 已激活 / 已过期 / 已撤销）、受邀人填报称呼、欢迎语投递状态、创建时间/过期时间，并提供「查看二维码」「撤销/停用」「重发欢迎语」操作。撤销前展示影响并确认。刷新记录保留配置草稿。

---

## 9. 分阶段实施计划与验收标准

### 分阶段实施计划

| 阶段 | 交付内容 | 验证方式 |
| --- | --- | --- |
| **Phase 1：数据模型与领域服务** | 迁移 `0104_chat_invites.sql`、更新 `database-schema.generated.ts`、实现 `modules/invites/`（含双码生成/哈希/加密、事务核销、联动回滚）并注册 `layer2` | `pnpm db:migrate` + PostgreSQL 集成测试（核销并发竞争、过期拒绝、撤销回滚） |
| **Phase 2：入站激活与欢迎投递** | 接入 `IngestionService` 私聊激活钩子、固定欢迎语幂等发送与重试、敏感审计记录 | 单元 + 集成测试（群聊忽略、Webhook 重复投递不重发欢迎语、`unknown` 保护） |
| **Phase 3：公开引导页与名片** | 实现 `/invite/:token` 独立 HTML（深浅色 Apple 风格、OG 标签、微信兜底）、`.vcf` 名片与 `/claim` 限流接口；更新 `contracts/openapi.yaml` 与 `INV-06` 白名单 | 路由/XSS/OG 元数据/限流单测 + `pnpm contracts:check` + Chrome 手机/桌面双主题视觉巡检 |
| **Phase 4：管理后台 UI** | 同步 `api-schema.generated.ts`，实现「邀请管理」配置卡片、创建弹窗、二维码卡片、状态列表与撤销/停用交互 | `pnpm --dir apps/web build` + 前端状态交互单测 + `pnpm verify` 全量通过 |
| **Phase 5：真机联调验收** | 部署至 dev 环境后，使用真实 iPhone（相机扫码、iMessage 富链接预览、Safari `sms:` 唤起、微信扫码兜底、`.vcf` 存入通讯录、首条激活与次条 AI 对话）端到端验收 | 在 [验收与演练](验收与演练.md) 补齐真机联调记录 |

### 关键验收标准（Definition of Done）

- [ ] 管理员可在后台 10 秒内生成单人一次性邀请链接与二维码，二次密码校验与审计记录完整；
- [ ] 在 iMessage 转发链接可正常渲染 OG 富链接卡片（标题、简介、封面图）；
- [ ] 公开引导页在 iPhone Safari（深/浅色模式）排版精致无溢出，填写称呼后点击按钮可拉起系统「信息」并预填激活口令；微信扫码下明确给出 Safari 打开引导与一键复制兜底；
- [ ] 点击下载 `.vcf` 可在 iOS 直接打开通讯录保存卡片；
- [ ] 仅当受邀人通过**私聊**真实发出含有效短码的消息时才激活成功，自动完成开监听、写称呼、开长期检索、绑定触发器，且本条消息只回固定欢迎语、不触发 AI 工作流；
- [ ] 同一邀请码二次使用、群聊内发送、过期或撤销后发送均被安全拒绝；Webhook 重投绝不重复发送欢迎语；
- [ ] 已激活邀请在后台一键停用后，该私聊立即停止监听且从自动追加的触发器白名单移除；
- [ ] `pnpm verify`、`pnpm contracts:check`、`pnpm docs:check` 与 CI 全部绿灯。
