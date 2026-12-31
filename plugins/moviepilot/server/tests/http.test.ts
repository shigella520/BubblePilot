import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CleanupJobManager } from "../src/cleanup-jobs.js";
import { readConfig } from "../src/config.js";
import { MpAdapterError } from "../src/errors.js";
import { createMcpHttp } from "../src/http.js";
import type { JellyfinClient } from "../src/jellyfin-client.js";
import type { MpClient } from "../src/mp-client.js";

function createFakeMpClient() {
  const deleteTransferHistory = vi.fn(() => Promise.resolve({ success: true }));
  const client: MpClient = {
    searchMedia: vi.fn(() =>
      Promise.resolve([
        {
          title: "示例剧集",
          year: "2025",
          type: "电视剧",
          media_source: "themoviedb",
          media_id: "999001",
          vote_average: 8.7,
        },
      ]),
    ),
    getMediaDetail: vi.fn(() =>
      Promise.resolve({
        title: "示例剧集",
        year: "2025",
        type: "电视剧",
        media_source: "themoviedb",
        media_id: "999001",
        season_info: [{ season_number: 1, name: "第 1 季", episode_count: 12 }],
      }),
    ),
    searchMediaServer: vi.fn(() => Promise.resolve([])),
    checkMediaServerExists: vi.fn(() =>
      Promise.resolve({ success: true, data: {} }),
    ),
    listMediaServerClients: vi.fn(() => Promise.resolve([{ name: "Emby" }])),
    listMediaServerLibraries: vi.fn(() =>
      Promise.resolve({
        success: true,
        data: [
          { id: "lib-movies", name: "电影", type: "电影", item_count: 120 },
        ],
      }),
    ),
    browseMediaServerLibrary: vi.fn(() =>
      Promise.resolve({
        success: true,
        data: {
          total_count: 1,
          has_more: false,
          items: [
            {
              title: "示例剧集",
              year: 2025,
              media_type: "电视剧",
              item_type: "Series",
              played: true,
              unplayed_count: 0,
              played_percentage: 100,
            },
          ],
        },
      }),
    ),
    listLatestMedia: vi.fn(() =>
      Promise.resolve([{ title: "新入库电影", year: "2026" }]),
    ),
    listPlayingMedia: vi.fn(() =>
      Promise.resolve([
        {
          id: "play-1",
          title: "示例剧集",
          subtitle: "第 1 季 第 2 集",
          type: "电视剧",
          percent: 45,
        },
      ]),
    ),
    getDashboardStatistic: vi.fn(() =>
      Promise.resolve({
        success: true,
        data: {
          movie_count: 120,
          tv_count: 46,
          episode_count: 940,
          music_count: 0,
          user_count: 2,
          movie_count_month: 3,
          tv_count_month: 1,
          episode_count_month: 24,
          music_count_month: 0,
        },
      }),
    ),
    getDashboardStorage: vi.fn(() =>
      Promise.resolve({
        success: true,
        data: {
          total_storage: 10 * 1024 ** 4,
          used_storage: 7.5 * 1024 ** 4,
        },
      }),
    ),
    listSubscriptions: vi.fn(() =>
      Promise.resolve([
        {
          id: 7,
          name: "示例剧集",
          year: "2025",
          type: "电视剧",
          season: 1,
          state: "R",
          total_episode: 12,
          lack_episode: 2,
        },
      ]),
    ),
    getSubscription: vi.fn(() =>
      Promise.resolve({
        id: 7,
        name: "示例剧集",
        year: "2025",
        type: "电视剧",
        media_source: "themoviedb",
        media_id: "999001",
        season: 1,
      }),
    ),
    addSubscription: vi.fn(() =>
      Promise.resolve({
        success: true,
        message: "订阅成功",
        data: { id: 8 },
      }),
    ),
    updateSubscription: vi.fn(() => Promise.resolve({ success: true })),
    updateSubscriptionStatus: vi.fn(() => Promise.resolve({ success: true })),
    searchSubscription: vi.fn(() =>
      Promise.resolve({
        success: true,
        message: "已安排搜索",
        data: { queued_count: 1 },
      }),
    ),
    deleteSubscription: vi.fn(() => Promise.resolve({ success: true })),
    listActiveDownloads: vi.fn(() => Promise.resolve([])),
    listTransferHistory: vi.fn(() =>
      Promise.resolve({
        success: true,
        data: {
          total: 2,
          list: [
            {
              id: 501,
              title: "示例剧集",
              year: "2025",
              type: "电视剧",
              media_source: "themoviedb",
              media_id: "999001",
              seasons: "S01",
              episodes: "E01",
              mode: "link",
              date: "2025-06-01 10:00:00",
              download_hash: "abc123",
              src_fileitem: {
                fileid: "44:1001",
                size: 20 * 1024 ** 3,
              },
              status: true,
            },
            {
              id: 502,
              title: "示例剧集",
              year: "2025",
              type: "电视剧",
              media_source: "themoviedb",
              media_id: "999001",
              seasons: "S01",
              episodes: "E02",
              mode: "link",
              date: "2025-06-02 10:00:00",
              download_hash: "abc123",
              src_fileitem: {
                fileid: "44:1002",
                size: 25 * 1024 ** 3,
              },
              status: true,
            },
          ],
        },
      }),
    ),
    redoTransferHistory: vi.fn(() => Promise.resolve({ success: true })),
    deleteTransferHistory,
  };
  return { client, deleteTransferHistory };
}

describe("MoviePilot MCP HTTP server", () => {
  let closeServer: (() => Promise<void>) | null = null;
  let closeClient: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeClient) {
      await closeClient();
      closeClient = null;
    }
    if (closeServer) {
      await closeServer();
      closeServer = null;
    }
  });

  it("enforces auth, exposes 19 risk-tiered tools, and runs batch async cleanup", async () => {
    const token = "test-mp-mcp-bearer-token-1234567890";
    const { config } = readConfig({
      MCP_BEARER_TOKEN: token,
      MP_BASE_URL: "http://mp.example.local:3001",
      MP_API_TOKEN: "test-mp-api-token",
    });
    const { client: fakeMp, deleteTransferHistory } = createFakeMpClient();
    const cleanupJobs = new CleanupJobManager({ maxConcurrency: 2 });
    const service = createMcpHttp(
      {
        client: fakeMp,
        cleanupJobs,
        config,
        log: () => {},
      },
      token,
      { ttlMs: 60_000, maxSessions: 4 },
    );
    await new Promise<void>((resolve) =>
      service.http.listen(0, "127.0.0.1", resolve),
    );
    closeServer = () => service.close();

    const { port } = service.http.address() as AddressInfo;
    const endpoint = `http://127.0.0.1:${port}/mcp`;

    const unauth = await fetch(endpoint, { method: "POST", body: "{}" });
    expect(unauth.status).toBe(401);

    const withOrigin = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://evil.example",
      },
      body: "{}",
    });
    expect(withOrigin.status).toBe(403);

    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: {
        headers: { Authorization: `Bearer ${token}` },
      },
    });
    const mcpClient = new Client({ name: "mp-test", version: "0.1.0" });
    await mcpClient.connect(transport as Transport);
    closeClient = () => mcpClient.close();

    const listed = await mcpClient.listTools();
    expect(listed.tools).toHaveLength(19);

    const riskCounts = { read: 0, write: 0, destructive: 0 };
    for (const tool of listed.tools) {
      const risk = tool._meta?.["bubblepilot/risk"];
      expect(["read", "write", "destructive"]).toContain(risk);
      riskCounts[risk as keyof typeof riskCounts] += 1;
    }
    expect(riskCounts).toEqual({ read: 12, write: 4, destructive: 3 });

    const watchFallbackRes = await mcpClient.callTool({
      name: "mp_get_watch_history",
      arguments: { limit: 5 },
    });
    const watchFallbackText = (
      watchFallbackRes.content as Array<{ text: string }>
    )[0]?.text;
    const watchFallbackJson = JSON.parse(watchFallbackText ?? "{}") as {
      source: string;
      resume: Array<{ title: string; playedPercentage: number }>;
    };
    expect(watchFallbackJson.source).toBe("moviepilot");
    expect(watchFallbackJson.resume).toEqual([
      {
        id: "play-1",
        title: "示例剧集",
        subtitle: "第 1 季 第 2 集",
        type: "电视剧",
        playedPercentage: 45,
      },
    ]);

    const statsRes = await mcpClient.callTool({
      name: "mp_get_library_stats",
      arguments: {},
    });
    const statsText = (statsRes.content as Array<{ text: string }>)[0]?.text;
    const statsJson = JSON.parse(statsText ?? "{}") as {
      counts: { movies: number; tvShows: number; episodes: number };
      storage: { usedPercent: number; totalTiB: number };
      libraries: Array<{ name: string; itemCount: number }>;
    };
    expect(statsJson.counts).toMatchObject({
      movies: 120,
      tvShows: 46,
      episodes: 940,
    });
    expect(statsJson.storage.usedPercent).toBe(75);
    expect(statsJson.storage.totalTiB).toBe(10);
    expect(statsJson.libraries).toEqual([
      { name: "电影", type: "电影", itemCount: 120 },
    ]);

    const candRes = await mcpClient.callTool({
      name: "mp_get_cleanup_candidates",
      arguments: { minSizeGb: 30, watched: "played" },
    });
    const candText = (candRes.content as Array<{ text: string }>)[0]?.text;
    const candJson = JSON.parse(candText ?? "{}") as {
      matchedCount: number;
      candidates: Array<{
        title: string;
        sizeGb: number;
        watched: boolean;
        hasHardlink: boolean;
        recordCount: number;
      }>;
    };
    expect(candJson.matchedCount).toBe(1);
    expect(candJson.candidates[0]).toMatchObject({
      title: "示例剧集",
      sizeGb: 45,
      watched: true,
      hasHardlink: true,
      recordCount: 2,
    });

    const batchRes = await mcpClient.callTool({
      name: "mp_batch_delete_transfer_history",
      arguments: {
        historyIds: [501, 502],
        label: "示例剧集 S01",
      },
    });
    const batchText = (batchRes.content as Array<{ text: string }>)[0]?.text;
    const batchJson = JSON.parse(batchText ?? "{}") as {
      accepted: boolean;
      jobId: string;
      total: number;
    };
    expect(batchJson.accepted).toBe(true);
    expect(batchJson.total).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 40));

    const statusRes = await mcpClient.callTool({
      name: "mp_get_cleanup_job",
      arguments: { jobId: batchJson.jobId },
    });
    const statusText = (statusRes.content as Array<{ text: string }>)[0]?.text;
    const statusJson = JSON.parse(statusText ?? "{}") as {
      found: boolean;
      job: { status: string; succeeded: number; failed: number };
    };
    expect(statusJson.found).toBe(true);
    expect(statusJson.job.status).toBe("completed");
    expect(statusJson.job.succeeded).toBe(2);
    expect(statusJson.job.failed).toBe(0);
    expect(deleteTransferHistory).toHaveBeenCalledTimes(2);
  });

  it("uses Jellyfin direct client for mp_get_watch_history and cleanup candidates when configured", async () => {
    const token = "test-mp-mcp-bearer-token-9876543210";
    const { config } = readConfig({
      MCP_BEARER_TOKEN: token,
      MP_BASE_URL: "http://mp.example.local:3001",
      MP_API_TOKEN: "test-mp-api-token",
      JELLYFIN_BASE_URL: "http://jf.example.local:8096",
      JELLYFIN_API_KEY: "test-jf-api-key",
      JELLYFIN_USER: "viewer404",
    });
    const { client: fakeMp } = createFakeMpClient();
    const fakeJf: JellyfinClient = {
      resolveUser: vi.fn(() =>
        Promise.resolve({ id: "u404", name: "viewer404" }),
      ),
      getResumeItems: vi.fn(() =>
        Promise.resolve({
          user: { id: "u404", name: "viewer404" },
          items: [
            {
              title: "第 5 集",
              seriesName: "示例剧集",
              seasonNumber: 1,
              episodeNumber: 5,
              type: "电视剧",
              played: false,
              playedPercentage: 62.5,
            },
          ],
        }),
      ),
      getNextUpItems: vi.fn(() =>
        Promise.resolve({
          user: { id: "u404", name: "viewer404" },
          items: [
            {
              title: "第 6 集",
              seriesName: "示例剧集",
              seasonNumber: 1,
              episodeNumber: 6,
              type: "电视剧",
              played: false,
            },
          ],
        }),
      ),
      getRecentlyPlayedItems: vi.fn(() =>
        Promise.resolve({
          user: { id: "u404", name: "viewer404" },
          items: [
            {
              title: "第 4 集",
              seriesName: "示例剧集",
              seasonNumber: 1,
              episodeNumber: 4,
              type: "电视剧",
              played: true,
              lastPlayedAt: "2026-12-30T14:00:00Z",
            },
          ],
        }),
      ),
      listLibraryWatchStatus: vi.fn(() =>
        Promise.resolve({
          user: { id: "u404", name: "viewer404" },
          items: [
            {
              title: "示例剧集",
              year: "2025",
              mediaType: "电视剧",
              played: false,
              totalEpisodes: 12,
              playedEpisodes: 4,
              inProgressEpisodes: 1,
              unplayedCount: 8,
              playedPercentage: 33.3,
              lastPlayedAt: "2025-07-01T10:00:00Z",
              lastWatchedEpisode: "S01E05",
            },
          ],
        }),
      ),
    };

    const service = createMcpHttp(
      {
        client: fakeMp,
        jellyfin: fakeJf,
        cleanupJobs: new CleanupJobManager({ maxConcurrency: 2 }),
        config,
        log: () => {},
      },
      token,
      { ttlMs: 60_000, maxSessions: 4 },
    );
    await new Promise<void>((resolve) =>
      service.http.listen(0, "127.0.0.1", resolve),
    );
    closeServer = () => service.close();

    const { port } = service.http.address() as AddressInfo;
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${port}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const mcpClient = new Client({ name: "mp-jf-test", version: "0.1.0" });
    await mcpClient.connect(transport as Transport);
    closeClient = () => mcpClient.close();

    const watchRes = await mcpClient.callTool({
      name: "mp_get_watch_history",
      arguments: { limit: 5 },
    });
    const watchText = (watchRes.content as Array<{ text: string }>)[0]?.text;
    const watchJson = JSON.parse(watchText ?? "{}") as {
      source: string;
      user: string;
      resume: Array<{ seriesName: string; episodeNumber: number }>;
      nextUp: Array<{ episodeNumber: number }>;
      recentlyPlayed: Array<{ episodeNumber: number; played: boolean }>;
    };
    expect(watchJson.source).toBe("jellyfin");
    expect(watchJson.user).toBe("viewer404");
    expect(watchJson.resume[0]).toMatchObject({
      seriesName: "示例剧集",
      episodeNumber: 5,
    });
    expect(watchJson.nextUp[0]).toMatchObject({ episodeNumber: 6 });
    expect(watchJson.recentlyPlayed[0]).toMatchObject({
      episodeNumber: 4,
      played: true,
    });

    const candRes = await mcpClient.callTool({
      name: "mp_get_cleanup_candidates",
      arguments: { watchState: "abandoned", inactiveDays: 90 },
    });
    const candText = (candRes.content as Array<{ text: string }>)[0]?.text;
    const candJson = JSON.parse(candText ?? "{}") as {
      watchStatusSource: string;
      watchStatusUser: string;
      byWatchState: { abandoned: number };
      candidates: Array<{
        title: string;
        watchState: string;
        watched: boolean;
        unplayedEpisodes: number;
        lastWatchedEpisode: string;
      }>;
    };
    expect(candJson.watchStatusSource).toBe("jellyfin");
    expect(candJson.watchStatusUser).toBe("viewer404");
    expect(candJson.byWatchState.abandoned).toBe(1);
    expect(candJson.candidates[0]).toMatchObject({
      title: "示例剧集",
      watchState: "abandoned",
      watched: false,
      unplayedEpisodes: 8,
      lastWatchedEpisode: "S01E05",
    });

    const prepRes = await mcpClient.callTool({
      name: "mp_prepare_cleanup",
      arguments: { titles: ["示例剧集"] },
    });
    const prepJson = JSON.parse(
      (prepRes.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as {
      matchedCount: number;
      totalRecords: number;
      totalSizeGb: number;
      recommendedBatches: Array<{ historyIds: number[] }>;
    };
    expect(prepJson.matchedCount).toBe(1);
    expect(prepJson.totalRecords).toBe(2);
    expect(prepJson.totalSizeGb).toBe(45);
    expect(prepJson.recommendedBatches[0]?.historyIds).toEqual([501, 502]);
  });

  it("reconciles MP_TIMEOUT when MoviePilot returns history=not_found on retry", async () => {
    const token = "test-mp-mcp-bearer-token-reconcile123";
    const { config } = readConfig({
      MCP_BEARER_TOKEN: token,
      MP_BASE_URL: "http://mp.example.local:3001",
      MP_API_TOKEN: "test-mp-api-token",
    });
    const { client: fakeMp } = createFakeMpClient();
    let callCount = 0;
    fakeMp.deleteTransferHistory = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.reject(
          new MpAdapterError(
            "MP_TIMEOUT",
            "MoviePilot request timed out after 120s",
          ),
        );
      }
      return Promise.resolve({
        success: false,
        message: "记录不存在",
        data: {
          source: { status: "not_requested" },
          destination: { status: "not_requested" },
          history: "not_found",
          message: "记录不存在",
        },
      });
    });

    const cleanupJobs = new CleanupJobManager({
      maxConcurrency: 1,
      maxRetries: 1,
      timeoutRetryDelayMs: 5,
      retryDelayMs: 5,
    });
    const service = createMcpHttp(
      {
        client: fakeMp,
        cleanupJobs,
        config,
        log: () => {},
      },
      token,
      { ttlMs: 60_000, maxSessions: 4 },
    );
    await new Promise<void>((resolve) =>
      service.http.listen(0, "127.0.0.1", resolve),
    );
    closeServer = () => service.close();

    const { port } = service.http.address() as AddressInfo;
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${port}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const mcpClient = new Client({ name: "mp-reconcile", version: "0.1.0" });
    await mcpClient.connect(transport as Transport);
    closeClient = () => mcpClient.close();

    const batchRes = await mcpClient.callTool({
      name: "mp_batch_delete_transfer_history",
      arguments: { historyIds: [5701], label: "超时复核测试" },
    });
    const batchJson = JSON.parse(
      (batchRes.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as { jobId: string };

    await new Promise((resolve) => setTimeout(resolve, 60));

    const statusRes = await mcpClient.callTool({
      name: "mp_get_cleanup_job",
      arguments: { jobId: batchJson.jobId },
    });
    const statusJson = JSON.parse(
      (statusRes.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as {
      job: {
        status: string;
        succeeded: number;
        failed: number;
        verifiedAfterTimeout: number;
      };
    };
    expect(statusJson.job).toMatchObject({
      status: "completed",
      succeeded: 1,
      failed: 0,
      verifiedAfterTimeout: 1,
    });
  });
});
