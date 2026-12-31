<p align="center">
  <a href="https://bubblepilot-doc.jianyutan.com/"><img src="assets/brand/bubblepilot-icon.png" width="88" alt="BubblePilot" /></a>
</p>

<h1 align="center">BubblePilot</h1>

<p align="center">
  <strong>English</strong> ·
  <a href="README.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center"><strong>Check appliances, subscribe to movies, and catch up on group chats in iMessage.</strong></p>

<p align="center">
  <a href="https://bubblepilot-doc.jianyutan.com/">Website</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/#scenarios">Interactive demo</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/guide/quickstart">Quick start</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/guide/">User guide</a>
</p>

<p align="center">
  <a href="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml"><img src="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/shigella520/BubblePilot/releases"><img src="https://img.shields.io/github/v/release/shigella520/BubblePilot" alt="GitHub Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-287cbf" alt="MIT License" /></a>
  <a href="https://linux.do"><img src="https://img.shields.io/badge/LINUX-DO-FFB003?logo=linux&amp;logoColor=white" alt="LINUX DO" /></a>
</p>

BubblePilot is a self-hosted assistant for iMessage. [BlueBubbles](https://bluebubbles.app/) handles messaging on a Mac. BubblePilot archives the chats you select, runs workflows on your server, and replies in the original conversation. Your family can use the Messages app they already have.

[![Simulated family chat showing a voice request and a MoviePilot subscription. Explore five examples on the website.](assets/preview/bubblepilot-scenarios.png)](https://bubblepilot-doc.jianyutan.com/#scenarios)

## What you can ask

| In Messages | What a configured workflow can do |
| --- | --- |
| “Did I turn the AC off?” | Check device state and history through the read-only [Home Assistant adapter](plugins/home-assistant/README.md). |
| “Remind us to pick a movie every Friday evening.” | Schedule a reminder and check [MoviePilot](plugins/moviepilot/README.md) for new arrivals. Let the family subscribe without granting deletion rights. |
| “What time did we agree to meet yesterday?” | Find the original message in an authorized archive. Schedule recaps and connect ParrotBox for a [spoken digest in Cantonese](https://bubblepilot-doc.jianyutan.com/guide/memory-and-schedules). |

Use the [visual editor](assets/preview/bubblepilot-usage.png) to set triggers, models and replies. [Grant plugin permissions](https://bubblepilot-doc.jianyutan.com/guide/plugins-and-permissions) per workflow and chat, then inspect the execution trace. These examples describe the `main` branch and require separate service and plugin setup. Check the [release notes](https://github.com/shigella520/BubblePilot/releases) for packaged versions.

## Capabilities at a glance

[![BubblePilot capabilities overview covering dual-track memory, Home Assistant and MoviePilot plugins, read/write/destructive permission matrix, scheduled digests, multimodal vision/audio/image generation, open MCP plugin ecosystem and Python sandbox, multi-model routing, AI memes, visual workflows, agent tool orchestration and full execution tracing](assets/preview/bubblepilot-highlights.svg)](https://bubblepilot-doc.jianyutan.com/)

## Plugin ecosystem

BubblePilot uses **declarative plugin packages + Streamable HTTP MCP**. The host never runs arbitrary plugin scripts. Every discovered tool is classified into **read / write / destructive** tiers and governed per **workflow × chat** under **Plugins → Authorization policies**.

| Plugin | What it adds | Deployment | Risk tiers |
| --- | --- | --- | --- |
| [**Home Assistant**](plugins/home-assistant/README.md) | Query live appliance state, history and energy stats with sensitive-entity filtering | Built-in · thin read-only adapter | Read |
| [**MoviePilot**](plugins/moviepilot/README.md) | Search titles, inspect Jellyfin libraries, subscribe by chat and run background cleanup | Built-in · thin MCP adapter | Read · Write · Destructive |
| [**OpenSandbox**](plugins/opensandbox/README.md) | Isolated Python sandbox for analysis, attachments, SVG charts and GIF delivery | Built-in · isolated sandbox runtime | Read · Write · Destructive |
| [**Image Gen**](plugins/image-gen/README.md) | Text-to-image and multi-image editing with daily/session quotas and native replies | Built-in · dedicated image adapter | Write |
| [**Firecrawl**](plugins/firecrawl/README.md) | Fetch and extract public web pages on demand to complement web search | Built-in · remote MCP (no container) | Read |
| [**ParrotBox**](https://github.com/shigella520/ParrotBox) | Turn daily/weekly recaps or long notes into shareable pages with AI covers and radio narration | Companion · self-hosted MCP app | Read · Write · Destructive |
| [**LinkPeek**](https://github.com/shigella520/LinkPeek) | Self-hosted Open Graph link preview and article extraction proxy with caching | Companion · self-hosted MCP app | Read |

Any standard Streamable HTTP MCP server paired with declarative `plugin.json`, `mcp.json` and `SKILL.md` files can also be imported via Git or ZIP. See the [plugin & permission guide](https://bubblepilot-doc.jianyutan.com/en/guide/plugins-and-permissions) and [advanced plugin guides](https://bubblepilot-doc.jianyutan.com/en/guide/advanced-plugins).

## How it works

[![BubblePilot runtime mechanism overview](doc/runtime-mechanism-overview.png)](doc/runtime-mechanism-overview.png)

BubblePilot is a modular monolith written in TypeScript. Fastify receives webhooks, an in-process queue schedules workflows, and PostgreSQL stores archives, workflow definitions, three-tier memory, and execution traces.

1. **Ingestion & enrichment.** The BlueBubbles adapter converts events into versioned message envelopes, archives only monitored chats, and returns `202` immediately, backed by 60-second ROWID reconciliation. Link previews, image summaries, pgvector indexing, and audio transcription run asynchronously.
2. **Triggers & orchestration.** Workflows run from message triggers (including direct Bot reply wake-ups), idle outreach, or scheduled reminders. Per-chat lane gating prevents slow jobs from blocking conversations while freezing workflow snapshots, assembling three-tier memory with XML isolation and Prompt Cache prefixes, and enforcing workflow × chat permissions before any plugin tool runs.
3. **Delivery & tracing.** Each reply is keyed by execution ID and reply node ID, confirming text before sending memes or generated attachments. If the gateway times out without confirmation, BubblePilot records `unknown` to prevent duplicate resends on retry.

[Runtime diagram (SVG)](doc/runtime-mechanism-overview.svg) · [Architecture](doc/技术设计.md) · [Events and workflows](doc/事件与工作流设计.md) · [API and configuration](doc/接口与配置契约.md)

## Get your first reply

You need a Mac running BlueBubbles Server with working iMessage, plus a NAS or Linux host with Git, Docker and Compose v2. **You can test a fixed reply without a model API key.** The website and setup guides are in Simplified Chinese.

1. Follow the [quick start](https://bubblepilot-doc.jianyutan.com/guide/quickstart) to configure `.env`, independent secrets and separate password hashes for login and sensitive operations. Start the stack and check that `/health/ready` returns 200. The guide includes an optional deployment prompt for a coding assistant.
2. Verify the BlueBubbles connection in Settings and [subscribe to New Messages](doc/部署与运维.md#连接-bluebubbles). Make sure the Mac can reach the webhook. Disable query string logging on the reverse proxy.
3. Send a test message from a second account. In Messages, complete secondary verification and enable monitoring for the test chat only. Unless already monitored, the first message discovers the chat without storing its body.
4. Connect **Message trigger → Reply → End**. Select only the test chat, enable the trigger, match `ping` and set a fixed reply of `pong`. Save and enable the workflow. Send `ping` from the second account, check for `pong` and inspect the execution trace. Add [model routing and context](doc/部署与运维.md#配置-ai-与工作流) when you want AI replies.

**Privacy and upgrades** — Your PostgreSQL instance stores archives, workflows and audit records. External models, transcription and sharing services may receive messages or attachments. Tell participants and review monitoring and retention settings before enabling a chat.

[Back up the database, files and encryption settings](doc/运维操作手册.md) before upgrading. For upgrades from 3.1.0, review the [3.2.0 upgrade notes](doc/部署与运维.md#从-310-升级到-320) (if upgrading from 3.0.0, also check the [new image volume in 3.1.0](doc/部署与运维.md#从-300-升级到-310)).

[Operations](doc/部署与运维.md) · [Technical docs](doc/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
