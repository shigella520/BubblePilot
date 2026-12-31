<p align="center">
  <a href="https://bubblepilot-doc.jianyutan.com/"><img src="assets/brand/bubblepilot-icon.png" width="88" alt="BubblePilot" /></a>
</p>

<h1 align="center">BubblePilot</h1>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="README.md">简体中文</a> ·
  <strong>繁體中文</strong>
</p>

<p align="center"><strong>在 iMessage 裡查家電、訂閱電影、聽群組日報。</strong></p>

<p align="center">
  <a href="https://bubblepilot-doc.jianyutan.com/">官網</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/#scenarios">情境示範</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/guide/quickstart">快速部署</a> ·
  <a href="https://bubblepilot-doc.jianyutan.com/guide/">使用文件</a>
</p>

<p align="center">
  <a href="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml"><img src="https://github.com/shigella520/BubblePilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/shigella520/BubblePilot/releases"><img src="https://img.shields.io/github/v/release/shigella520/BubblePilot" alt="GitHub Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-287cbf" alt="MIT License" /></a>
  <a href="https://linux.do"><img src="https://img.shields.io/badge/LINUX-DO-FFB003?logo=linux&amp;logoColor=white" alt="LINUX DO" /></a>
</p>

BubblePilot 是一套自架的 iMessage 助手。[BlueBubbles](https://bluebubbles.app/) 在 Mac 上收發訊息，BubblePilot 在你的伺服器上封存指定對話、執行工作流程，再將結果傳回原對話。家人直接使用內建的「訊息」就能參與。

[![官網模擬對話：在家庭群組傳語音找電影，確認後透過 MoviePilot 訂閱。點選圖片查看五個情境。](assets/preview/bubblepilot-scenarios.png)](https://bubblepilot-doc.jianyutan.com/#scenarios)

## 從一句話開始

| 在對話裡問 | 設定完成後，小泡能做什麼 |
| --- | --- |
| 「出門忘了看，冷氣關了嗎？」 | 透過 [Home Assistant](plugins/home-assistant/README.md) 以唯讀方式查詢裝置狀態和歷史紀錄。 |
| 「週五傍晚提醒大家挑電影。」 | 設定週期提醒，屆時透過 [MoviePilot](plugins/moviepilot/README.md) 查詢新入庫的影片。家庭群組可訂閱，刪除權限另行管理。 |
| 「昨天群組裡約好幾點集合？」 | 從已授權的對話封存中找出原文。也能定時產生摘要，串接 ParrotBox 製作[粵語語音日報](https://bubblepilot-doc.jianyutan.com/guide/memory-and-schedules)。 |

在[視覺化工作流程](assets/preview/bubblepilot-usage.png)中設定觸發條件、模型和回覆方式。依工作流程與對話[分配外掛權限](https://bubblepilot-doc.jianyutan.com/guide/plugins-and-permissions)，逐步查看執行紀錄。以上示範以 `main` 原始碼為準，外掛與服務需另行設定。使用發行版請核對[版本說明](https://github.com/shigella520/BubblePilot/releases)。

## 能力全景

[![BubblePilot 核心能力全景：雙軌長期記憶、家庭生態外掛、讀/寫/危多維授權、定時提醒與語音日報、多模態看聽畫說、開放 MCP 外掛生態與沙箱、多模型路由、AI 表情包、視覺化工作流程、Agent 協作與全程可追溯](assets/preview/bubblepilot-highlights.svg)](https://bubblepilot-doc.jianyutan.com/)

## 外掛生態

BubblePilot 採用**宣告式外掛包 + Streamable HTTP MCP** 架構，主程式絕不直接執行任意外掛腳本；所有工具依**唯讀 / 寫入 / 高危**自動分層，可在「外掛與表情包 → 授權策略」中依**工作流程 × 對話**精細控權。

| 外掛 | 核心能力 | 接入形態 | 風險分層 |
| --- | --- | --- | --- |
| [**Home Assistant**](plugins/home-assistant/README.md) | 即時查詢家電狀態、歷史紀錄與能耗統計，自動過濾敏感實體 | 倉庫內建 · 薄封裝唯讀容器 | 唯讀 |
| [**MoviePilot**](plugins/moviepilot/README.md) | 找片、查 Jellyfin 媒體庫、自然語言訂閱與背景批次清理 | 倉庫內建 · 薄封裝轉接容器 | 唯讀 · 寫入 · 高危 |
| [**OpenSandbox**](plugins/opensandbox/README.md) | 隔離 Python 沙箱運算、附件解析、SVG 圖表 / GIF 動圖回傳 | 倉庫內建 · 獨立沙箱服務 | 唯讀 · 寫入 · 高危 |
| [**Image Gen**](plugins/image-gen/README.md) | AI 生圖與多圖參考修圖，內建配額限流並原圖傳回 iMessage | 倉庫內建 · 獨立生圖容器 | 寫入 |
| [**Firecrawl**](plugins/firecrawl/README.md) | 按需擷取公開網頁內文，補強聯網搜尋結果 | 倉庫內建 · 遠端 MCP（免容器） | 唯讀 |
| [**ParrotBox**](https://github.com/shigella520/ParrotBox) | 將群組日報、週報或長文一鍵產出含 AI 封面與電台語音的分享頁 | 伴生專案 · 獨立自架 MCP | 唯讀 · 寫入 · 高危 |
| [**LinkPeek**](https://github.com/shigella520/LinkPeek) | 自架連結預覽與內文提取代理，支援中繼資料快取與摘要 | 伴生專案 · 獨立自架 MCP | 唯讀 |

除上述官方與伴生外掛外，任何標準 Streamable HTTP MCP 服務搭配宣告式 `plugin.json` / `mcp.json` / `SKILL.md` 皆可透過 Git 或 ZIP 匯入。詳細設定與 AI 代配提示詞請見[外掛與三色權限指南](https://bubblepilot-doc.jianyutan.com/guide/plugins-and-permissions)與[進階外掛教學](https://bubblepilot-doc.jianyutan.com/guide/advanced-plugins)。

## 如何運作

[![BubblePilot 全景運作機制總覽](doc/runtime-mechanism-overview.png)](doc/runtime-mechanism-overview.png)

BubblePilot 採用 TypeScript 開發的模組化單體架構。Fastify 接收 Webhook，程序內的佇列負責排程工作流程，PostgreSQL 保存對話封存、工作流程設定、三層記憶與執行紀錄。

1. **入站與豐富化**　BlueBubbles 轉接器將事件轉成統一訊息信封，入庫後立即回傳 `202`，並以每 60 秒 ROWID 補錄對帳防漏；僅封存已開啟監聽的對話內文，連結預覽、圖片摘要、向量索引與語音轉錄採非同步處理。
2. **驅動與編排**　支援被動訊息（含引用 Bot 直喚）、閒置主動交流與定時提醒三路驅動；通道級並行閘控避免慢請求阻塞，工作流程凍結定義快照，結合三層記憶、XML 來源隔離與 Prompt Cache 穩定前綴呼叫多模型路由與有界預算的 Agent 工具（呼叫前再次檢查工作流程與對話權限）。
3. **回覆與追蹤**　每則回覆以「執行 ID + 回覆節點 ID」冪等識別，先確認文字再傳送表情或附件；若閘道逾時而無法確認是否已傳送，系統會標記為 `unknown`，避免重試時重複傳送。

[運作機制向量圖 (SVG)](doc/runtime-mechanism-overview.svg) · [技術設計](doc/技术设计.md) · [事件與工作流程](doc/事件与工作流设计.md) · [API 與設定](doc/接口与配置契约.md)

## 完成第一次回覆

準備一台能正常收發 iMessage 的 Mac（已執行 BlueBubbles Server），以及裝有 Git、Docker 和 Compose v2 的 NAS 或 Linux 主機。**可以先用固定回覆測試收發，無需模型金鑰。**

1. 依[快速部署指南](https://bubblepilot-doc.jianyutan.com/guide/quickstart)設定 `.env`、獨立金鑰與兩組不同的密碼雜湊。啟動服務，確認 `/health/ready` 回傳 200。指南附有可複製給 AI 助手的部署提示詞。
2. 在設定頁驗證 BlueBubbles 連線，再[訂閱 New Messages](doc/部署与运维.md#连接-bluebubbles)。確認 Mac 能存取 Webhook，反向代理不記錄查詢字串。
3. 從另一個帳號傳送測試訊息。在訊息頁完成二次驗證，只開啟測試對話的監聽。若未預設監聽，第一則訊息僅用來發現對話，不保存內文。
4. 連接 **收到訊息 → 傳送回覆 → 結束**。只選擇該對話，啟用觸發器，將關鍵字設為 `ping`，固定回覆設為 `pong`。儲存並啟用工作流程，再從另一個帳號傳送 `ping`，確認收到 `pong` 並檢查執行紀錄。需要 AI 時再[設定模型路由與上下文](doc/部署与运维.md#配置-ai-与工作流)。

**隱私與升級**　封存、工作流程與稽核紀錄存放在自己的 PostgreSQL。外部模型、語音轉錄或分享服務可能收到相關訊息與附件。啟用前請確認參與者知情、監聽範圍與保留期限。

升級前請[備份資料庫、檔案與加密設定](doc/运维操作手册.md)，從 3.1.0 升級請先查看 [3.2.0 升級說明](doc/部署与运维.md#从-310-升级到-320)（從 3.0.0 跨版本升級另請留意 [3.1.0 新增的圖片儲存卷](doc/部署与运维.md#从-300-升级到-310)）。

[部署與疑難排解](doc/部署与运维.md) · [技術文件](doc/README.md) · [參與開發](CONTRIBUTING.md) · [安全回報](SECURITY.md) · [MIT 授權](LICENSE)
