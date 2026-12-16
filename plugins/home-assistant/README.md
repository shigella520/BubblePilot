# Home Assistant 只读插件（bubblepilot-home-assistant）

用于将自托管 Home Assistant 以**严格只读**方式接入 BubblePilot（支持群聊共享使用），提供设备实时状态、近期历史和长期统计查询，不实现任何设备控制或写入接口。

## 目录结构

| 路径 | 作用 |
| --- | --- |
| `plugin/` | BubblePilot 插件包：`plugin.json`、`mcp.json`、`skills/query-home-assistant/SKILL.md` |
| `server/` | Streamable HTTP MCP 适配器（Node 22 + TypeScript，仅封装 HA 只读 GET/WebSocket 接口与群聊隐私过滤） |
| `deploy/` | Dockge / Docker Compose 部署清单与环境变量模板 |

## 提供的只读工具

所有工具均声明 `readOnlyHint: true`，服务端代码中不包含任何 `POST /api/services/*` 或状态写入路径：

| 工具 | 说明 |
| --- | --- |
| `ha_list_areas` | 列出区域及各区域可见实体数量与域分布 |
| `ha_search_entities` | 按关键词、区域、域检索可见实体，返回精简状态摘要（最多 30 条） |
| `ha_get_states` | 批量查询 1～20 个指定 `entity_id` 的实时状态与脱敏属性 |
| `ha_get_history` | 查询 1～5 个实体的近期状态变化历史（受 `HA_HISTORY_MAX_DAYS` 与单实体采样上限约束） |
| `ha_get_statistics` | 通过 HA WebSocket `recorder/statistics_during_period` 查询长期聚合统计（`5minute`/`hour`/`day`/`week`/`month`） |

## 群聊隐私保护

- **默认屏蔽域**：`person`、`device_tracker`、`camera`、`lock`、`alarm_control_panel`、`notify`、`update`、`button`、`script`、`scene`、`automation`、`tts`、`stt`、`conversation`、`zone`。
- **默认屏蔽关键词**：`ikuai`、`bluebubbles`、`token`、`password`、`secret`、`api_key`、`ip_address`、`public_ip`、`wan_ip`、`mac_address`、`gps`、`latitude`、`longitude`、`geocoded`、`location`、`ssid`、`bssid`、`phone_number`、`imei`。
- **属性脱敏**：自动移除经纬度、IP、MAC、令牌、头像图片 URL 等隐私属性，并裁剪超长或嵌套噪声字段。
- 可通过 `HA_ALLOWED_DOMAINS`、`HA_DENIED_DOMAINS`、`HA_DENIED_ENTITY_PATTERNS`、`HA_ALLOWED_ENTITIES`、`HA_DENIED_ENTITIES` 按需微调。

## 部署与接入

1. 在 Home Assistant 网页端创建专用账号（建议非管理员），签发一个 Long-Lived Access Token。
2. 在 NAS Dockge 新建栈（例如 `home-assistant-mcp`），填入 `deploy/compose.yaml`，参照 `deploy/.env.example` 配置 `HA_BASE_URL`、`HA_ACCESS_TOKEN` 与随机 `MCP_BEARER_TOKEN`（至少 24 字符）。
3. 确认容器接入 `bubblepilot_mcp`（别名 `home-assistant-mcp`）与默认出口网络，不对外发布宿主机端口。
4. 在 BubblePilot 控制台通过 Git 导入 `plugins/home-assistant/plugin`，连接配置勾选「允许内网地址」、鉴权选 `Bearer` 并填入 `MCP_BEARER_TOKEN`，审批 5 个只读工具后绑定到目标工作流。

## 本地验证

```sh
pnpm ha:verify
docker compose --env-file plugins/home-assistant/deploy/.env.example -f plugins/home-assistant/deploy/compose.yaml config --quiet
docker build -f plugins/home-assistant/server/Dockerfile -t bubblepilot-home-assistant-mcp:local .
```
