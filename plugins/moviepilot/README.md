# bubblepilot-moviepilot

BubblePilot 专用的 MoviePilot v3 薄封装 MCP 适配服务与便携插件包。

## 为什么采用薄封装适配层

- MoviePilot v3 原生 MCP 将 200+ REST 操作折叠进单个 `moviepilot_api` 工具，Schema 超过 256 KiB 且包含自定义 JSON Schema 关键字，同时无法按读写/高危做精细授权。
- 本适配层仅暴露 17 个强类型、字段裁剪后的业务工具，并显式标注 `_meta["bubblepilot/risk"]`（`read` / `write` / `destructive`），配合 BubblePilot「插件 → 授权策略」按工作流 × 聊天 × 行为分层灵活放行。
- MoviePilot 后端 `DELETE /api/v1/history/transfer` 为单条同步接口；本适配层额外封装了受控并发的后台批量清理作业（`mp_batch_delete_transfer_history` + `mp_get_cleanup_job`），批量删整季剧集时 `< 1s` 返回 `jobId`，避免阻塞 AI 节点的工具调用预算。

## 工具分层清单

- **只读（`read`，10 个）**：`mp_search_media`、`mp_get_media_detail`、`mp_check_library`、`mp_get_library_stats`、`mp_get_cleanup_candidates`、`mp_list_latest_library`、`mp_list_subscriptions`、`mp_list_active_downloads`、`mp_list_transfer_history`、`mp_get_cleanup_job`
- **写入（`write`，4 个）**：`mp_add_subscription`、`mp_search_subscription`、`mp_update_subscription`、`mp_redo_transfer`
- **高危（`destructive`，3 个）**：`mp_delete_subscription`、`mp_delete_transfer_history`、`mp_batch_delete_transfer_history`

## 部署与导入

1. 复制 `deploy/.env.example` 为 `.env`，填入 `MP_BASE_URL`、`MP_API_TOKEN` 和随机生成的 `MCP_BEARER_TOKEN`（至少 24 位）。
2. 确保外部 Docker 网络 `bubblepilot_mcp` 已存在后运行 `docker compose -f deploy/compose.yaml up -d`。
3. 在 BubblePilot 控制台「插件 → 安装插件」导入 `plugins/moviepilot/plugin`，勾选允许内网地址、鉴权方式选 `Bearer` 并填入 `MCP_BEARER_TOKEN`，测试连接并批准工具。
4. 前往「插件 → 授权策略」，按工作流与聊天分别授权 `只读` / `写入` / `高危` 层级。

## 本地验证

```bash
pnpm mp:verify
docker compose --env-file plugins/moviepilot/deploy/.env.example -f plugins/moviepilot/deploy/compose.yaml config --quiet
docker build -f plugins/moviepilot/server/Dockerfile -t bubblepilot-moviepilot-mcp:local .
```
