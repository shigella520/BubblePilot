<p align="center">
  <a href="https://bubblepilot-doc.jianyutan.com/"><img src="assets/brand/bubblepilot-icon.png" width="88" alt="BubblePilot" /></a>
</p>

<h1 align="center">BubblePilot</h1>

<p align="center">
  <a href="README.en.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center"><strong>在 iMessage 里查家电、订电影、听群聊日报。</strong></p>

<p align="center">
  <a href="https://bubblepilot-doc.jianyutan.com/">官网</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/#scenarios">场景演示</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/guide/quickstart">快速部署</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/guide/">使用文档</a>
</p>

<p align="center">
  <a href="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml"><img src="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/shigella520/BubblePilot/releases"><img src="https://img.shields.io/github/v/release/shigella520/BubblePilot" alt="GitHub Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-287cbf" alt="MIT License" /></a>
  <a href="https://linux.do"><img src="https://img.shields.io/badge/LINUX-DO-FFB003?logo=linux&amp;logoColor=white" alt="LINUX DO" /></a>
</p>

BubblePilot 是一个自托管的 iMessage 助手。[BlueBubbles](https://bluebubbles.app/) 在 Mac 上收发消息，BubblePilot 在你的服务器上归档指定聊天、执行工作流，把结果发回原对话。家人用系统自带的「信息」就能参与。

[![官网模拟对话：家庭群发语音查片，确认后通过 MoviePilot 订阅。点击体验五个场景。](assets/preview/bubblepilot-scenarios.png)](https://bubblepilot-doc.jianyutan.com/#scenarios)

## 从一句话开始

| 在聊天里说 | 配好之后，小泡可以做什么 |
| --- | --- |
| “出门忘了看，空调关了吗？” | 通过 [Home Assistant](plugins/home-assistant/README.md) 只读查询设备状态和历史记录。 |
| “周五傍晚提醒大家选片。” | 设置周期提醒，到点通过 [MoviePilot](plugins/moviepilot/README.md) 查询新入库的影片。家庭群可订阅，删除权限单独管理。 |
| “昨天群里定了几点集合？” | 从已授权的聊天归档查找原话。也可以定时生成摘要，接入 ParrotBox 制作[粤语语音日报](https://bubblepilot-doc.jianyutan.com/guide/memory-and-schedules)。 |

在[可视化工作流](assets/preview/bubblepilot-usage.png)里配置触发条件、模型和回复方式。按工作流与聊天[分配插件权限](https://bubblepilot-doc.jianyutan.com/guide/plugins-and-permissions)，在执行记录里查看每一步。以上示例基于 `main` 源码，插件和服务需另行配置。使用发行版请核对[版本说明](https://github.com/shigella520/BubblePilot/releases)。

## 能力全景

[![BubblePilot 核心能力全景：双轨长期记忆、家庭生态插件、读/写/危多维授权、定时提醒与语音日报、多模态看听画说、MCP 与 Python 沙箱、多模型路由、AI 表情包、可视化工作流、Agent 协作与全程可追溯](assets/preview/bubblepilot-highlights.svg)](https://bubblepilot-doc.jianyutan.com/)

## 如何工作

[![BubblePilot 总体架构](doc/architecture-overview.svg)](doc/architecture-overview.svg)

BubblePilot 是用 TypeScript 编写的模块化单体。Fastify 接收 Webhook，进程内队列调度工作流，PostgreSQL 保存归档、工作流版本和执行轨迹。

1. **接收与去重**　BlueBubbles 适配器把事件转换为带版本的统一消息信封。系统按来源和外部事件 ID 去重，只归档已开启监听的聊天正文。
2. **匹配与执行**　触发器匹配后，系统锁定已启用的工作流版本，按节点执行。调用插件前，系统会复核当前工作流和聊天的授权。
3. **回复与追踪**　每个回复用「执行 ID + 回复节点 ID」标识。如果网关超时，无法确认是否已发送，系统会标记为 `unknown`，避免重试时重复发送。

[技术设计](doc/技术设计.md) · [事件与工作流](doc/事件与工作流设计.md) · [API 与配置](doc/接口与配置契约.md)

## 跑通第一条回复

准备一台能正常收发 iMessage 的 Mac（已运行 BlueBubbles Server），以及装有 Git、Docker 和 Compose v2 的 NAS 或 Linux 主机。**可以先用固定回复验证收发，无需模型密钥。**

1. 按[快速部署指南](https://bubblepilot-doc.jianyutan.com/guide/quickstart)配置 `.env`、独立密钥和两套不同的密码哈希。启动服务，确认 `/health/ready` 返回 200。指南包含可复制给 AI 助手的部署提示词。
2. 在「设置」验证 BlueBubbles 连接，再[订阅 New Messages](doc/部署与运维.md#连接-bluebubbles)。确保 Mac 能访问 Webhook，反向代理不记录查询串。
3. 从另一账号发一条测试消息。在「消息」中完成二次验证，只开启测试聊天的监听。未预设监听时，首条消息仅用于发现聊天，不保存正文。
4. 连接 **收到消息 → 发送回复 → 结束**。只勾选该聊天，开启触发器，匹配关键词 `ping`，将回复文本设为 `pong`。保存并启用工作流，再从另一账号发送 `ping`，确认收到 `pong`，在「执行」中查看轨迹。需要 AI 时再[配置模型路由和上下文](doc/部署与运维.md#配置-ai-与工作流)。

**隐私与升级**　归档、工作流和审计记录保存在自己的 PostgreSQL 中。外部模型、转写或分享服务可能收到相关消息和附件。启用前请确认参与者知情、监听范围和保留期。

升级前请[备份数据库、文件和加密配置](doc/运维操作手册.md)，从 3.0.0 升级请留意 [3.1.0 新增的图片卷](doc/部署与运维.md#从-300-升级到-310)。

[部署与排障](doc/部署与运维.md) · [技术文档](doc/README.md) · [参与开发](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [MIT 许可](LICENSE)
