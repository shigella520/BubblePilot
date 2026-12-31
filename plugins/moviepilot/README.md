# bubblepilot-moviepilot

BubblePilot 专用的 MoviePilot v3 薄封装 MCP 适配服务与便携插件包。

## 为什么采用薄封装适配层

- MoviePilot v3 原生 MCP 将 200+ REST 操作折叠进单个 `moviepilot_api` 工具，Schema 超过 256 KiB 且包含自定义 JSON Schema 关键字，同时无法按读写/高危做精细授权。
- 本适配层仅暴露 19 个强类型、字段裁剪后的业务工具，并显式标注 `_meta["bubblepilot/risk"]`（`read` / `write` / `destructive`），配合 BubblePilot「能力授权 → 外部插件授权」按工作流 × 聊天 × 行为分层灵活放行。
- MoviePilot 后端 `DELETE /api/v1/history/transfer` 为单条同步接口；本适配层额外封装了全局串行排队（默认全局并发 1）的后台批量清理作业（`mp_batch_delete_transfer_history` + `mp_get_cleanup_job`），多批作业自动共享同一全局队列避免压垮 MoviePilot 或触发同目录删文件竞态，并内置超时后幂等复核与有限重试，批量删整季剧集时 `< 1s` 返回 `jobId`，避免阻塞 AI 节点的工具调用预算。
- 支持可选的 **Jellyfin 直连只读旁路**（配置 `JELLYFIN_BASE_URL`、`JELLYFIN_API_KEY`、`JELLYFIN_USER`）：不改动 MoviePilot 管理员管理链路、不给家庭成员账号提权，即可直接读取指定 Jellyfin 用户的正在追进度、下一集与最近已看完记录，并聚合至单集层为 `mp_get_cleanup_candidates` 提供精确的观看四态（`completed` / `abandoned` / `in_progress` / `never_watched`）与停看天数；配合 `mp_prepare_cleanup` 一次批量收齐待删 `historyIds` 与近期观看防误删预警。

## 工具分层清单

- **只读（`read`，12 个）**：`mp_search_media`、`mp_get_media_detail`、`mp_check_library`、`mp_get_library_stats`、`mp_get_cleanup_candidates`、`mp_prepare_cleanup`、`mp_get_watch_history`、`mp_list_latest_library`、`mp_list_subscriptions`、`mp_list_active_downloads`、`mp_list_transfer_history`、`mp_get_cleanup_job`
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
