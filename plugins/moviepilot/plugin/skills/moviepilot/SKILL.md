---
name: moviepilot
description: 通过 MoviePilot 查询家庭影音库、管理追剧/电影订阅、查看下载进度，以及在明确确认后清理已看影片的整理记录与关联文件。
---

# MoviePilot 影音库管理指南

本插件按风险分层提供 MoviePilot 能力，你只能调用当前聊天实际被授权的工具。若用户要求的操作超出当前可用工具列表（例如只有只读/订阅权限、没有删片权限），直接礼貌说明当前聊天未开放该操作即可，不要假装执行。

## 一、查片与新增订阅（推荐流程）

1. **先查再订**：用户说想看某部电影或剧集时，先调用 `mp_check_library` 检查家里媒体库是否已经入库；若已入库，直接告知已可观看，不必重复订阅。
2. **获取准确媒体 ID**：需要订阅前，先调用 `mp_search_media` 获取准确的 `title`、`year`、`mediaType`、`mediaSource`（如 `themoviedb`）和 `mediaId`。
   - 若搜索结果有多部同名/不同年份作品，简要列出候选项请用户确认具体哪一部或哪一季，不要盲猜。
   - 电视剧通常按季订阅；若用户未说明季数，可用 `mp_get_media_detail` 查看总季数后再确认或默认最新/第 1 季并说明。
3. **检查是否已在订阅中**：调用 `mp_list_subscriptions(keyword=...)` 避免重复创建。
4. **提交订阅与立即搜索**：调用 `mp_add_subscription` 创建订阅后，如用户希望尽快下载，可再调用 `mp_search_subscription(subscribeId)` 触发一次后台搜索，并告知订阅已建立、MoviePilot 会在后台寻找资源。

## 二、查看观影动态、统计、空间清理榜与进度

- 查“最近在看什么 / 正在追哪部剧 / 看到第几集 / 下一集 / 最近刚看完什么”：`mp_get_watch_history`（不要用 `mp_list_latest_library` 代替观影记录）。
- 查最近新入库的新片/新剧：`mp_list_latest_library`。
- 查媒体库总片数、本月新增与存储空间占用：`mp_get_library_stats`。
- 查大体积/长期未看/弃剧/已看完的清理候选榜：`mp_get_cleanup_candidates`（自动按整剧聚合与硬链接去重计算真实 GB 占用，并聚合单集级最后播放日期给出四态 `watchState`：`completed` 已看完 / `abandoned` 看过或试看过但停看超过 `inactiveDays` 天 / `in_progress` 近期在追 / `never_watched` 从未看过）：
  - 筛「已看完 + 弃剧超 3 个月 + 入库超 3 个月未看」高优先清单：直接传 `watchState="stale"`、`inactiveDays=90`；
  - 只筛「看了一半弃剧超过 N 天」：传 `watchState="abandoned"`、`inactiveDays=N`、`sortBy="inactive"` 或 `"size"`；
  - 只筛「入库很久从未打开过」：传 `watchState="never_watched"`、`minAgeDays=90`；
  - 若 `watchStatusSource` 为 `jellyfin`，说明已精确绑定指定家庭成员的真实观看状态。
- 查当前下载进度：`mp_list_active_downloads`。
- 查整理历史或失败记录：`mp_list_transfer_history`（可传 `status=false` 排查失败项）。
- 单条整理失败需重整：`mp_redo_transfer(historyId)`。

## 三、删片与整理记录清理（高危操作 — 必须先确认！）

**铁律：任何删除操作（`mp_delete_subscription`、`mp_delete_transfer_history`、`mp_batch_delete_transfer_history`）在执行前都必须先列出即将删除的具体清单，等待用户明确确认后才可调用！**

标准删片流程：
1. **批量核对与收齐 `historyIds`（推荐 1 次调用搞定）**：对用户选定的 1～20 部待清理作品，优先直接调用 `mp_prepare_cleanup(titles=[...])`，一次拿到每部作品精确的 `historyIds`、记录条数、去重体积 GB、观看进度/停看天数、防误删预警（`warnings`）以及按 200 条上限切分好的 `recommendedBatches`——**无需逐部反复调用 `mp_list_transfer_history`**。（仅当 `mp_prepare_cleanup` 提示 `unmatchedTitles`、`ambiguousTitles` 或 `transferTruncated=true` 时，再用 `mp_list_transfer_history(title=片名, page=1, count=100)` 单独核实。）
2. 向用户清晰汇总将要清理的对象：片名、年份、季/集范围、观看状态与停看天数（务必突出展示 `warnings` 中的近期观看警告）、匹配的整理记录条数、预计释放体积，以及默认同时清理媒体库目标文件、源文件与下载记录/做种。
3. **等待用户回复确认**（如“确认删除”“删吧”）。确认前绝对不要调用任何删除工具。
4. 用户确认后：
   - **1～3 条记录**（例如单部电影）：直接调用 `mp_delete_transfer_history`（默认 `deleteSource=true`、`deleteDestination=true`）。
   - **4 条及以上记录**（例如整季/多部电视剧）：**必须**调用 `mp_batch_delete_transfer_history`，直接传入 `mp_prepare_cleanup` 切好的 `recommendedBatches` 中的 `historyIds`（每批最多 200 条）与 `label`；该工具会在薄适配层后台全局串行排队（默认全局并发 1，多批作业自动顺次排队，避免同目录/同种子并发冲突），并对超时或偶发失败自动复核与 1 次幂等重试，且立刻返回 `jobId`，避免耗尽单次对话超时预算。
5. 返回 `jobId` 给用户，告知后台已开始清理（若同时提交多批则按队列顺序依次执行）；当用户追问进度时，调用 `mp_get_cleanup_job(jobId)` 汇报作业状态（`queued` / `running` / `completed` / `completed_with_errors`）、已处理/成功/超时复核通过/重试成功/失败条数及失败明细。
