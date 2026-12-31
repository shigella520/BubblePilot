import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  CleanupCandidateCache,
  filterCleanupCandidates,
  prepareCleanupPlan,
  summarizeWatchStates,
} from "./cleanup-candidates.js";
import type { CleanupJobManager } from "./cleanup-jobs.js";
import type { MpServerConfig } from "./config.js";
import { isMpAdapterError } from "./errors.js";
import type { JellyfinClient } from "./jellyfin-client.js";
import {
  normalizeMediaSource,
  normalizeMediaType,
  type MpClient,
} from "./mp-client.js";

export type Logger = (entry: Record<string, unknown>) => void;

export const jsonLogger: Logger = (entry) => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...entry }));
};

export interface ToolDeps {
  client: MpClient;
  jellyfin?: JellyfinClient;
  cleanupJobs: CleanupJobManager;
  candidateCache?: CleanupCandidateCache;
  config: MpServerConfig;
  log: Logger;
}

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const RISK_READ = { "bubblepilot/risk": "read" } as const;
const RISK_WRITE = { "bubblepilot/risk": "write" } as const;
const RISK_DESTRUCTIVE = { "bubblepilot/risk": "destructive" } as const;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map((item) => asRecord(item)) : [];
}

function unwrapData(raw: unknown): unknown {
  const rec = asRecord(raw);
  return "data" in rec ? rec.data : raw;
}

function pickStr(
  rec: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return undefined;
}

function pickNum(
  rec: Record<string, unknown>,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return undefined;
}

function pickBool(
  rec: Record<string, unknown>,
  ...keys: string[]
): boolean | undefined {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "boolean") return v;
  }
  return undefined;
}

function formatJson(payload: Record<string, unknown>) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function formatError(cause: unknown, tool: string, log: Logger) {
  if (isMpAdapterError(cause)) {
    log({ event: "tool_error", tool, code: cause.code });
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: {
              code: cause.code,
              message: cause.message,
              ...(cause.detail ? { detail: cause.detail } : {}),
            },
          }),
        },
      ],
    };
  }
  log({
    event: "tool_error",
    tool,
    code: "MP_UPSTREAM_ERROR",
    message: cause instanceof Error ? cause.message : "unknown error",
  });
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: {
            code: "MP_UPSTREAM_ERROR",
            message:
              cause instanceof Error ? cause.message : "Unexpected error",
          },
        }),
      },
    ],
  };
}

function projectMediaItem(item: Record<string, unknown>) {
  return {
    title: pickStr(item, "title", "en_title"),
    originalTitle: pickStr(item, "original_title"),
    year: pickStr(item, "year"),
    type: pickStr(item, "type"),
    mediaSource: pickStr(item, "media_source", "source"),
    mediaId: pickStr(item, "media_id", "tmdb_id", "douban_id", "bangumi_id"),
    voteAverage: pickNum(item, "vote_average"),
    overview: pickStr(item, "overview")?.slice(0, 220),
    numberOfSeasons: pickNum(item, "number_of_seasons"),
  };
}

function projectSubscription(item: Record<string, unknown>) {
  return {
    id: pickNum(item, "id"),
    name: pickStr(item, "name"),
    year: pickStr(item, "year"),
    type: pickStr(item, "type"),
    season: pickNum(item, "season"),
    state: pickStr(item, "state"),
    mediaSource: pickStr(item, "media_source"),
    mediaId: pickStr(item, "media_id"),
    totalEpisode: pickNum(item, "total_episode"),
    completedEpisode: pickNum(item, "completed_episode"),
    lackEpisode: pickNum(item, "lack_episode"),
    quality: pickStr(item, "quality"),
    resolution: pickStr(item, "resolution"),
    bestVersion: Boolean(item.best_version),
    username: pickStr(item, "username"),
    date: pickStr(item, "date"),
    lastUpdate: pickStr(item, "last_update"),
  };
}

function projectTransferRecord(item: Record<string, unknown>) {
  return {
    id: pickNum(item, "id"),
    title: pickStr(item, "title"),
    year: pickStr(item, "year"),
    type: pickStr(item, "type"),
    seasons: pickStr(item, "seasons"),
    episodes: pickStr(item, "episodes"),
    mode: pickStr(item, "mode"),
    status: pickBool(item, "status"),
    src: pickStr(item, "src"),
    dest: pickStr(item, "dest"),
    mediaSource: pickStr(item, "media_source"),
    mediaId: pickStr(item, "media_id"),
    downloadHash: pickStr(item, "download_hash"),
    date: pickStr(item, "date"),
    errmsg: pickStr(item, "errmsg"),
  };
}

function projectDownloadItem(item: Record<string, unknown>) {
  const media = asRecord(item.media);
  return {
    hash: pickStr(item, "hash"),
    title: pickStr(item, "title"),
    name: pickStr(item, "name"),
    downloader: pickStr(item, "downloader"),
    state: pickStr(item, "state"),
    progress: pickNum(item, "progress"),
    size: pickNum(item, "size"),
    dlspeed: pickStr(item, "dlspeed"),
    upspeed: pickStr(item, "upspeed"),
    leftTime: pickStr(item, "left_time"),
    mediaTitle: pickStr(media, "title"),
    mediaEpisode: pickStr(media, "episode"),
  };
}

function projectLibraryItem(item: Record<string, unknown>) {
  return {
    id: pickStr(item, "id", "item_id"),
    title: pickStr(item, "title", "name"),
    subtitle: pickStr(item, "subtitle"),
    type: pickStr(item, "type"),
    year: pickStr(item, "year"),
    server: pickStr(item, "server"),
    link: pickStr(item, "link"),
  };
}

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const { client, jellyfin, cleanupJobs, config, log } = deps;
  const candidateCache = deps.candidateCache ?? new CleanupCandidateCache();

  async function runTool(
    name: string,
    fn: () => Promise<Record<string, unknown>>,
  ) {
    const start = Date.now();
    try {
      const result = await fn();
      log({ event: "tool_ok", tool: name, durationMs: Date.now() - start });
      return formatJson(result);
    } catch (cause) {
      return formatError(cause, name, log);
    }
  }

  // ==================== READ TOOLS (8) ====================

  server.registerTool(
    "mp_search_media",
    {
      description:
        "在 MoviePilot 搜索影视条目元数据（电影/电视剧），获取准确的 mediaSource、mediaId、年份与季数，供查库或创建订阅使用。",
      inputSchema: {
        title: z.string().trim().min(1).max(120).describe("影视名称关键词"),
        page: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("页码，默认 1"),
        count: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("每页条数，默认 8"),
        mediaSource: z
          .string()
          .trim()
          .max(40)
          .optional()
          .describe("可选数据源，如 themoviedb / douban / bangumi"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_search_media", async () => {
        const raw = await client.searchMedia({
          title: args.title,
          page: args.page ?? 1,
          count: args.count ?? 8,
          ...(args.mediaSource ? { mediaSource: args.mediaSource } : {}),
        });
        const unwrapped = unwrapData(raw);
        const rawList = Array.isArray(unwrapped)
          ? asArray(unwrapped)
          : asArray(asRecord(unwrapped).results ?? asRecord(unwrapped).items);
        return {
          query: args.title,
          count: rawList.length,
          items: rawList.slice(0, 20).map(projectMediaItem),
        };
      }),
  );

  server.registerTool(
    "mp_get_media_detail",
    {
      description:
        "获取指定电影或电视剧的详细元数据（简介、评分、季信息、年份等）。需先从 mp_search_media 获得 mediaId 与 mediaSource。",
      inputSchema: {
        mediaId: z.string().trim().min(1).max(80).describe("数据源原生媒体 ID"),
        mediaSource: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .default("themoviedb")
          .describe("数据源，例如 themoviedb（tmdb）、douban、bangumi"),
        mediaType: z
          .string()
          .trim()
          .min(1)
          .max(20)
          .describe("类型：电影 / 电视剧（或 movie / tv）"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_get_media_detail", async () => {
        const raw = await client.getMediaDetail({
          mediaId: args.mediaId,
          mediaSource: args.mediaSource,
          typeName: args.mediaType,
        });
        const rec = asRecord(unwrapData(raw));
        const seasons = asArray(rec.season_info ?? rec.seasons).map((s) => ({
          seasonNumber: pickNum(s, "season_number"),
          name: pickStr(s, "name"),
          episodeCount: pickNum(s, "episode_count"),
          airDate: pickStr(s, "air_date"),
        }));
        return {
          ...projectMediaItem(rec),
          status: pickStr(rec, "status"),
          runtime: pickNum(rec, "runtime"),
          seasons,
        };
      }),
  );

  server.registerTool(
    "mp_check_library",
    {
      description:
        "查询本地媒体库（Emby/Jellyfin/Plex）是否已入库某部电影或剧集，支持按关键词模糊检索以及按精确 mediaId 检查本地存在状态。",
      inputSchema: {
        keyword: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe("片名关键词，用于检索媒体服务器"),
        year: z.string().trim().max(10).optional().describe("可选发行年份"),
        mediaType: z
          .string()
          .trim()
          .max(20)
          .optional()
          .describe("可选类型：电影 / 电视剧 / movie / tv"),
        mediaSource: z
          .string()
          .trim()
          .max(40)
          .optional()
          .describe("可选数据源，如 themoviedb"),
        mediaId: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe("可选媒体 ID，用于精确检查本地入库"),
        season: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe("可选季号"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_check_library", async () => {
        const [searchRaw, existsRaw] = await Promise.all([
          client.searchMediaServer(args.keyword).catch(() => null),
          client
            .checkMediaServerExists({
              title: args.keyword,
              ...(args.year ? { year: args.year } : {}),
              ...(args.mediaType ? { mtype: args.mediaType } : {}),
              ...(args.mediaSource ? { mediaSource: args.mediaSource } : {}),
              ...(args.mediaId ? { mediaId: args.mediaId } : {}),
              ...(args.season !== undefined ? { season: args.season } : {}),
            })
            .catch(() => null),
        ]);
        const matches = asArray(unwrapData(searchRaw))
          .slice(0, 20)
          .map(projectLibraryItem);
        const existsObj = asRecord(unwrapData(existsRaw));
        const item = asRecord(existsObj.item);
        const hasExactItem = Object.keys(item).length > 0;
        return {
          keyword: args.keyword,
          existsInLocalIndex: hasExactItem,
          ...(hasExactItem
            ? {
                localItem: {
                  title: pickStr(item, "title"),
                  year: pickStr(item, "year"),
                  server: pickStr(item, "server"),
                  itemType: pickStr(item, "item_type"),
                  seasons: item.seasons,
                },
              }
            : {}),
          mediaServerMatchesCount: matches.length,
          mediaServerMatches: matches,
        };
      }),
  );

  server.registerTool(
    "mp_get_library_stats",
    {
      description:
        "获取媒体库总览统计：电影部数、剧集部数、总集数、本月新增、各媒体库分类数量以及 NAS 媒体存储占用（总容量/已用/剩余/百分比）。",
      inputSchema: {
        server: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe("可选指定媒体服务器名称；省略时汇总全部或选用默认服务器"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_get_library_stats", async () => {
        const [statRaw, storageRaw, clientsRaw] = await Promise.all([
          client.getDashboardStatistic(args.server),
          client.getDashboardStorage().catch(() => null),
          client.listMediaServerClients().catch(() => null),
        ]);

        const stat = asRecord(unwrapData(statRaw));
        const storage = asRecord(unwrapData(storageRaw));
        const clients = asArray(unwrapData(clientsRaw))
          .map((c) => pickStr(c, "name"))
          .filter((v): v is string => Boolean(v));
        const targetServer = args.server?.trim() || clients[0];

        let libraries: Array<{
          name?: string;
          type?: string;
          itemCount?: number;
        }> = [];
        if (targetServer) {
          const libRaw = await client
            .listMediaServerLibraries(targetServer)
            .catch(() => null);
          libraries = asArray(unwrapData(libRaw)).map((lib) => {
            const name = pickStr(lib, "name");
            const type = pickStr(lib, "type");
            const itemCount = pickNum(lib, "item_count");
            return {
              ...(name ? { name } : {}),
              ...(type ? { type } : {}),
              ...(itemCount !== undefined ? { itemCount } : {}),
            };
          });
        }

        const totalBytes = pickNum(storage, "total_storage");
        const usedBytes = pickNum(storage, "used_storage");
        const freeBytes =
          totalBytes !== undefined && usedBytes !== undefined
            ? Math.max(0, totalBytes - usedBytes)
            : undefined;
        const tib = 1024 ** 4;
        const round2 = (n: number) => Math.round(n * 100) / 100;

        return {
          ...(targetServer ? { server: targetServer } : {}),
          availableServers: clients,
          counts: {
            movies: pickNum(stat, "movie_count") ?? 0,
            tvShows: pickNum(stat, "tv_count") ?? 0,
            episodes: pickNum(stat, "episode_count") ?? 0,
            music: pickNum(stat, "music_count") ?? 0,
            users: pickNum(stat, "user_count") ?? 0,
          },
          thisMonth: {
            movies: pickNum(stat, "movie_count_month") ?? 0,
            tvShows: pickNum(stat, "tv_count_month") ?? 0,
            episodes: pickNum(stat, "episode_count_month") ?? 0,
            music: pickNum(stat, "music_count_month") ?? 0,
          },
          ...(totalBytes !== undefined && usedBytes !== undefined
            ? {
                storage: {
                  totalBytes,
                  usedBytes,
                  freeBytes,
                  usedPercent:
                    totalBytes > 0
                      ? Math.round((usedBytes / totalBytes) * 1000) / 10
                      : 0,
                  totalTiB: round2(totalBytes / tib),
                  usedTiB: round2(usedBytes / tib),
                  freeTiB: round2((freeBytes ?? 0) / tib),
                },
              }
            : {}),
          libraries,
        };
      }),
  );

  server.registerTool(
    "mp_get_cleanup_candidates",
    {
      description:
        "生成按空间占用、入库时长或停看时长排序的影视清理候选榜：自动整剧聚合并按硬链接 fileid 去重计算真实占用（GB），精确关联媒体服务器（配置 Jellyfin 时自动聚合至单集层）的观看四态（completed 已看完 / abandoned 看了弃剧超 N 天 / in_progress 近期在追 / never_watched 从未看过）、最后观看日期与停看天数。支持 watchState='stale' 一键筛出已看完+弃剧超 N 天+入库超 N 天未看的高优先清理项。纯只读分析，不删除任何文件。",
      inputSchema: {
        mediaType: z
          .enum(["all", "movie", "tv"])
          .optional()
          .describe("类型筛选：all（全部，默认）/ movie（电影）/ tv（电视剧）"),
        watchState: z
          .enum([
            "all",
            "completed",
            "abandoned",
            "in_progress",
            "never_watched",
            "stale",
          ])
          .optional()
          .describe(
            "精细观看状态筛选（推荐）：all（全部，默认）/ completed（已看完）/ abandoned（看过或试看过但停看>=inactiveDays 天）/ in_progress（近期仍在追）/ never_watched（从未看过）/ stale（一键汇总：已看完 + 弃剧超 N 天 + 入库超 N 天从未看过）",
          ),
        inactiveDays: z
          .number()
          .int()
          .min(7)
          .max(1825)
          .optional()
          .describe("判定弃剧/长期未看的停看天数阈值，默认 90 天（约 3 个月）"),
        watched: z
          .enum(["all", "played", "unplayed"])
          .optional()
          .describe(
            "兼容旧版布尔观看筛选：all（全部，默认）/ played（已看完）/ unplayed（未看完）；优先使用 watchState",
          ),
        minSizeGb: z
          .number()
          .min(0)
          .max(10000)
          .optional()
          .describe("最小占用空间（GB），例如 30"),
        minAgeDays: z
          .number()
          .int()
          .min(0)
          .max(3650)
          .optional()
          .describe("最小入库天数（按最近一次整理时间计），例如 180"),
        inLibraryOnly: z
          .boolean()
          .optional()
          .describe("是否只列出目前仍在媒体库中的影片（默认 true）"),
        sortBy: z
          .enum(["size", "age", "inactive"])
          .optional()
          .describe(
            "排序方式：size（按占用降序，默认）/ age（按入库最久优先）/ inactive（按停看最久/最久未碰优先）",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("返回条数，默认 15，最大 50"),
        refresh: z
          .boolean()
          .optional()
          .describe("是否跳过 3 分钟缓存强制重新聚合（默认 false）"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_get_cleanup_candidates", async () => {
        const inactiveDays = args.inactiveDays ?? 90;
        const { snapshot, fromCache } = await candidateCache.getSnapshot(
          client,
          args.refresh === true,
          jellyfin,
        );
        const candidates = filterCleanupCandidates(snapshot, {
          ...(args.mediaType ? { mediaType: args.mediaType } : {}),
          ...(args.watchState ? { watchState: args.watchState } : {}),
          inactiveDays,
          ...(args.watched ? { watched: args.watched } : {}),
          ...(args.minSizeGb !== undefined
            ? { minSizeGb: args.minSizeGb }
            : {}),
          ...(args.minAgeDays !== undefined
            ? { minAgeDays: args.minAgeDays }
            : {}),
          ...(args.inLibraryOnly !== undefined
            ? { inLibraryOnly: args.inLibraryOnly }
            : {}),
          ...(args.sortBy ? { sortBy: args.sortBy } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        });
        const totalSizeGb =
          Math.round(
            candidates.reduce((sum, item) => sum + item.sizeGb, 0) * 100,
          ) / 100;
        const byWatchState = summarizeWatchStates(
          snapshot.items,
          inactiveDays,
          args.inLibraryOnly !== false,
        );
        const watchSourceNote =
          snapshot.watchStatusSource === "jellyfin"
            ? `观看状态直连 Jellyfin 读取用户「${snapshot.watchStatusUser ?? "默认用户"}」（已聚合至单集级最后播放日期与半看进度）。`
            : "观看状态来自 MoviePilot 绑定的媒体服务器账号（不含单集级最后播放日期，多家庭账号时可能存在差异）。";
        return {
          server: snapshot.server,
          watchStatusSource: snapshot.watchStatusSource,
          ...(snapshot.watchStatusUser
            ? { watchStatusUser: snapshot.watchStatusUser }
            : {}),
          inactiveDaysThreshold: inactiveDays,
          byWatchState,
          snapshotAt: snapshot.snapshotAt,
          cached: fromCache,
          scannedTransferRecords: snapshot.scannedTransferRecords,
          totalTransferRecords: snapshot.totalTransferRecords,
          transferTruncated: snapshot.transferTruncated,
          libraryItemsCount: snapshot.libraryItemsCount,
          matchedCount: candidates.length,
          candidatesTotalSizeGb: totalSizeGb,
          note: `体积基于整理记录中的源文件大小并按 fileid（硬链接 inode）去重统计；${watchSourceNote}准备批量删除前可直接调用 mp_prepare_cleanup 一次收齐多部作品的 historyIds 与防误删预警。`,
          candidates,
        };
      }),
  );

  server.registerTool(
    "mp_prepare_cleanup",
    {
      description:
        "按片名列表（最多 20 部）一次批量核对并收齐待清理作品的全部整理记录 historyIds、去重占用体积（GB）、观看进度/停看天数、防误删预警（若近期 30 天内看过会自动告警）以及按 200 条上限切分好的 recommendedBatches。纯只读准备工具，不执行任何删除；用来替代逐部反复调用 mp_list_transfer_history。",
      inputSchema: {
        titles: z
          .array(z.string().trim().min(1).max(120))
          .min(1)
          .max(20)
          .describe("待准备清理的影视片名列表（1～20 部）"),
        inactiveDays: z
          .number()
          .int()
          .min(7)
          .max(1825)
          .optional()
          .describe("判定弃剧的停看天数阈值，默认 90 天"),
        protectRecentDays: z
          .number()
          .int()
          .min(0)
          .max(365)
          .optional()
          .describe("近期观看防误删保护天数（默认 30 天，0 关闭）"),
        refresh: z
          .boolean()
          .optional()
          .describe("是否跳过 3 分钟缓存强制重新拉取，默认 false"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_prepare_cleanup", async () => {
        const { snapshot, fromCache } = await candidateCache.getSnapshot(
          client,
          args.refresh === true,
          jellyfin,
        );
        const plan = prepareCleanupPlan(snapshot, args.titles, {
          ...(args.inactiveDays !== undefined
            ? { inactiveDays: args.inactiveDays }
            : {}),
          ...(args.protectRecentDays !== undefined
            ? { protectRecentDays: args.protectRecentDays }
            : {}),
        });
        return {
          cached: fromCache,
          ...plan,
          note: "以上仅完成只读核对与批次拆分，尚未删除任何文件。向用户展示清单（特别是 warnings 中的近期观看警告）并获得明确确认后，可将 recommendedBatches 中的 historyIds 直接传给 mp_batch_delete_transfer_history 执行清理。",
        };
      }),
  );

  server.registerTool(
    "mp_get_watch_history",
    {
      description:
        "查询个人实时观影动态：包含正在追/继续观看的影片与播放进度（resume）、剧集下一集（nextUp）以及按播放时间倒序的最近已看完列表（recentlyPlayed）。仅反映观影记录；若查媒体库最近新入库请用 mp_list_latest_library，若查空间占用清理榜请用 mp_get_cleanup_candidates。",
      inputSchema: {
        include: z
          .enum(["all", "resume", "next_up", "recently_played"])
          .optional()
          .describe(
            "查询范围：all（全部三类，默认）/ resume（正在追）/ next_up（下一集）/ recently_played（最近刚看完）",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe("每类最多返回条数，默认 10，最大 30"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_get_watch_history", async () => {
        const include = args.include ?? "all";
        const limit = args.limit ?? 10;

        if (jellyfin) {
          const wantResume = include === "all" || include === "resume";
          const wantNextUp = include === "all" || include === "next_up";
          const wantRecent = include === "all" || include === "recently_played";

          const [resumeRes, nextUpRes, recentRes] = await Promise.all([
            wantResume ? jellyfin.getResumeItems(limit) : Promise.resolve(null),
            wantNextUp ? jellyfin.getNextUpItems(limit) : Promise.resolve(null),
            wantRecent
              ? jellyfin.getRecentlyPlayedItems(limit)
              : Promise.resolve(null),
          ]);
          const user =
            resumeRes?.user ??
            nextUpRes?.user ??
            recentRes?.user ??
            (await jellyfin.resolveUser());

          return {
            source: "jellyfin",
            user: user.name,
            ...(resumeRes ? { resume: resumeRes.items } : {}),
            ...(nextUpRes ? { nextUp: nextUpRes.items } : {}),
            ...(recentRes ? { recentlyPlayed: recentRes.items } : {}),
          };
        }

        // Fallback when Jellyfin direct read-only config is not set:
        // query MoviePilot's /api/v1/mediaserver/playing (resume list of MP-bound user).
        const clientsRaw = await client.listMediaServerClients();
        const availableServers = asArray(unwrapData(clientsRaw))
          .map((c) => pickStr(c, "name"))
          .filter((v): v is string => Boolean(v));
        const serverName = availableServers[0];
        if (!serverName) {
          return {
            source: "moviepilot",
            server: null,
            resume: [],
            note: "MoviePilot 未配置可用的媒体服务器。",
          };
        }

        const wantResume = include === "all" || include === "resume";
        const playingRaw = wantResume
          ? await client.listPlayingMedia({ server: serverName, count: limit })
          : [];
        const resume = asArray(unwrapData(playingRaw))
          .slice(0, limit)
          .map((item) => ({
            id: pickStr(item, "id", "item_id"),
            title: pickStr(item, "title", "name"),
            subtitle: pickStr(item, "subtitle"),
            type: pickStr(item, "type"),
            playedPercentage: pickNum(item, "percent"),
            link: pickStr(item, "link"),
          }));

        return {
          source: "moviepilot",
          server: serverName,
          resume,
          ...(include === "next_up" || include === "recently_played"
            ? {
                note: "当前实例未配置直连 Jellyfin（JELLYFIN_BASE_URL / JELLYFIN_API_KEY），仅通过 MoviePilot 返回默认账号的继续观看（resume）列表；如需按播放时间查看最近已看完或指定其他家庭成员账号，请配置 Jellyfin 只读参数。",
              }
            : {
                note: "当前通过 MoviePilot 返回默认媒体服务器账号的继续观看（resume）列表；如需按播放时间查看最近已看完或下一集（nextUp），可补充可选的 Jellyfin 只读配置。",
              }),
        };
      }),
  );

  server.registerTool(
    "mp_list_latest_library",
    {
      description: "查询媒体服务器最近新入库的影片和剧集列表。",
      inputSchema: {
        server: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe("可选媒体服务器名称；省略时自动选用首个已启用服务器"),
        count: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe("返回条数，默认 15"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_list_latest_library", async () => {
        let serverName = args.server?.trim();
        let availableServers: string[] = [];
        if (!serverName) {
          const clientsRaw = await client.listMediaServerClients();
          const clients = asArray(unwrapData(clientsRaw));
          availableServers = clients
            .map((c) => pickStr(c, "name"))
            .filter((v): v is string => Boolean(v));
          serverName = availableServers[0];
        }
        if (!serverName) {
          return {
            server: null,
            availableServers,
            items: [],
            note: "MoviePilot 未配置可用的媒体服务器。",
          };
        }
        const latestRaw = await client.listLatestMedia({
          server: serverName,
          count: args.count ?? 15,
        });
        const items = asArray(unwrapData(latestRaw))
          .slice(0, args.count ?? 15)
          .map(projectLibraryItem);
        return {
          server: serverName,
          count: items.length,
          items,
        };
      }),
  );

  server.registerTool(
    "mp_list_subscriptions",
    {
      description:
        "列出 MoviePilot 当前全部订阅，支持按关键词、类型或状态筛选。",
      inputSchema: {
        keyword: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe("按片名筛选关键词"),
        mediaType: z
          .string()
          .trim()
          .max(20)
          .optional()
          .describe("按类型筛选：电影 / 电视剧"),
        state: z
          .string()
          .trim()
          .max(10)
          .optional()
          .describe("按状态筛选：R（运行中）/ S（已暂停）/ N（新建）"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_list_subscriptions", async () => {
        const raw = await client.listSubscriptions();
        const all = asArray(unwrapData(raw)).map(projectSubscription);
        const term = args.keyword?.toLowerCase();
        const wantedType = args.mediaType
          ? normalizeMediaType(args.mediaType)
          : undefined;
        const wantedState = args.state?.toUpperCase();
        const filtered = all.filter((item) => {
          if (term && !(item.name ?? "").toLowerCase().includes(term)) {
            return false;
          }
          if (wantedType && item.type !== wantedType) return false;
          if (wantedState && (item.state ?? "").toUpperCase() !== wantedState) {
            return false;
          }
          return true;
        });
        return {
          total: filtered.length,
          subscriptions: filtered.slice(0, 60),
        };
      }),
  );

  server.registerTool(
    "mp_list_active_downloads",
    {
      description:
        "查询当前下载器中正在进行的下载任务（进度、速度、剩余时间）。",
      inputSchema: {
        downloader: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe("可选指定下载器名称"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_list_active_downloads", async () => {
        const raw = await client.listActiveDownloads(args.downloader);
        const items = asArray(unwrapData(raw)).map(projectDownloadItem);
        return {
          count: items.length,
          downloads: items.slice(0, 50),
        };
      }),
  );

  server.registerTool(
    "mp_list_transfer_history",
    {
      description:
        "按片名或状态查询 MoviePilot 媒体整理历史记录（含 historyId、季/集、源路径、目标路径与成功状态）。删除影片前必须先用此工具查出所有匹配的 historyId。",
      inputSchema: {
        title: z
          .string()
          .trim()
          .max(120)
          .optional()
          .describe("按片名/路径关键字搜索"),
        page: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("页码，默认 1"),
        count: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("每页条数，默认 30，最大 100"),
        status: z
          .boolean()
          .optional()
          .describe("可选过滤状态：true 仅成功，false 仅失败"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    async (args) =>
      runTool("mp_list_transfer_history", async () => {
        const raw = await client.listTransferHistory({
          ...(args.title ? { title: args.title } : {}),
          page: args.page ?? 1,
          count: args.count ?? 30,
          ...(args.status !== undefined ? { status: args.status } : {}),
        });
        const data = asRecord(unwrapData(raw));
        const list = asArray(data.list).map(projectTransferRecord);
        return {
          total: pickNum(data, "total") ?? list.length,
          page: args.page ?? 1,
          count: list.length,
          records: list,
        };
      }),
  );

  server.registerTool(
    "mp_get_cleanup_job",
    {
      description:
        "查询异步批量删片作业的实时进度、已清理数量和失败明细；不传 jobId 时返回最近的批量清理作业列表。",
      inputSchema: {
        jobId: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("mp_batch_delete_transfer_history 返回的 jobId"),
      },
      annotations: READ_ANNOTATIONS,
      _meta: RISK_READ,
    },
    (args) =>
      runTool("mp_get_cleanup_job", () => {
        if (args.jobId) {
          const job = cleanupJobs.get(args.jobId);
          if (!job) {
            return Promise.resolve({
              found: false,
              jobId: args.jobId,
              message: "未找到该清理作业（可能已过期或服务已重启）。",
            });
          }
          return Promise.resolve({ found: true, job });
        }
        const jobs = cleanupJobs.list(10);
        return Promise.resolve({ count: jobs.length, jobs });
      }),
  );

  // ==================== WRITE TOOLS (4) ====================

  server.registerTool(
    "mp_add_subscription",
    {
      description:
        "在 MoviePilot 新增一条电影或电视剧订阅。建议先调用 mp_search_media 获取准确的 mediaSource/mediaId/year，再用 mp_check_library 确认未入库后调用。",
      inputSchema: {
        name: z.string().trim().min(1).max(160).describe("影片或剧集标题"),
        mediaType: z
          .string()
          .trim()
          .min(1)
          .max(20)
          .describe("类型：电影 / 电视剧（或 movie / tv）"),
        mediaSource: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .default("themoviedb")
          .describe("数据源，如 themoviedb / douban / bangumi"),
        mediaId: z.string().trim().min(1).max(80).describe("数据源原生媒体 ID"),
        year: z
          .string()
          .trim()
          .max(10)
          .optional()
          .describe("发行年份，如 2026"),
        season: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("电视剧必填季号，如 1"),
        quality: z.string().trim().max(80).optional().describe("可选质量正则"),
        resolution: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe("可选分辨率，如 4K / 1080p"),
        include: z
          .string()
          .trim()
          .max(160)
          .optional()
          .describe("可选包含关键字"),
        exclude: z
          .string()
          .trim()
          .max(160)
          .optional()
          .describe("可选排除关键字"),
        bestVersion: z
          .boolean()
          .optional()
          .describe("是否开启洗版（默认 false）"),
        totalEpisode: z
          .number()
          .int()
          .min(1)
          .max(2000)
          .optional()
          .describe("可选总集数"),
        startEpisode: z
          .number()
          .int()
          .min(1)
          .max(2000)
          .optional()
          .describe("可选起始集数"),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: RISK_WRITE,
    },
    async (args) =>
      runTool("mp_add_subscription", async () => {
        const type = normalizeMediaType(args.mediaType);
        const mediaSource = normalizeMediaSource(args.mediaSource);
        const payload: Record<string, unknown> = {
          name: args.name,
          type,
          media_source: mediaSource,
          media_id: args.mediaId,
          ...(args.year ? { year: args.year } : {}),
          ...(args.season !== undefined ? { season: args.season } : {}),
          ...(args.quality ? { quality: args.quality } : {}),
          ...(args.resolution ? { resolution: args.resolution } : {}),
          ...(args.include ? { include: args.include } : {}),
          ...(args.exclude ? { exclude: args.exclude } : {}),
          ...(args.bestVersion !== undefined
            ? { best_version: args.bestVersion ? 1 : 0 }
            : {}),
          ...(args.totalEpisode !== undefined
            ? { total_episode: args.totalEpisode }
            : {}),
          ...(args.startEpisode !== undefined
            ? { start_episode: args.startEpisode }
            : {}),
        };
        const raw = asRecord(await client.addSubscription(payload));
        const data = asRecord(raw.data);
        return {
          success: raw.success !== false,
          subscribeId: pickNum(data, "id"),
          message: pickStr(raw, "message") ?? "订阅请求已提交。",
          name: args.name,
          type,
          mediaSource,
          mediaId: args.mediaId,
          ...(args.season !== undefined ? { season: args.season } : {}),
        };
      }),
  );

  server.registerTool(
    "mp_search_subscription",
    {
      description:
        "立即触发指定订阅的一次资源搜索（异步在 MoviePilot 后台执行）。",
      inputSchema: {
        subscribeId: z.number().int().positive().describe("订阅 ID"),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: RISK_WRITE,
    },
    async (args) =>
      runTool("mp_search_subscription", async () => {
        const raw = asRecord(await client.searchSubscription(args.subscribeId));
        return {
          success: raw.success !== false,
          subscribeId: args.subscribeId,
          message: pickStr(raw, "message") ?? "已提交立即搜索。",
          data: raw.data ?? null,
        };
      }),
  );

  server.registerTool(
    "mp_update_subscription",
    {
      description:
        "更新已有订阅的状态（暂停/恢复）或过滤条件（质量、分辨率、包含/排除词、是否洗版）。",
      inputSchema: {
        subscribeId: z.number().int().positive().describe("订阅 ID"),
        state: z
          .enum(["R", "S"])
          .optional()
          .describe("仅切换状态：R 恢复运行，S 暂停"),
        quality: z.string().trim().max(80).optional().describe("质量规则"),
        resolution: z.string().trim().max(80).optional().describe("分辨率规则"),
        include: z.string().trim().max(160).optional().describe("包含关键字"),
        exclude: z.string().trim().max(160).optional().describe("排除关键字"),
        bestVersion: z.boolean().optional().describe("是否开启洗版"),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: RISK_WRITE,
    },
    async (args) =>
      runTool("mp_update_subscription", async () => {
        const hasFieldEdits =
          args.quality !== undefined ||
          args.resolution !== undefined ||
          args.include !== undefined ||
          args.exclude !== undefined ||
          args.bestVersion !== undefined;

        let fieldResult: Record<string, unknown> | null = null;
        if (hasFieldEdits) {
          const existing = asRecord(
            unwrapData(await client.getSubscription(args.subscribeId)),
          );
          const payload: Record<string, unknown> = {
            id: args.subscribeId,
            name: existing.name,
            year: existing.year,
            type: existing.type,
            media_source: existing.media_source,
            media_id: existing.media_id,
            season: existing.season,
            quality: args.quality ?? existing.quality,
            resolution: args.resolution ?? existing.resolution,
            include: args.include ?? existing.include,
            exclude: args.exclude ?? existing.exclude,
            best_version:
              args.bestVersion !== undefined
                ? args.bestVersion
                  ? 1
                  : 0
                : existing.best_version,
          };
          fieldResult = asRecord(await client.updateSubscription(payload));
        }

        let stateResult: Record<string, unknown> | null = null;
        if (args.state) {
          stateResult = asRecord(
            await client.updateSubscriptionStatus(args.subscribeId, args.state),
          );
        }

        return {
          success:
            fieldResult?.success !== false && stateResult?.success !== false,
          subscribeId: args.subscribeId,
          ...(args.state ? { state: args.state } : {}),
          message:
            pickStr(stateResult ?? fieldResult ?? {}, "message") ??
            "订阅已更新。",
        };
      }),
  );

  server.registerTool(
    "mp_redo_transfer",
    {
      description:
        "对单条整理失败或识别异常的历史记录触发 MoviePilot 智能助手重新整理。",
      inputSchema: {
        historyId: z.number().int().positive().describe("整理历史记录 ID"),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: RISK_WRITE,
    },
    async (args) =>
      runTool("mp_redo_transfer", async () => {
        const raw = asRecord(await client.redoTransferHistory(args.historyId));
        return {
          success: raw.success !== false,
          historyId: args.historyId,
          message: pickStr(raw, "message") ?? "已提交重新整理任务。",
          data: raw.data ?? null,
        };
      }),
  );

  // ==================== DESTRUCTIVE TOOLS (3) ====================

  server.registerTool(
    "mp_delete_subscription",
    {
      description: "删除一条 MoviePilot 订阅（高危操作，执行前请向用户确认）。",
      inputSchema: {
        subscribeId: z.number().int().positive().describe("要删除的订阅 ID"),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      _meta: RISK_DESTRUCTIVE,
    },
    async (args) =>
      runTool("mp_delete_subscription", async () => {
        const raw = asRecord(await client.deleteSubscription(args.subscribeId));
        return {
          success: raw.success !== false,
          subscribeId: args.subscribeId,
          message: pickStr(raw, "message") ?? "订阅已删除。",
        };
      }),
  );

  server.registerTool(
    "mp_delete_transfer_history",
    {
      description:
        "同步删除单条整理记录并按 MoviePilot 网页相同逻辑清理文件与下载记录（默认 deleteSource=true 且 deleteDestination=true，连同软链接/目标文件、源文件、下载记录和做种清理事件一并处理）。适合电影或 1～3 条记录；超过 3 条请改用 mp_batch_delete_transfer_history。",
      inputSchema: {
        historyId: z.number().int().positive().describe("整理历史记录 ID"),
        deleteSource: z
          .boolean()
          .default(true)
          .describe("是否删除源文件并联动清理下载记录/种子，默认 true"),
        deleteDestination: z
          .boolean()
          .default(true)
          .describe("是否删除媒体库目标文件/软链接，默认 true"),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      _meta: RISK_DESTRUCTIVE,
    },
    async (args) =>
      runTool("mp_delete_transfer_history", async () => {
        const raw = asRecord(
          await client.deleteTransferHistory(args.historyId, {
            deleteSource: args.deleteSource,
            deleteDestination: args.deleteDestination,
          }),
        );
        const data = asRecord(raw.data);
        const historyStatus = pickStr(data, "history");
        const alreadyMissing = historyStatus === "not_found";
        if (raw.success !== false || alreadyMissing) {
          candidateCache.invalidate();
        }
        return {
          success: raw.success !== false || alreadyMissing,
          alreadyMissing,
          historyId: args.historyId,
          deleteSource: args.deleteSource,
          deleteDestination: args.deleteDestination,
          message:
            pickStr(raw, "message") ??
            (alreadyMissing
              ? "整理记录已不存在（视为已清理）。"
              : "整理记录及关联文件已清理。"),
          data: raw.data ?? null,
        };
      }),
  );

  server.registerTool(
    "mp_batch_delete_transfer_history",
    {
      description:
        "在薄适配层后台启动全局排队、受控并发（默认全局串行并发 1）的异步批量删片作业（适合多集电视剧如 10～200 集），<1 秒返回 jobId，绝不阻塞 AI 工具超时预算。多批作业会自动全局串行排队，避免并发压垮 MoviePilot 或触发同目录删文件竞态；超时或偶发失败会自动复核并做 1 次幂等重试。之后可用 mp_get_cleanup_job 查询进度。",
      inputSchema: {
        historyIds: z
          .array(z.number().int().positive())
          .min(1)
          .max(200)
          .describe("待删除的整理历史记录 ID 列表（1～200 条）"),
        deleteSource: z
          .boolean()
          .default(true)
          .describe("是否删除源文件并联动清理下载记录/种子，默认 true"),
        deleteDestination: z
          .boolean()
          .default(true)
          .describe("是否删除媒体库目标文件/软链接，默认 true"),
        concurrency: z
          .number()
          .int()
          .min(1)
          .max(4)
          .optional()
          .describe(
            "可选作业并发度（默认受服务端全局 MP_CLEANUP_MAX_CONCURRENCY 限制，推荐保持默认 1 串行最稳）",
          ),
        label: z
          .string()
          .trim()
          .max(120)
          .optional()
          .describe("可选作业备注，例如片名+季数"),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      _meta: RISK_DESTRUCTIVE,
    },
    (args) =>
      runTool("mp_batch_delete_transfer_history", () => {
        const snapshot = cleanupJobs.start(
          {
            historyIds: args.historyIds,
            deleteSource: args.deleteSource,
            deleteDestination: args.deleteDestination,
            concurrency: args.concurrency ?? config.MP_CLEANUP_MAX_CONCURRENCY,
            ...(args.label ? { label: args.label } : {}),
          },
          async (historyId, opts) => {
            try {
              const raw = asRecord(
                await client.deleteTransferHistory(historyId, opts),
              );
              const data = asRecord(raw.data);
              const historyStatus = pickStr(data, "history");
              if (historyStatus === "not_found") {
                return { status: "already_missing" } as const;
              }
              if (raw.success === false) {
                const srcStep = asRecord(data.source);
                const destStep = asRecord(data.destination);
                const stepParts = [
                  pickStr(srcStep, "status") === "failed"
                    ? `source:${pickStr(srcStep, "message") ?? "failed"}`
                    : null,
                  pickStr(destStep, "status") === "failed"
                    ? `destination:${pickStr(destStep, "message") ?? "failed"}`
                    : null,
                ].filter((part): part is string => Boolean(part));
                const baseMsg =
                  pickStr(raw, "message") ??
                  `MoviePilot refused deletion for historyId=${historyId}`;
                throw new Error(
                  stepParts.length > 0
                    ? `${baseMsg} (${stepParts.join("; ")})`
                    : baseMsg,
                );
              }
              return { status: "deleted" } as const;
            } catch (cause) {
              if (isMpAdapterError(cause) && cause.code === "MP_NOT_FOUND") {
                return { status: "already_missing" } as const;
              }
              throw cause;
            }
          },
        );
        const statusHint =
          snapshot.status === "queued"
            ? `已加入全局清理队列（排第 ${snapshot.queuePosition} 位）`
            : `已启动后台清理作业`;
        return Promise.resolve({
          accepted: true,
          ...snapshot,
          message: `${statusHint} ${snapshot.jobId}，共 ${snapshot.total} 条记录（全局并发上限 ${snapshot.globalConcurrency}）。可随时调用 mp_get_cleanup_job 查询进度。`,
        });
      }),
  );
}
