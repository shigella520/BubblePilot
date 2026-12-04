<p align="center">
  <img src="assets/brand/bubblepilot-icon.png" width="128" alt="BubblePilot icon" />
</p>

<h1 align="center">BubblePilot</h1>

<p align="center">
  <strong>English</strong> ·
  <a href="README.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

<p align="center">
  <strong>Put your BlueBubbles conversations on autopilot.</strong>
</p>

<p align="center">
  A self-hosted BlueBubbles message archive, workflow automation, and AI bot platform.
</p>

<p align="center">
  <a href="#first-working-automation-in-10-minutes">Quick setup</a> ·
  <a href="doc/部署与运维.md">Deployment and operations</a> ·
  <a href="doc/README.md">Documentation</a>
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

BubblePilot receives new-message events from BlueBubbles, archives only the chats you choose, matches triggers, and runs visual workflows. A workflow can load recent conversation context and images, call one or more OpenAI-compatible providers, search the web when needed, and safely reply to the original chat. When enabled, the same personas can also initiate idle conversations or send scheduled reminders.

- **Selective archiving:** unmonitored chats keep only the minimum metadata needed for discovery; message bodies are not archived.
- **Explainable automation:** inbound decisions, nodes, AI attempts, search tools, and outgoing delivery states are traceable in the Web UI.
- **No single AI dependency:** providers can Retry and Fallback in a fixed order, with automatic degradation after repeated failures.
- **Group-chat participants stay identifiable:** configure real names and nicknames for sender IDs already seen in each chat; AI receives all configured participant mappings for that chat.
- **Link cards become usable context:** prefer BlueBubbles metadata, safely fall back to public Open Graph, and retain bounded diagnostics.
- **Native multimodal models can understand images:** temporarily load current attachments, link-card images, and a bounded recent-image history under instance-wide safety limits, with records of image inputs and request states.
- **Your instance owns the data:** PostgreSQL is authoritative for messages, configuration, executions, and audit records.

Before upgrading to **3.1.0**, read the [upgrade guide](doc/部署与运维.md#从-300-升级到-310). This release adds standalone image generation, sandbox file/GIF replies, BlueBubbles message reconciliation, recurring scheduled tasks, and long-term retrieval performance upgrades, plus a persistent `bubblepilot-generated-images` volume. Back up the database, files, and encryption configuration together before upgrading.

## What you can build

[![BubblePilot highlights: memory, proactive chats, reminders, plugin sandboxes, and workflows](assets/preview/bubblepilot-highlights.svg)](assets/preview/bubblepilot-highlights.svg)

| Top 10 features | What you can do |
| --- | --- |
| Long-term chat memory | Find past conversations with semantic and keyword search, expand original messages, and query or count by participant and time. |
| Web search and page reading | Find current information through provider-hosted search or SearXNG, then read page content with configured MCP tools. |
| Image understanding | Understand current images and link cards, and inspect historical images on demand. |
| AI memes and media library | Manage images, GIFs, and collections; let AI choose and send a meme that fits the conversation. |
| Plugins, MCP, and sandboxes | Import compatible Git or ZIP plugins and load Skills and tools on demand; extend into page fetching, Python calculations, and file processing. |
| Visual workflows with personas | Give personas distinct names and arrange conditions, context, AI, and reply nodes on a canvas. |
| Proactive idle conversations | Let selected chats receive a proactive message after quiet periods, with quiet hours, quotas, and configurable guidance. |
| Scheduled chat reminders | Create, edit, or cancel reminders in natural language; the original persona sends them with context when due, scoped to chat and workflow. |
| Multiple models and fallback | Connect local or cloud OpenAI-compatible services with model routes, retries, and backup providers. |
| Agent tools and execution tracing | Combine tools across turns, read large results in chunks, and trace calls, model usage, reminder status, and message delivery. |

Plugins support a declarative subset of the Codex format. They do not execute scripts on the application host or support stdio, OAuth, or personal-app authorization. Once configured and authorized by an administrator, a separately deployed remote OpenSandbox service can execute isolated code; sandboxes are created, reused, and cleaned up per task. Idle conversations and scheduled reminders are off by default and enabled in existing workflows. These features describe the current source and Dev image; check release notes for stable-image availability.

Web search is optional. With it disabled, archiving, regular workflows, and non-search AI replies continue to work.

## How it works

![BubblePilot architecture](doc/architecture-overview.svg)

BlueBubbles remains the iMessage gateway. BubblePilot owns its monitoring rules, archive, workflows, execution history, and audit facts. Every message is normalized and deduplicated before BubblePilot checks the monitoring scope, matches triggers, and locks the workflow version, so a webhook redelivery cannot create a duplicate reply.

![BubblePilot message workflow](doc/message-workflow-flow.svg)

Chat context uses a base window and a buffer. At their combined threshold, the oldest buffer is removed from model input in one batch. Chat summaries are no longer generated or stored; image summaries, raw archives and history retrieval remain. Prefix stability may help provider caching but does not guarantee cache hits.


## Product preview

The workflow canvas is shown on the left; the complete node, AI provider, web-search, and outgoing-delivery trace is shown on the right. Click the image to view it at full resolution.

[![BubblePilot workflow canvas and execution trace](assets/preview/bubblepilot-usage.png)](assets/preview/bubblepilot-usage.png)

With native image input enabled, an AI bot can understand iMessage image attachments and link-card images. Images are fetched only for the current AI node and sent to a verified multimodal provider; the Agent can also retrieve historical images on demand. If loading fails, it can answer cautiously from existing text; failed image-bearing requests are reported rather than silently dropping the images.

<p align="center">
  <a href="assets/preview/bubblepilot-multimodal-chat.jpg"><img src="assets/preview/bubblepilot-multimodal-chat.jpg" width="960" alt="BubblePilot handling image understanding, web research, and contextual questions across several iMessage conversations" /></a>
</p>

<p align="center">BubblePilot handles image understanding, web research, and contextual questions across several real iMessage conversations.</p>

## First working automation in 10 minutes

A healthy container is only the first step. Complete the BlueBubbles, webhook, chat monitoring, AI route, and workflow steps in this order.

### Prerequisites

- A working [BlueBubbles Server](https://bluebubbles.app/) with its Server URL and REST API Password.
- A Linux host, NAS, or server with Git, Docker Engine, and Docker Compose v2.
- A webhook address that the BlueBubbles Server can reach. Use HTTPS on the public Internet or a controlled private network.
- For AI workflows, an OpenAI-compatible Base URL, model name, and API key.

### Recommended: let Codex assist with deployment

BubblePilot requires two management passwords, several independent secrets, a BlueBubbles webhook, a reverse proxy, chat monitoring, and an optional AI route. A container can be healthy while the product is still unusable, so using Codex App or Codex CLI to plan, configure, and verify the deployment is recommended.

Open this repository in Codex, or connect it to an SSH host that already has key-based access, then adapt this example:

```text
Deploy BubblePilot to the server below. First read AGENTS.md, README.md,
doc/部署与运维.md, and .env.example. Show me the plan and missing information
before making changes.

Server:
- OS: Ubuntu 24.04 amd64
- SSH: deploy@bubblepilot.example.com:22 (key-based access is configured)
- Deployment directory: /opt/bubblepilot
- Public URL: https://bubblepilot.example.com
- Reverse proxy: Caddy, already installed
- Docker Engine and Docker Compose v2 are installed
- Build from the current repository source

BlueBubbles:
- Server URL: http://192.0.2.10:1234
- Ask me to enter the REST API Password in a controlled terminal when needed
- The BlueBubbles Server can reach the BubblePilot webhook
- Discover the initial Chat GUID from the first webhook

Preferences:
- Retain message bodies for 90 days
- Enable web search
- AI API kind: OpenAI-compatible Responses API
- AI Base URL: https://api.example.com/v1
- Model: example-model
- Ask me to enter the API key in a controlled terminal when needed

Requirements:
1. Check OS, ports, DNS, HTTPS, Docker, and directory permissions first.
2. Generate every random secret independently and write it directly to a
   permission-restricted .env without printing it in replies or normal logs.
3. Pause for secure terminal input when the two different management passwords,
   BlueBubbles password, or AI key are needed. Store only password hashes.
4. Never ask me to paste an SSH private key, password, token, or API key into chat.
5. Configure HTTPS, disable webhook query-string logging, and do not expose
   PostgreSQL or SearXNG.
6. Validate Compose, start the stack, and check /health/ready.
7. Test BlueBubbles REST and return the webhook URL I must configure.
8. Do not enable chat monitoring, production workflows, or deletion without
   my explicit confirmation.
9. Finish with completed work, remaining Web UI steps, validation, and rollback.

Done when HTTPS login works, all containers are healthy, BlueBubbles REST works,
the webhook URL is ready, and no secret was printed. Wait for my confirmation
before enabling monitoring, the AI route, or the first workflow.
```

All addresses and accounts above are fictional. Codex can inspect the host, generate configuration, start services, validate health, and configure the proxy; you should still confirm real credentials and every action that enables production data collection or automation. Continue below for the manual method.

### 1. Download BubblePilot

```bash
git clone https://github.com/shigella520/BubblePilot.git
cd BubblePilot
cp .env.example .env
```

### 2. Generate secrets and password hashes

Generate a different random value for each setting:

```bash
for key in POSTGRES_PASSWORD API_ACCESS_TOKEN SETTINGS_ENCRYPTION_KEY BLUEBUBBLES_WEBHOOK_SECRET SEARXNG_SECRET; do
  printf '%s=' "$key"
  openssl rand -hex 32
done
```

The login password and sensitive-operation password must be different. Run the following command twice and save the final `scrypt$...` line from each run:

```bash
printf 'Password (input is hidden): ' >&2
IFS= read -r -s BUBBLEPILOT_PLAIN_PASSWORD
printf '\n' >&2
printf '%s' "$BUBBLEPILOT_PLAIN_PASSWORD" | \
  docker compose run --rm --no-deps --build --entrypoint node app dist/app/hash-password.js
unset BUBBLEPILOT_PLAIN_PASSWORD
```

### 3. Complete `.env`

Replace every `CHANGE_ME` value. The minimum required settings are:

| Setting                             | Value                                                                 |
| ----------------------------------- | --------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                 | The generated database password                                       |
| `DATABASE_URL`                      | The same database password inside the connection string               |
| `API_ACCESS_TOKEN`                  | A unique random management API compatibility token                    |
| `SETTINGS_ENCRYPTION_KEY`           | A unique stable key used to encrypt runtime credentials in PostgreSQL |
| `BLUEBUBBLES_WEBHOOK_SECRET`        | A unique random value used in the webhook URL                         |
| `BLUEBUBBLES_SERVER_URL`            | The BlueBubbles root URL, for example `http://192.0.2.10:1234`        |
| `BLUEBUBBLES_ACCESS_TOKEN`          | The BlueBubbles REST API Password                                     |
| `APP_LOGIN_PASSWORD_HASH`           | The first hash, enclosed in single quotes                             |
| `SENSITIVE_OPERATION_PASSWORD_HASH` | The second, different hash, enclosed in single quotes                 |
| `SEARXNG_SECRET`                    | A unique random value, required even while search is disabled         |

The password hashes contain `$`, so keep the single quotes:

```dotenv
APP_LOGIN_PASSWORD_HASH='scrypt$...'
SENSITIVE_OPERATION_PASSWORD_HASH='scrypt$...'
```

Optional settings:

- `MONITORED_CHAT_IDS`: comma-separated Chat GUIDs to monitor from the first event. If empty, discover chats through the webhook and enable them in the Web UI.
- `MESSAGE_RETENTION_DAYS`: archived bodies and attachment metadata are kept for 90 days by default. `0` explicitly accepts indefinite retention.
- `ENABLE_WEB_SEARCH`: defaults to `false` and acts as the deployment-level safety switch. Once enabled, manage retries, timeouts, result limits, and failure fallback from the AI page's global Web Search settings; saved changes apply immediately.
- `BUBBLEPILOT_IMAGE`: source deployments build locally. For a release deployment, pin `ghcr.io/shigella520/bubblepilot:3.1.0` instead of relying on `dev` or `latest`.

### 4. Start and check the stack

```bash
docker compose config
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:8080/health/ready
```

Only the Web application is bound to `127.0.0.1:8080`. PostgreSQL and SearXNG are not exposed to the host. Put Nginx, Caddy, or a controlled tunnel in front of BubblePilot before exposing it.

Open `http://127.0.0.1:8080` or your HTTPS domain and sign in with the original login password. Viewing messages, changing monitoring, and editing system settings require the separate sensitive-operation password.

### 5. Connect BlueBubbles

1. In BubblePilot, open **Settings**, complete sensitive verification, confirm the Server URL, token, and send method, then test the connection.
2. In BlueBubbles Server, create a webhook subscribed to `New Messages`.
3. Use this webhook URL:

```text
https://bubblepilot.example.com/api/v1/webhooks/bluebubbles?token=<BLUEBUBBLES_WEBHOOK_SECRET>
```

4. Send a test message from another account. If `MONITORED_CHAT_IDS` is empty, this first event discovers the chat without archiving its body.
5. Open **Messages** in BubblePilot, unlock sensitive actions, enable the chat, and send a second test message.

Disable query-string access logging for this webhook path. The secret is carried in the URL because BlueBubbles does not add a custom signing header. See [Deployment and operations](doc/部署与运维.md#连接-bluebubbles) for the complete network and BlueBubbles setup.

### 6. Configure an AI provider (optional)

1. Open **AI Provider** and add the API kind, Base URL, model, API key, and timeout.
2. Enable Function Calling, hosted search, or native image input only when the provider supports it, then run the independent capability tests.
3. Create a provider route with its candidate order, Fallback, Retry, degradation threshold, and cooldown.
4. For web search, set `ENABLE_WEB_SEARCH=true` and confirm that the page reports the search backend as ready.
5. For image understanding, first confirm that image input is verified for the provider, then enable the instance-wide native image setting on the same page. Workflow nodes need no image-specific configuration.

The API key is encrypted in PostgreSQL with `SETTINGS_ENCRYPTION_KEY` and is never returned by the UI, API, or logs.

### 7. Create the first workflow

Create a workflow and connect this minimal AI reply graph:

```text
Message Trigger → Load Context → AI Chat → Reply → End
```

1. Select a monitored chat in **Message Trigger**, set a keyword or prefix, and enable the trigger node.
2. To identify group-chat participants, open **Messages** and configure real names and nicknames for sender IDs already seen in the target chat. **Load Context** and **AI Chat** automatically use only mappings involved in the current window.
3. Add **Render Text** when fixed instructions, the current event, and upstream outputs must be combined; insert allowed Context values in its template editor and connect its `text` output downstream.
4. Select the provider route in **AI Chat** and set its prompt, output limits, and web-search policy.
5. Connect `AI Chat.text` to `Reply.text`, then connect each node's success edge.
6. Save the workflow, select **Enable** at the top, send a matching message, and inspect **Executions** for every node and the final reply state.

**Render Text** supports controlled references such as `{{context.event.message.text}}`, `{{context.event.message.senderId}}`, `{{context.history.participants}}`, and `{{context.outputs.<node-id>.<output-port>}}`. This is useful for combining fixed context with dynamic messages; participant identification normally requires no manual rendering.

For a fixed reply, use `Message Trigger → Reply → End` and skip AI configuration.

## Production checklist

- Use HTTPS or a controlled private network for BubblePilot and BlueBubbles traffic.
- Do not expose PostgreSQL or SearXNG, and do not log the webhook query string.
- Store `.env`, backups, and `SETTINGS_ENCRYPTION_KEY` securely; never rotate the encryption key accidentally during an upgrade.
- Review chat monitoring, message retention, and AI context limits.
- Follow the [operations runbook](doc/运维操作手册.md) to verify backups and deploy an exact image version.

See the [operations runbook](doc/运维操作手册.md) for backup, upgrade, and recovery procedures, and [Deployment and operations](doc/部署与运维.md) for configuration, version-specific requirements, and troubleshooting.

## Documentation

| Document                                                 | When to read it                                                                     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Documentation center](doc/README.md)                    | Browse all documentation and its authoritative scope                                |
| [Product and scope](doc/产品与范围.md)                   | Understand target users, delivered scope, acceptance criteria, and future direction |
| [Deployment and operations](doc/部署与运维.md)           | First-time setup, configuration, version migrations, and troubleshooting       |
| [Technical design](doc/技术设计.md)                      | Understand architecture, data boundaries, security, and module responsibilities     |
| [Events and workflow design](doc/事件与工作流设计.md)    | Understand triggers, nodes, AI routing, idempotency, and recovery semantics         |
| [API and configuration contracts](doc/接口与配置契约.md) | Look up APIs, permissions, environment variables, and machine-readable contracts    |
| [Development and release](doc/开发与发布.md)             | Local development, verification, migrations, branches, and release workflow         |

## License

BubblePilot is released under the [MIT License](LICENSE).
