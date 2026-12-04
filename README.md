<p align="center">
  <img src="assets/brand/bubblepilot-icon.png" width="128" alt="BubblePilot 图标" />
</p>

<h1 align="center">BubblePilot</h1>

<p align="center">
  <a href="README.en.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center">
  <strong>让 BlueBubbles 对话自动运转。</strong>
</p>

<p align="center">
  自托管的 BlueBubbles 消息归档、工作流自动化与 AI Bot 平台。
</p>

<p align="center">
  <a href="#10-分钟完成首次配置">快速部署</a> ·
  <a href="doc/部署与运维.md">部署与运维</a> ·
  <a href="doc/README.md">文档中心</a>
</p>

<p align="center">
  <a href="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml"><img src="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT License" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5" /></a>
  <a href="https://fastify.dev/"><img src="https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white" alt="Fastify 5" /></a>
  <a href="https://vuejs.org/"><img src="https://img.shields.io/badge/Vue.js-3-42B883?logo=vuedotjs&logoColor=white" alt="Vue.js 3" /></a>
  <a href="https://vite.dev/"><img src="https://img.shields.io/badge/Vite-7-646CFF?logo=vite&logoColor=white" alt="Vite 7" /></a>
  <a href="https://www.docker.com/"><img src="https://img.shields.io/badge/Docker_Compose-ready-2496ED?logo=docker&logoColor=white" alt="Docker Compose" /></a>
  <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 16" /></a>
</p>

<p align="center">
  <a href="https://linux.do" target="_blank">
    <img src="https://img.shields.io/badge/LINUX-DO-FFB003?style=for-the-badge&logo=linux&logoColor=white" alt="LINUX DO" />
  </a>
</p>

BubblePilot 接收 BlueBubbles 的新消息，在你指定的聊天中保存内容、匹配触发条件并执行可视化工作流。工作流可以读取最近对话和图片、调用一个或多个 OpenAI 兼容服务、按需联网搜索，再把结果安全地回复到原聊天。按需启用后，原有角色也能在聊天空闲时主动交流，或在约定时间发送提醒。

- **只处理你选择的聊天**：未启用监听的聊天只保留发现所需的最小元数据，不归档正文。
- **自动化过程可解释**：入站、匹配、节点、AI 调用、搜索工具和回复状态都能在管理端追踪。
- **AI 服务不被单点绑定**：多个 Provider 可按固定顺序 Retry、Fallback，并在连续故障后自动降级。
- **群聊成员可以被准确识别**：按对话为历史 sender ID 配置本名和昵称，AI 可读取该聊天全部已配置成员的映射。
- **链接卡片也能进入 AI 上下文**：优先解析 BlueBubbles 卡片元数据，必要时安全读取公网 Open Graph，并保留来源和诊断。
- **图片可由原生多模态模型理解**：按全局安全边界临时读取当前附件、卡片主图和历史图片，并记录实际图片输入与请求状态。
- **数据保存在自己的实例**：PostgreSQL 是消息、配置、执行和审计记录的权威来源。

升级到 **3.1.0** 前请阅读[升级说明](doc/部署与运维.md#从-300-升级到-310)：本版本新增独立生图插件、沙箱文件/GIF 回复、BlueBubbles 补录对账、周期定时任务与长期检索性能优化，并新增 `bubblepilot-generated-images` 持久化卷。升级前请配套备份数据库、文件及加密配置。

## 你可以用它做什么

[![BubblePilot 功能亮点：长期记忆、主动交流、定时提醒、插件沙箱与工作流](assets/preview/bubblepilot-highlights.svg)](assets/preview/bubblepilot-highlights.svg)

| Top 10 功能亮点 | 你可以用它做什么 |
| --- | --- |
| 聊天长期记忆 | 结合语义与关键词找回历史对话，展开原文，按成员和时间查询统计。 |
| 联网搜索与网页展开 | 通过模型托管搜索或 SearXNG 获取新信息，再用已配置的 MCP 工具按需读取网页正文。 |
| 图片理解 | 理解当前图片和链接卡片，也能按需查看历史图片中的细节。 |
| AI 表情包与素材管理 | 管理图片、GIF 和合集，让 AI 按聊天场景自主选图并发送。 |
| 插件、MCP 与沙箱 | 从 Git 或 ZIP 导入兼容插件，按需加载 Skill 和工具；可扩展网页抓取、Python 计算及文件处理。 |
| 多角色可视化工作流 | 为不同角色设置昵称，在画布中编排条件、上下文、AI 和回复流程。 |
| 空闲主动交流 | 在指定聊天安静后尝试主动接话，支持免打扰、次数限制和自定义交流指引。 |
| 聊天定时提醒 | 用自然语言登记、修改或取消提醒，到点由原角色结合上下文发送；任务按聊天与工作流管理。 |
| 多模型接入与回退 | 接入本地或云端 OpenAI 兼容服务，配置模型路由、重试与备用服务。 |
| Agent 工具协作与执行追踪 | 多轮组合工具、分段读取大结果，追踪调用、模型用量、提醒状态与消息投递。 |

插件支持 Codex 声明式格式的兼容子集，不在应用宿主执行插件脚本，不支持 stdio、OAuth 或个人应用授权。经管理员配置授权后，可通过独立部署的远程 OpenSandbox 服务执行隔离代码；沙箱按单次任务创建、复用和清理。空闲交流与定时提醒默认关闭，需在原工作流中启用。上述功能以当前源码与 Dev 镜像为准，正式镜像请核对对应版本的发布说明。

联网搜索不是必需功能。关闭时 BubblePilot 仍可完成消息归档、普通工作流和不联网的 AI 回复。

## 如何工作

![BubblePilot 总体架构](doc/architecture-overview.svg)

BlueBubbles 只负责收发 iMessage；BubblePilot 保存自己的监听配置、归档、工作流、执行和审计事实。消息进入后会先标准化和去重，再判断监听范围、匹配触发器并锁定工作流版本，因此 Webhook 重投不会产生重复回复。

![BubblePilot 消息到回复流程](doc/message-workflow-flow.svg)

聊天上下文使用基础窗口 B 与缓冲窗口 R，默认各 10 条，范围各 1～50 条。历史原文达到 B＋R 时批量移出最早 R 条，返回 B 条；当前触发消息单独追加、不计入历史窗口。实际可读记录参与计数，不以索引差推算。移出只影响模型输入，归档和向量索引不删除。字符保护默认 6,000，范围 100～20,000；在消息窗口之后保留最新完整后缀，单条超长消息保留并说明超限。


## 实际使用效果

左侧展示可视化工作流编排，右侧展示节点、AI Provider、联网搜索和出站回复的完整执行轨迹。点击图片可查看原始清晰度。

[![BubblePilot 工作流编排与执行追踪](assets/preview/bubblepilot-usage.png)](assets/preview/bubblepilot-usage.png)

启用原生图片输入后，AI Bot 可以直接理解 iMessage 图片附件和链接卡片主图。图片只在当前 AI 节点执行期间安全读取并发送给已验证的多模态 Provider；历史图片也可由 Agent 按需查看；图片未能加载时可依据已有文字作有限回答，已携图的请求失败时明确记录失败，不静默丢图后宣称已看图。

<p align="center">
  <a href="assets/preview/bubblepilot-multimodal-chat.jpg"><img src="assets/preview/bubblepilot-multimodal-chat.jpg" width="960" alt="BubblePilot 在多组 iMessage 对话中完成图片理解、联网检索和上下文问答" /></a>
</p>

<p align="center">BubblePilot 在多组真实 iMessage 对话中完成图片理解、联网检索和上下文问答。</p>

## 10 分钟完成首次配置

BubblePilot 的可用条件多于“容器已经启动”。请按下面的顺序完成 BlueBubbles、Webhook、聊天监听、AI 路由和工作流配置。

### 前置条件

- 一台已正常收发 iMessage 的 [BlueBubbles Server](https://bluebubbles.app/)；你需要知道它的 Server URL 和 REST API Password。
- 安装了 Git、Docker Engine 和 Docker Compose v2 的 Linux 主机、NAS 或服务器。
- BlueBubbles Server 能访问 BubblePilot 的 Webhook 地址。公网部署应使用 HTTPS；同一受控私网内也可以使用私有地址。
- 如需 AI 工作流，准备一个 OpenAI 兼容接口的 Base URL、模型名和 API Key。

### 推荐：提供服务器信息，让 Codex 协助部署

BubblePilot 涉及两套管理密码、多个独立 Secret、BlueBubbles Webhook、反向代理、聊天监听和可选 AI 路由。配置遗漏会导致“容器健康但无法使用”，因此建议使用 Codex App 或 Codex CLI 辅助部署，并先让 Codex 检查计划和缺失信息再执行。

在 Codex 中打开本仓库，或连接已经配置好 SSH Key 的服务器项目，然后复制下面的模板并替换虚构信息：

```text
请帮我把 BubblePilot 部署到下面的服务器。先阅读 AGENTS.md、README.md、
doc/部署与运维.md 和 .env.example，先给出计划并检查缺失信息，确认后再执行。

服务器信息：
- 操作系统：Ubuntu 24.04 amd64
- SSH：deploy@bubblepilot.example.com:22（SSH Key 已在本机配置）
- 部署目录：/opt/bubblepilot
- 对外域名：https://bubblepilot.example.com
- 反向代理：Caddy，已安装；如未安装请先告诉我
- Docker：已安装 Docker Engine 和 Docker Compose v2
- 部署方式：从当前仓库源码构建

BlueBubbles：
- Server URL：http://192.0.2.10:1234
- REST API Password：需要时暂停，让我在受控终端输入
- BubblePilot Webhook 可从 BlueBubbles Server 访问
- 初始 Chat GUID：暂时未知，先通过第一条 Webhook 发现

应用偏好：
- 消息正文保留：90 天
- 联网搜索：启用
- AI Provider：OpenAI 兼容 Responses API
- AI Base URL：https://api.example.com/v1
- 模型：example-model
- API Key：需要时暂停，让我在受控终端输入

执行要求：
1. 先检查系统、端口、DNS、HTTPS、Docker 和目录权限；发现阻塞项先停止并说明。
2. 生成彼此独立的数据库密码、API Token、设置加密密钥、Webhook Secret
   和 SearXNG Secret，直接写入权限受限的 .env，不在回复或普通日志中打印。
3. 登录密码和敏感操作密码必须不同；需要明文时暂停，让我在受控终端输入，
   只把 scrypt 哈希写入 .env。
4. 不要要求我把 SSH 私钥、密码、Token 或 API Key 粘贴到对话中。
5. 配置反向代理 HTTPS，禁止记录 BlueBubbles Webhook 查询串；不要公开
   PostgreSQL 或 SearXNG。
6. 执行 docker compose config、启动服务、检查容器和 /health/ready。
7. 验证 BlueBubbles REST 连接，给出需要填入 BlueBubbles 的 Webhook URL。
8. 未经我确认，不要启用任意聊天监听、生产工作流或执行数据删除。
9. 完成后列出已完成项、仍需我在 Web 页面完成的步骤、验证结果和回滚方式。

完成条件：BubblePilot 经 HTTPS 可登录，所有容器健康，BlueBubbles REST
连接成功，Webhook URL 已生成，Secret 未出现在输出中；聊天监听、AI 路由和
第一条工作流由我确认后再启用。
```

示例中的地址和账号都是虚构值。Codex 可以完成环境检查、生成配置、启动、健康验证和反向代理配置，但涉及真实凭据、BlueBubbles 管理页面以及启用生产监听或工作流时，仍应由你确认。若不使用 Codex，请继续按下面的手动步骤部署。

### 1. 获取项目

```bash
git clone https://github.com/shigella520/BubblePilot.git
cd BubblePilot
cp .env.example .env
```

### 2. 生成 Secret 和两套密码哈希

先为以下配置分别生成随机值：

```bash
for key in POSTGRES_PASSWORD API_ACCESS_TOKEN SETTINGS_ENCRYPTION_KEY BLUEBUBBLES_WEBHOOK_SECRET SEARXNG_SECRET; do
  printf '%s=' "$key"
  openssl rand -hex 32
done
```

登录密码和敏感操作密码是两套独立控制，不能相同。下面的命令只通过标准输入读取密码；运行两次，并把每次最后输出的 `scrypt$...` 分别保存：

```bash
printf '输入密码（输入不会显示）：' >&2
IFS= read -r -s BUBBLEPILOT_PLAIN_PASSWORD
printf '\n' >&2
printf '%s' "$BUBBLEPILOT_PLAIN_PASSWORD" | \
  docker compose run --rm --no-deps --build --entrypoint node app dist/app/hash-password.js
unset BUBBLEPILOT_PLAIN_PASSWORD
```

### 3. 完成 `.env`

至少替换下面这些值；所有 `CHANGE_ME` 都必须处理：

| 配置                                | 填写内容                                                     |
| ----------------------------------- | ------------------------------------------------------------ |
| `POSTGRES_PASSWORD`                 | 上一步生成的数据库密码                                       |
| `DATABASE_URL`                      | 把连接串中的数据库密码改成与 `POSTGRES_PASSWORD` 相同        |
| `API_ACCESS_TOKEN`                  | 独立随机值，用于管理 API 兼容访问                            |
| `SETTINGS_ENCRYPTION_KEY`           | 独立随机值；用于加密数据库中的运行时凭据，部署后必须稳定保存 |
| `BLUEBUBBLES_WEBHOOK_SECRET`        | 独立随机值；稍后放入 Webhook URL                             |
| `BLUEBUBBLES_SERVER_URL`            | BlueBubbles Server 根地址，例如 `http://192.0.2.10:1234`     |
| `BLUEBUBBLES_ACCESS_TOKEN`          | BlueBubbles Server 的 REST API Password                      |
| `APP_LOGIN_PASSWORD_HASH`           | 第一次生成的哈希，必须用单引号包裹                           |
| `SENSITIVE_OPERATION_PASSWORD_HASH` | 第二次生成的不同哈希，必须用单引号包裹                       |
| `SEARXNG_SECRET`                    | 独立随机值，即使暂不联网搜索也需要设置                       |

哈希包含 `$`，必须保留单引号：

```dotenv
APP_LOGIN_PASSWORD_HASH='scrypt$...'
SENSITIVE_OPERATION_PASSWORD_HASH='scrypt$...'
```

可选配置：

- `MONITORED_CHAT_IDS`：已知 Chat GUID 时可提前写入，多个值以逗号分隔；留空时先通过 Webhook 发现聊天，再在管理端开启监听。
- `MESSAGE_RETENTION_DAYS`：消息正文和附件元数据默认保留 90 天；设为 `0` 表示明确接受无限期保留风险。
- `ENABLE_WEB_SEARCH`：默认 `false`，作为部署级安全总开关。开启后，尝试次数、单次请求超时、退避、结果数和失败兜底统一在 AI 页面的“联网搜索全局配置”中管理，保存后立即生效。
- `BUBBLEPILOT_IMAGE`：源码部署会由 Compose 本地构建；正式部署可固定为 `ghcr.io/shigella520/bubblepilot:3.1.0`，不要长期使用 `dev` 或 `latest`。

### 4. 启动并检查服务

```bash
docker compose config
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:8080/health/ready
```

默认只有 BubblePilot Web 映射到宿主机 `127.0.0.1:8080`；PostgreSQL 和 SearXNG 不对宿主机开放。先通过 Nginx、Caddy 或受控隧道配置 HTTPS，再对外提供管理页面和 Webhook。

访问 `http://127.0.0.1:8080`（或你的 HTTPS 域名），使用原始登录密码登录。查看消息正文、修改监听和系统设置时，页面会要求输入另一套敏感操作密码。

### 5. 连接 BlueBubbles

1. 在 BubblePilot 的“设置”页面完成二次验证，确认 Server URL、Access Token 和发送方式，然后点击“验证服务连接”。
2. 在 BlueBubbles Server 中新增 Webhook，订阅 `New Messages`。
3. Webhook URL 填写：

```text
https://bubblepilot.example.com/api/v1/webhooks/bluebubbles?token=<BLUEBUBBLES_WEBHOOK_SECRET>
```

4. 从另一账号向一个测试聊天发送消息。若未提前填写 `MONITORED_CHAT_IDS`，第一条消息只用于发现聊天，不保存正文。
5. 回到 BubblePilot 的“消息”页面，完成二次验证并开启该聊天的监听，再发送第二条测试消息。

反向代理必须关闭该 Webhook 路径的查询串访问日志，避免 Secret 落入日志。更完整的网络和 BlueBubbles 设置见[部署与运维](doc/部署与运维.md#连接-bluebubbles)。

### 6. 配置 AI Provider（可选）

1. 进入“AI Provider”，创建 Provider，填写接口类型、Base URL、模型、API Key、单次请求超时和默认推理强度；不确定模型支持范围时保留“模型默认”。
2. 按 Provider 实际能力勾选 Function Calling、托管搜索或原生图片输入，再运行连接与能力测试。
3. 创建一条 Provider 路由，选择候选顺序以及 Fallback、Retry、降级阈值和冷却时间。
4. 若要联网搜索，确认 `.env` 中 `ENABLE_WEB_SEARCH=true`，且页面显示搜索后端可用。
5. 若要让 AI 理解图片，先确认 Provider 的图片能力探测为“已验证”，再在同一页面开启全局“原生图片输入”；工作流节点无需单独配置。

API Key 会使用 `SETTINGS_ENCRYPTION_KEY` 加密保存到 PostgreSQL，之后不会在页面、接口或日志中回显。

### 7. 创建第一条工作流

进入“工作流”并新建画布。最小 AI 回复流程可以这样连接：

```text
消息触发器 → 加载聊天上下文 → AI 对话 → 回复消息 → 结束
```

1. 在“消息触发器”中选择已监听聊天，填写关键词或前缀，并打开节点的启用开关。
2. 如需识别群聊成员，到“消息”页为目标聊天历史中出现的 sender ID 配置本名和昵称；加载上下文和 AI 节点会自动使用当前窗口涉及的映射。
3. 需要组合固定说明、当前消息或上游结果时，加入“渲染文本”，在模板编辑器中插入 Context 内容并把 `text` 输出连接给下游。
4. 在“AI 对话”中选择刚创建的 Provider 路由，设置提示词、输出上限和联网策略。
5. 将 `AI 对话.text` 连接到 `回复消息.text`，再连接各节点的成功出口。
6. 保存工作流并点击顶部“启用”，然后在目标聊天发送符合条件的消息，到“执行”页面检查每个节点和最终回复状态。

“渲染文本”支持 `{{context.event.message.text}}`、`{{context.event.message.senderId}}`、`{{context.history.participants}}` 和 `{{context.outputs.<动作ID>.<输出端口>}}` 等受控引用，适合固定背景与动态消息的组合；成员识别通常不需要手工渲染。

不需要 AI 时，可以使用“消息触发器 → 回复消息 → 结束”创建固定回复自动化。

## 上线前检查

- BubblePilot 与 BlueBubbles 的外部访问都使用 HTTPS 或受控私网。
- 反向代理不记录 Webhook 查询串，PostgreSQL 和 SearXNG 未暴露到公网。
- `.env` 和备份位于受控存储；`SETTINGS_ENCRYPTION_KEY` 不会在升级时变化。
- 已确认消息保留期、监听范围和 AI 上下文范围。
- 升级按[运维操作手册](doc/运维操作手册.md)完成备份验证并使用精确镜像。

备份、升级和恢复操作见[运维操作手册](doc/运维操作手册.md)；环境配置、版本差异与故障诊断见[部署与运维](doc/部署与运维.md)。

## 文档

| 文档                                        | 适合什么时候阅读                         |
| ------------------------------------------- | ---------------------------------------- |
| [文档中心](doc/README.md)                   | 查看全部文档及其权威范围                 |
| [产品与范围](doc/产品与范围.md)             | 了解目标用户、已完成范围、验收和后续方向 |
| [部署与运维](doc/部署与运维.md)             | 首次配置、环境配置、版本迁移和排障     |
| [技术设计](doc/技术设计.md)                 | 了解架构、数据边界、安全和模块职责       |
| [事件与工作流设计](doc/事件与工作流设计.md) | 了解触发、节点、AI 路由、幂等和恢复语义  |
| [接口与配置契约](doc/接口与配置契约.md)     | 查询 API、权限、环境变量和机器契约       |
| [开发与发布](doc/开发与发布.md)             | 本地开发、验证、迁移、分支和发布流程     |

## 许可证

BubblePilot 使用 [MIT License](LICENSE) 开源。
