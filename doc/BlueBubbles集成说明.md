# BlueBubbles 集成说明

## 集成边界

BubblePilot 通过 BlueBubbles Webhook 接收事件，通过 BlueBubbles REST API 发送回复。供应商字段、认证和网络错误必须封装在 `modules/integrations/bluebubbles/`；归档和工作流只依赖项目自己的 `MessageEnvelope` 与 `ReplyGateway`。

BlueBubbles 是消息网关，不是 BubblePilot 监听状态、归档、工作流、执行或审计记录的权威来源。

## 连接配置

首次启动必须在 `.env` 提供有效回退配置：

```dotenv
BLUEBUBBLES_SERVER_URL=http://192.0.2.10:1234
BLUEBUBBLES_ACCESS_TOKEN=虚构的-rest-api-password
BLUEBUBBLES_WEBHOOK_SECRET=至少-32-字符的独立随机值
BLUEBUBBLES_SEND_METHOD=private-api
BLUEBUBBLES_REQUEST_TIMEOUT_MS=30000
```

管理员之后可以在“设置”页面完成二次验证，将连接保存到 PostgreSQL 并立即生效。页面不会回显 Access Token 或 Webhook Secret；编辑时 Secret 留空表示保留原值。数据库设置可用时优先于环境变量，环境变量仍作为启动回退。

`BLUEBUBBLES_SEND_METHOD` 支持 `private-api` 和 `apple-script`。优先使用 BlueBubbles 实例实际支持并已验证的发送方式。

## Webhook

BlueBubbles Server 将事件按以下结构 POST：

```json
{
  "type": "new-message",
  "data": {}
}
```

BlueBubbles 不附加自定义签名或共享密钥请求头，因此 Webhook URL 使用查询参数：

```text
https://bubblepilot.example.com/api/v1/webhooks/bluebubbles?token=<BLUEBUBBLES_WEBHOOK_SECRET>
```

在 BlueBubbles Server 中订阅 `New Messages`；接收编辑／撤回还需订阅 `Updated Messages`。生产环境必须使用 HTTPS 或受控私网，并关闭反向代理对该路径查询串的访问日志。支持自定义 Header 的其他调用方可使用 `X-BubblePilot-Webhook-Secret`。

新消息处理顺序（内容更新使用文末的独立归档修订分支）：

```text
校验 Secret 和请求大小
  → 解析 type / data 并计算 Payload Hash
  → 使用 new-message:<message-guid> 认领事件
  → 转换带版本的 MessageEnvelope
  → 更新 Chat 并判断监听状态
  → 在事务中保存 Message、InboundEvent 和自动化判定
  → 对候选链接卡片提取有限元数据并更新 Message
  → 匹配启用工作流并调度执行
```

合法但未支持的事件进入 `ignored`；无效 `new-message` 返回 `400 INVALID_WEBHOOK`；Secret 错误返回 `401 INVALID_WEBHOOK_SECRET`。请求成功返回 `202`，并提供 `archived`、`ignored` 或 `duplicate` 接入状态及自动化判定。

未监听聊天仍会创建最小 Chat 元数据，便于管理员在 Web 页面发现并启用；其消息正文和附件元数据不会归档。`MONITORED_CHAT_IDS` 只决定尚未发现聊天的初始监听状态，聊天入库后以数据库状态为准。

## 字段映射

| BlueBubbles 字段 | BubblePilot 字段 | 说明 |
| --- | --- | --- |
| `type` + `data.guid` | `eventId` | `new-message:<message-guid>` |
| `data.guid` | `message.providerMessageId` | 供应商消息唯一标识 |
| `data.chats[0].guid` | `chat.providerChatId` | 监听和回复使用的 Chat GUID |
| `data.chats[0].style` | `chat.type` | `43` 为群聊，`45` 为一对一，其他为 `unknown` |
| `data.chats[0].displayName` | `chat.displayName` | 可以为空 |
| `data.chats[0].chatIdentifier` | `chat.displayName`（一对一兜底） | 一对一私聊没有群名称时，用它作为聊天名称 |
| `data.handle.address` | `message.senderId` | 自己发送时使用内部值 `self` |
| `data.dateCreated` | `message.sentAt` | 毫秒时间戳转换为 UTC ISO 8601 |
| `data.text` | `message.text` | 只在监听范围内保存 |
| `data.isFromMe` | `message.isFromMe` | 生产触发器用于阻止 Bot 回复循环 |
| `data.attachments[]` | `message.attachments[]` | 只保存 GUID、MIME、文件名和字节数 |
| `data.hasPayloadData` | `message.linkPreview.status` | 存在卡片载荷时标记为待解析；正文含 HTTP(S) URL 时也会标记 |

原始 Payload 只计算稳定 SHA-256，不整包保存，也不写入普通日志。机器合同见 `contracts/bluebubbles-webhook.schema.json` 和 `contracts/message-envelope.schema.json`。

## 链接卡片预览

对于新入站、已监听且可能包含链接卡片的消息，BubblePilot 先归档基础消息，再按以下顺序补充预览：

1. 使用消息 GUID 调用 BlueBubbles `GET /api/v1/message/{guid}?with=payloadData`，有限重试后解析 `NSKeyedArchive` 中的 Rich Link 元数据；
2. BlueBubbles 没有可用标题、摘要或站点名，且设置中启用了兜底时，从消息或卡片中取首个 HTTP(S) URL，安全请求公开网页的 Open Graph/Twitter/HTML 元数据；
3. 保存统一的 URL、原始 URL、标题、摘要、站点名、图片/图标是否存在，以及能够解析出的公开卡片主图 URL；不保存原始 `payloadData`。卡片解析阶段不持久化或下载图片二进制。

Open Graph 客户端只允许无凭据的 HTTP/HTTPS 与 80/443 端口，DNS 解析后固定公开地址，阻止本机、私网、链路本地、保留地址和 IPv4 映射 IPv6；每次重定向都会重新校验。响应必须是 HTML，正文最多 1 MiB，重定向最多 3 次。超时、HTTP 状态和稳定错误码只写入有限诊断，不保存网页原文。

解析是 fail-open：失败时记录 `unavailable` 或 `failed`，但消息仍继续匹配和执行工作流。设置页可全局关闭卡片解析、关闭 Open Graph 兜底或调整 OG 单次请求超时。配置只影响新消息，不对历史消息回填。

## AI 原生图片输入

管理员在 AI 页面启用全局原生图片输入后，AI 节点可以读取当前消息的图片附件和链接卡片主图；节点开启“包含已加载聊天上下文”时，还会按时间倒序选取有限历史图片，同一条历史消息优先选取卡片主图再选普通附件。附件通过 BlueBubbles `GET /api/v1/attachment/{guid}/download?original=false` 临时获取；卡片主图复用 Open Graph 客户端的 DNS 固定、私网阻断、重定向复检和大小限制。只接受经文件魔数确认的 JPEG、PNG、GIF 或 WebP。

当部署网络使用 Clash 等 Fake-IP DNS，公开图片域名可能解析到保留的 `198.18.0.0/15`。管理员可以在「系统设置 → 外部网络」逐个填写可信 Fake-IP 精确域名（与 Git 导入、MCP 共用）；只有这些域名允许使用该 Fake-IP 地址段。白名单不支持通配符或子域名继承，也不会放开回环、局域网、链路本地、云元数据等其他受限地址，重定向后的每个主机仍会重新校验。

图片仅在节点请求内编码为 Data URL，Agent 多轮和 Provider Fallback 复用同一份内存内容；数据库不保存原图、Base64、附件 GUID或完整卡片图片 URL。下载、校验、能力匹配或诊断写入失败都按文本降级处理，不中断工作流，且模型会收到不得声称已经看过图片的限制提示。

## 出站回复

内部回复命令包含：

```text
chatId
text
replyToMessageId (optional)
idempotencyKey
correlationId
```

适配器调用 BlueBubbles `POST /api/v1/message/text?password=<token>`，映射 `chatGuid`、`message`、`method`、稳定 `tempGuid`，可选引用消息映射为 `selectedMessageGuid` 与 `partIndex`。

发送前，BlueBubbles 适配器会将模型偶尔生成的 Markdown 标记规范化为 iMessage 可读的纯文本：移除粗体、斜体、标题、引用、代码围栏等标记，将项目列表和表格转为普通文本，并把 Markdown 链接保留为“名称：URL”。该转换只作用于最终请求体，不修改工作流变量、AI 原始输出、入站消息或执行记录；普通 URL、数字列表和标识符保持不变。

结果分类：

- `confirmed`：供应商明确确认；
- `failed`：明确未生效的客户端、限流或服务端失败，可按策略处理；
- `unknown`：超时或网络异常，无法证明消息是否已经发送。

`unknown` 不自动重发。运维者必须先确认 BlueBubbles 中的外部事实，再关闭或按安全边界处理执行。

文字和附件发送异常会输出 `event=bluebubbles.delivery-diagnostic` 的结构化 WARN 日志。用 `correlationId` 关联执行，用 `providerTempGuid` 关联投递记录；只接受 UUID 格式的关联字段。日志包含发送类型／方式、错误码、耗时、配置超时、是否超时、HTTP 状态、完整读取后的响应字节数，以及白名单内的异常类型和底层原因码（例如 `ECONNRESET`、`UND_ERR_SOCKET`）。未知原因不复制原始字符串，嵌套 cause／AggregateError 只做有界读取。

`stage` 区分 `prepare`（构造请求）、`request`（等待响应头）、`http-status`（HTTP 拒绝）、`response-body`（读取响应正文）、`response-json`（解析 JSON）、`receipt`（验证回执）。HTTP 状态为空表示未取得响应对象，不能据此断言请求未到达网关；同样，HTTP 200 后正文读取或 JSON 解析失败仍属于结果未知。异常消息、堆栈、原始请求／响应、URL、Header、聊天 ID、文件名和文件正文均不入日志。

正常确认发送不增加诊断日志。文字 2xx JSON 回执缺少 guid 时记录 `BLUEBUBBLES_REPLY_RECEIPT_MISSING_GUID`，但维持原有 confirmed 行为；附件回执不完整仍为 unknown。同一聊天内的出站发送在受管网关中按 `providerChatId` 串行排队，且在 `apple-script` 发送后保留短暂冷却窗口（默认 300ms），避免毫秒级并发触发网关返回上一条消息的重复 GUID；不同聊天保持并发。若网关仍返回已被同聊天其他已确认记录占用的 `provider_message_id`，确认落库时维持 `status=confirmed`（不触发重试或重复发送），丢弃重复的 `provider_message_id`（存 `NULL`）并记录 `BLUEBUBBLES_DUPLICATE_RECEIPT_GUID`，避免污染已有消息的 Bot 归属。日志回调失败不影响发送结果，不触发额外重试。

## 幂等与兼容性

- 入站事件唯一键：`provider + externalEventId`；
- 消息唯一键：`provider + providerMessageId`；
- 触发执行 Claim：`eventId + workflowVersionId + triggerId`；
- 回复键：`executionId + replyNodeId`，并保存稳定 `providerTempGuid`。

已完成或忽略事件重投返回 `duplicate`。处于 `evaluation-pending` 的事件允许重投继续调度，但不会重复执行或回复。

供应商字段变化必须先更新虚构 Fixture、Webhook Schema 和适配器测试，再调整内部映射；业务模块不能直接兼容 BlueBubbles 原始 JSON。当前测试覆盖一对一、群聊、附件、自身消息、重复投递、监听过滤、无效 Payload、错误 Secret、未支持事件、REST 回复结果和 PostgreSQL 唯一约束。


### 表情包附件发送

表情发送使用 `POST /api/v1/message/attachment` multipart：chatGuid、method=apple-script、稳定tempGuid、name、attachment原文件。正文仍通过文本接口先发送；不调用 attachment/upload，不传 selectedMessageGuid、partIndex、subject、effect。表情能力不修改实例发送配置，不依赖 Private API，不支持原生引用组合。

附件HTTP200还需可解析的消息GUID及无非零错误码，响应缺失、网络超时和服务端5xx按结果未知处理，不能盲目重试。429可单独重试图片。一次HTTP成功不保证所有客户端动画效果；GIF动画须在接收端独立验收。

### Agent 看图读取

`view_chat_image` 复用附件下载服务，以 `original=false` 获取网关的兼容图片版本；“查看图片”不承诺原始分辨率或原文件。只接收运行内已授权附件引用，不开放任意 URL。下载超时受图片设置和 Agent 剩余工具时间双重限制，首次读取时源不可用、真正撤权或取消后的迟到响应不交给模型；已获准并完整读取的图片遵循本轮读取快照，不因后来原消息修订被丢弃。网关成功返回图片与模型正确理解图片是不同的验收项目。

## 受控附件下载

归档附件元数据是发现与授权依据，BlueBubbles 只负责按受控附件 ID 交付文件。`BlueBubblesAttachmentDownloader` 在确认应用侧授权后使用配置的网关调用附件 download，指定 `original=true`；不向沙箱透传网关口令，不跟随下载重定向。下载流实际大小、哈希与内容由附件模块校验，不能只信任 totalBytes／Content-Length。404／410 表示网关文件已不可用；归档元数据不会因此自动删除。

图片理解仍使用原有兼容图片链路，与“原文件进入任务沙箱”独立。附件实现的本地验收使用虚构 HTTP 网关；真实 BlueBubbles 下载、网络代理与 NAS 联调另行验收，不能把模拟网关通过等同于所有网关版本兼容。

## 编辑、撤回与引用接入

新增 `updated-message` 内容修订分支：只在存在有效编辑／撤回时间时归一化为 `message-revision-v1`，仅送达／已读事件继续忽略。新消息读取 `threadOriginatorGuid`／`threadOriginatorPart`，保存引用关系，不生成额外自动化事件。

新消息的引用目标还用于默认唤醒原 Bot 工作流：仅在同网关、同聊天唯一匹配 BubblePilot 已确认出站记录时，允许不满足该工作流的文本匹配条件。目标字段缺失、归属无法确认或查询失败时沿用普通匹配；部分标识不决定归属，引用正文仍受原有读取限制。线程内继续回复和表情目标在不同 BlueBubbles／iMessage 版本中的目标 ID 需实际验收，详见[引用 Bot 消息唤醒](迭代需求-引用Bot消息唤醒.md)。

固定上游提交的[可行性证据](experiments/message-revisions/README.md)表明 Webhook 使用通知序列化，更新事件省略 `chats`，摘要及引用部分可能缺失。不能复用新消息必填合同或依靠空正文判断撤回。适配器仅对本地已归档目标调用单条详情接口，显式请求 `chats,attachments,attributedBody,messageSummaryInfo`；不补拉未归档的引用目标。请求最多 8 秒（同时受现有网关超时限制）、响应最多 2 MiB、禁止重定向，不记录凭据或完整摘要；只提取当前状态，不保存编辑历史。

引用新消息缺少部分标识时可以进行一次有界详情查询；失败返回未解析引用并由队列有限重试，不导致新消息自动化失败。更新详情可能比通知更新，以详情源时间为准；404／网络失败不是撤回证据。`dateEdited`、`dateRetracted`、`partCount` 与 `messageSummaryInfo[0].retractedParts` 综合判断。多部分精确映射未获目标环境验证时，返回 partial／unresolved 并隐藏无法确认的内容；引用仅对显式部分 `0` 或完整三段数字格式 `0:<数字>:<数字>` 的无附件文本目标展开（例如 `0:0:1`）；保留原始标识，不把后两段解释成正文裁剪范围。非零部分、格式不完整或带额外字符的标识保留未解析状态。禁止按附件顺序猜部分标识。

部署需订阅 `new-message` 与 `updated-message`。本地虚构数据验证与实际 macOS／BlueBubbles 联调分开记录，不假定部署网关与调研的上游提交完全一致。

## 生成 PNG 回复

生成图片复用 `/api/v1/message/attachment` multipart 适配器：当前聊天、持久化 tempGuid、程序文件名 `chart.png` 和真实 PNG 字节，method 仍为 apple-script。首版不支持引用式图片回复。图文按文字确认后发送图片；5xx、超时或回执缺失保持 unknown，不因重新运行节点而重复发送。回执 GUID 继续使用原 Bot 归属和 webhook 对齐逻辑。真实 iMessage 接收效果待获授权的部署联调，不以本地假网关通过替代。


### 新消息乱序与历史选择

BlueBubbles 新消息通知与 HTTP 投递异步执行，不能把接入顺序等同于 `dateCreated` 顺序。普通图片 webhook 携带附件标识与元数据，图片字节由 BP 使用附件下载接口另取。0077 后 BP 在普通消息执行首次读取时固定已提交归档范围，以发送时间筛选历史，允许先发送、晚入库的附件消息进入。0097 起增加可配置的乱序等待（「AI 服务 → 聊天上下文」，默认 1000 ms，0 关闭）：普通消息执行首次固定历史范围前，等到触发消息入库满该时长，让紧挨着发送、稍晚入库的图片或文字进入本轮上下文；前序节点已耗时足够时不再额外等待，重试和恢复不重复等待，空闲与定时任务不等待。不将没有编辑／撤回标记的更新通知解释为自动补图，不在运行中无限扩张上下文。当前已取得的图片读取快照规则不变。

## 语音附件

语音转写复用受控附件下载适配器（`original=true`），凭据不离开适配器。iMessage 语音消息通常是 CAF 容器（Opus 编码，MIME `audio/x-caf`）；应用以魔数嗅探实际容器，不信任扩展名或 MIME。CAF／Opus、M4A、WAV 已用合成样本直接提交百炼验证，无需转码。尚未用目标网关上的真实语音附件联调，网关实际 MIME、文件名和大小字段以联调结果为准。
