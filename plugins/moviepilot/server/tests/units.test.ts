import { describe, expect, it, vi } from "vitest";
import {
  buildCleanupCandidatesSnapshot,
  filterCleanupCandidates,
  prepareCleanupPlan,
  summarizeWatchStates,
} from "../src/cleanup-candidates.js";
import { CleanupJobManager } from "../src/cleanup-jobs.js";
import { readConfig } from "../src/config.js";
import { MpAdapterError } from "../src/errors.js";
import {
  createJellyfinClient,
  type JellyfinClient,
} from "../src/jellyfin-client.js";
import {
  createMpClient,
  normalizeMediaSource,
  normalizeMediaType,
  type MpClient,
} from "../src/mp-client.js";

describe("MoviePilot config & normalization", () => {
  it("parses valid env and strips trailing slash from MP_BASE_URL", () => {
    const loaded = readConfig({
      MCP_BEARER_TOKEN: "test-bearer-token-0123456789abcdef",
      MP_BASE_URL: "http://moviepilot.example.local:3001/",
      MP_API_TOKEN: "test-mp-token-1234",
      MP_CLEANUP_MAX_CONCURRENCY: "3",
    });
    expect(loaded.config.MP_BASE_URL).toBe(
      "http://moviepilot.example.local:3001",
    );
    expect(loaded.config.MP_CLEANUP_MAX_CONCURRENCY).toBe(3);
    expect(loaded.token).toBe("test-bearer-token-0123456789abcdef");
    expect(loaded.mpApiToken).toBe("test-mp-token-1234");
  });

  it("normalizes media type and media source aliases", () => {
    expect(normalizeMediaType("movie")).toBe("电影");
    expect(normalizeMediaType("TV")).toBe("电视剧");
    expect(normalizeMediaType("音乐")).toBe("音乐");
    expect(normalizeMediaSource("tmdb")).toBe("themoviedb");
    expect(normalizeMediaSource("Douban")).toBe("douban");
  });

  it("parses optional Jellyfin bypass config and enforces URL + API key pairing", () => {
    const withJf = readConfig({
      MCP_BEARER_TOKEN: "test-bearer-token-0123456789abcdef",
      MP_BASE_URL: "http://moviepilot.example.local:3001",
      MP_API_TOKEN: "test-mp-token-1234",
      JELLYFIN_BASE_URL: "http://jellyfin.example.local:8096/",
      JELLYFIN_API_KEY: "test-jf-api-key-1234",
      JELLYFIN_USER: "viewer404",
    });
    expect(withJf.config.JELLYFIN_BASE_URL).toBe(
      "http://jellyfin.example.local:8096",
    );
    expect(withJf.config.JELLYFIN_USER).toBe("viewer404");
    expect(withJf.jellyfinApiKey).toBe("test-jf-api-key-1234");

    // Empty strings behave as unset (compose default `${VAR:-}`)
    const emptyJf = readConfig({
      MCP_BEARER_TOKEN: "test-bearer-token-0123456789abcdef",
      MP_BASE_URL: "http://moviepilot.example.local:3001",
      MP_API_TOKEN: "test-mp-token-1234",
      JELLYFIN_BASE_URL: "",
      JELLYFIN_API_KEY: "",
      JELLYFIN_USER: "",
    });
    expect(emptyJf.config.JELLYFIN_BASE_URL).toBeUndefined();
    expect(emptyJf.jellyfinApiKey).toBeUndefined();

    // Missing API key when URL is set fails fast
    expect(() =>
      readConfig({
        MCP_BEARER_TOKEN: "test-bearer-token-0123456789abcdef",
        MP_BASE_URL: "http://moviepilot.example.local:3001",
        MP_API_TOKEN: "test-mp-token-1234",
        JELLYFIN_BASE_URL: "http://jellyfin.example.local:8096",
      }),
    ).toThrow(/JELLYFIN_BASE_URL and JELLYFIN_API_KEY/u);
  });
});

describe("Jellyfin read-only client", () => {
  it("resolves target user by username and maps resume/nextUp/recentlyPlayed/library watch status", async () => {
    const fetchMock = vi.fn<typeof fetch>((url, init) => {
      const target =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      expect(init?.method).toBe("GET");
      expect((init?.headers as Record<string, string>)["Authorization"]).toBe(
        'MediaBrowser Token="jf-key-12345678"',
      );

      if (target.endsWith("/Users")) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { Id: "aaaa1111", Name: "admin", Policy: { IsDisabled: false } },
              {
                Id: "bbbb2222",
                Name: "viewer404",
                Policy: { IsDisabled: false },
              },
            ]),
            { status: 200 },
          ),
        );
      }
      if (target.includes("/Users/bbbb2222/Items/Resume")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              Items: [
                {
                  Id: "ep-1",
                  Name: "第三集",
                  SeriesName: "示例剧集",
                  ParentIndexNumber: 1,
                  IndexNumber: 3,
                  ProductionYear: 2025,
                  Type: "Episode",
                  RunTimeTicks: 40 * 600_000_000,
                  UserData: {
                    Played: false,
                    PlaybackPositionTicks: 20 * 600_000_000,
                    LastPlayedDate: "2026-12-30T12:00:00Z",
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (target.includes("/Shows/NextUp")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              Items: [
                {
                  Id: "ep-2",
                  Name: "第四集",
                  SeriesName: "示例剧集",
                  ParentIndexNumber: 1,
                  IndexNumber: 4,
                  Type: "Episode",
                  UserData: { Played: false },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (
        target.includes("IncludeItemTypes=Movie%2CEpisode") &&
        target.includes("Filters=IsPlayed")
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              Items: [
                {
                  Id: "mov-1",
                  Name: "已看电影",
                  ProductionYear: 2024,
                  Type: "Movie",
                  UserData: {
                    Played: true,
                    PlayCount: 1,
                    LastPlayedDate: "2026-12-29T10:00:00Z",
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (target.includes("IncludeItemTypes=Movie%2CSeries")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              TotalRecordCount: 2,
              Items: [
                {
                  Id: "mov-keep",
                  Name: "保留影片",
                  ProductionYear: 2024,
                  Type: "Movie",
                  UserData: {
                    Played: true,
                    LastPlayedDate: "2026-06-01T10:00:00Z",
                  },
                },
                {
                  Id: "ser-drop",
                  Name: "弃剧示例",
                  ProductionYear: 2025,
                  Type: "Series",
                  RecursiveItemCount: 20,
                  UserData: {
                    Played: false,
                    UnplayedItemCount: 18,
                    PlayedPercentage: 10,
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (
        target.includes("IncludeItemTypes=Episode") &&
        target.includes("Filters=IsPlayed")
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              TotalRecordCount: 2,
              Items: [
                {
                  Id: "ep-1",
                  SeriesId: "ser-drop",
                  ParentIndexNumber: 1,
                  IndexNumber: 1,
                  UserData: {
                    Played: true,
                    LastPlayedDate: "2026-05-01T10:00:00Z",
                  },
                },
                {
                  Id: "ep-2",
                  SeriesId: "ser-drop",
                  ParentIndexNumber: 1,
                  IndexNumber: 2,
                  UserData: {
                    Played: true,
                    LastPlayedDate: "2026-05-02T12:00:00Z",
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (
        target.includes("IncludeItemTypes=Episode") &&
        target.includes("Filters=IsResumable")
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              TotalRecordCount: 1,
              Items: [
                {
                  Id: "ep-3",
                  SeriesId: "ser-drop",
                  ParentIndexNumber: 1,
                  IndexNumber: 3,
                  UserData: {
                    Played: false,
                    PlaybackPositionTicks: 600_000_000,
                    LastPlayedDate: "2026-05-10T08:00:00Z",
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const jf = createJellyfinClient({
      baseUrl: "http://jf.example.local:8096",
      apiKey: "jf-key-12345678",
      user: "viewer404",
      timeoutMs: 5000,
      fetchImpl: fetchMock,
    });

    const resume = await jf.getResumeItems(5);
    expect(resume.user).toEqual({ id: "bbbb2222", name: "viewer404" });
    expect(resume.items[0]).toMatchObject({
      title: "第三集",
      seriesName: "示例剧集",
      seasonNumber: 1,
      episodeNumber: 3,
      playedPercentage: 50,
      positionMinutes: 20,
      runtimeMinutes: 40,
    });

    const nextUp = await jf.getNextUpItems(5);
    expect(nextUp.items[0]?.title).toBe("第四集");

    const recent = await jf.getRecentlyPlayedItems(5);
    expect(recent.items[0]).toMatchObject({
      title: "已看电影",
      played: true,
      playCount: 1,
    });

    const lib = await jf.listLibraryWatchStatus();
    expect(lib.items).toEqual([
      {
        title: "保留影片",
        year: "2024",
        mediaType: "电影",
        played: true,
        totalEpisodes: null,
        playedEpisodes: 1,
        inProgressEpisodes: 0,
        unplayedCount: 0,
        playedPercentage: 100,
        lastPlayedAt: "2026-06-01T10:00:00Z",
      },
      {
        title: "弃剧示例",
        year: "2025",
        mediaType: "电视剧",
        played: false,
        totalEpisodes: 20,
        playedEpisodes: 2,
        inProgressEpisodes: 1,
        unplayedCount: 18,
        playedPercentage: 10,
        lastPlayedAt: "2026-05-10T08:00:00Z",
        lastWatchedEpisode: "S01E03",
      },
    ]);
  });
});

describe("MoviePilot HTTP client", () => {
  it("sends X-API-KEY and deletesrc/deletedest query params with id body", async () => {
    const fetchMock = vi.fn<typeof fetch>((url, init) => {
      const targetUrl =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      expect(targetUrl).toBe(
        "http://mp.example.local:3001/api/v1/history/transfer?deletesrc=true&deletedest=true",
      );
      expect(init?.method).toBe("DELETE");
      expect((init?.headers as Record<string, string>)["X-API-KEY"]).toBe(
        "secret-api-key",
      );
      expect(init?.body).toBe(JSON.stringify({ id: 42 }));
      return Promise.resolve(
        new Response(JSON.stringify({ success: true, message: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const client = createMpClient({
      baseUrl: "http://mp.example.local:3001",
      apiToken: "secret-api-key",
      timeoutMs: 5000,
      deleteTimeoutMs: 10000,
      fetchImpl: fetchMock,
    });
    const res = await client.deleteTransferHistory(42, {
      deleteSource: true,
      deleteDestination: true,
    });
    expect(res).toEqual({ success: true, message: "ok" });
  });

  it("maps 401/403 responses to MP_AUTH_FAILED", async () => {
    const client = createMpClient({
      baseUrl: "http://mp.example.local:3001",
      apiToken: "bad-key",
      timeoutMs: 5000,
      deleteTimeoutMs: 5000,
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ detail: "invalid api key" }), {
            status: 401,
          }),
        ),
    });
    await expect(client.listSubscriptions()).rejects.toMatchObject({
      name: "MpAdapterError",
      code: "MP_AUTH_FAILED",
    } satisfies Partial<MpAdapterError>);
  });
});

describe("CleanupJobManager", () => {
  it("returns immediately, respects concurrency limit, deduplicates IDs, and records partial failures", async () => {
    const manager = new CleanupJobManager({
      maxConcurrency: 2,
      ttlMs: 60_000,
      maxRetries: 0,
    });
    let active = 0;
    let peakActive = 0;

    const started = manager.start(
      {
        historyIds: [101, 102, 103, 102, 104],
        deleteSource: true,
        deleteDestination: true,
        concurrency: 4,
        label: "测试剧集 S01",
      },
      async (historyId) => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        if (historyId === 103) {
          throw new Error("disk busy");
        }
      },
    );

    expect(started.status).toBe("running");
    expect(started.total).toBe(4);
    expect(started.concurrency).toBe(2);

    // Wait for background job completion
    for (let i = 0; i < 40; i += 1) {
      const snap = manager.get(started.jobId);
      if (snap && snap.status !== "running" && snap.status !== "queued") break;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    const done = manager.get(started.jobId);
    expect(done).not.toBeNull();
    expect(done!.status).toBe("completed_with_errors");
    expect(done!.processed).toBe(4);
    expect(done!.succeeded).toBe(3);
    expect(done!.failed).toBe(1);
    expect(done!.failedItems).toEqual([
      { historyId: 103, error: "disk busy", reason: "error", attempts: 1 },
    ]);
    expect(peakActive).toBeLessThanOrEqual(2);
  });

  it("enforces global serial queue across multiple simultaneously submitted jobs", async () => {
    const finishedIds: string[] = [];
    const manager = new CleanupJobManager({
      maxConcurrency: 1,
      maxRetries: 0,
      onJobFinished: (snap) => finishedIds.push(snap.jobId),
    });

    let globalActive = 0;
    let peakGlobalActive = 0;
    const order: number[] = [];

    const exec = async (id: number) => {
      globalActive += 1;
      peakGlobalActive = Math.max(peakGlobalActive, globalActive);
      order.push(id);
      await new Promise((resolve) => setTimeout(resolve, 10));
      globalActive -= 1;
    };

    const j1 = manager.start(
      {
        historyIds: [1, 2],
        deleteSource: true,
        deleteDestination: true,
        concurrency: 2,
      },
      exec,
    );
    const j2 = manager.start(
      {
        historyIds: [3, 4],
        deleteSource: true,
        deleteDestination: true,
        concurrency: 2,
      },
      exec,
    );
    const j3 = manager.start(
      {
        historyIds: [5],
        deleteSource: true,
        deleteDestination: true,
        concurrency: 2,
      },
      exec,
    );

    expect(j1.status).toBe("running");
    expect(j1.queuePosition).toBe(0);
    expect(j2.status).toBe("queued");
    expect(j2.queuePosition).toBe(1);
    expect(j3.status).toBe("queued");
    expect(j3.queuePosition).toBe(2);

    for (let i = 0; i < 60; i += 1) {
      const s3 = manager.get(j3.jobId);
      if (s3 && s3.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    expect(peakGlobalActive).toBe(1);
    expect(order).toEqual([1, 2, 3, 4, 5]);
    expect(finishedIds).toEqual([j1.jobId, j2.jobId, j3.jobId]);
    expect(manager.get(j2.jobId)?.status).toBe("completed");
    expect(manager.get(j3.jobId)?.status).toBe("completed");
  });

  it("reconciles timed-out deletes as verifiedAfterTimeout and retries transient errors idempotently", async () => {
    const manager = new CleanupJobManager({
      maxConcurrency: 1,
      maxRetries: 1,
      timeoutRetryDelayMs: 5,
      retryDelayMs: 5,
    });

    const attempts = new Map<number, number>();
    const started = manager.start(
      {
        historyIds: [201, 202, 203, 204],
        deleteSource: true,
        deleteDestination: true,
        concurrency: 1,
      },
      (id) => {
        const count = (attempts.get(id) ?? 0) + 1;
        attempts.set(id, count);

        // 201: times out on attempt 1, confirmed already_missing on attempt 2
        if (id === 201) {
          if (count === 1) {
            return Promise.reject(
              new MpAdapterError("MP_TIMEOUT", "timed out after 120s"),
            );
          }
          return Promise.resolve({ status: "already_missing" });
        }
        // 202: transient failure on attempt 1, succeeds on attempt 2
        if (id === 202) {
          if (count === 1) {
            return Promise.reject(new Error("源文件删除失败"));
          }
          return Promise.resolve({ status: "deleted" });
        }
        // 203: auth failure is non-retryable (must fail on attempt 1)
        if (id === 203) {
          return Promise.reject(
            new MpAdapterError("MP_AUTH_FAILED", "unauthorized"),
          );
        }
        // 204: already missing on attempt 1
        return Promise.resolve({ status: "already_missing" });
      },
    );

    for (let i = 0; i < 60; i += 1) {
      const snap = manager.get(started.jobId);
      if (snap && snap.status !== "running" && snap.status !== "queued") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const done = manager.get(started.jobId);
    expect(done).not.toBeNull();
    expect(done!.status).toBe("completed_with_errors");
    expect(done!.processed).toBe(4);
    expect(done!.succeeded).toBe(3);
    expect(done!.failed).toBe(1);
    expect(done!.verifiedAfterTimeout).toBe(1);
    expect(done!.retriedSucceeded).toBe(1);
    expect(done!.alreadyMissing).toBe(1);
    expect(attempts.get(203)).toBe(1);
    expect(done!.failedItems).toEqual([
      {
        historyId: 203,
        error: "unauthorized",
        reason: "error",
        attempts: 1,
      },
    ]);
  });
});

describe("cleanup candidates aggregation", () => {
  it("deduplicates hardlinked fileids and filters out titles no longer in library", async () => {
    const fakeClient = {
      listMediaServerClients: () => Promise.resolve([{ name: "Jellyfin" }]),
      listMediaServerLibraries: () =>
        Promise.resolve({ data: [{ id: "lib1", name: "电影", type: "电影" }] }),
      browseMediaServerLibrary: () =>
        Promise.resolve({
          data: {
            has_more: false,
            items: [
              {
                title: "保留影片",
                year: 2024,
                media_type: "电影",
                played: true,
                unplayed_count: 0,
                played_percentage: 100,
              },
            ],
          },
        }),
      listTransferHistory: () =>
        Promise.resolve({
          data: {
            total: 3,
            list: [
              {
                id: 1,
                title: "保留影片",
                year: "2024",
                type: "电影",
                mode: "link",
                date: "2025-01-01 12:00:00",
                src_fileitem: { fileid: "44:999", size: 10 * 1024 ** 3 },
              },
              {
                id: 2,
                title: "保留影片",
                year: "2024",
                type: "电影",
                mode: "link",
                date: "2025-01-02 12:00:00",
                // Same fileid as id=1 -> must not double count!
                src_fileitem: { fileid: "44:999", size: 10 * 1024 ** 3 },
              },
              {
                id: 3,
                title: "已删除旧片",
                year: "2020",
                type: "电影",
                mode: "link",
                date: "2024-01-01 12:00:00",
                src_fileitem: { fileid: "44:888", size: 50 * 1024 ** 3 },
              },
            ],
          },
        }),
    } as unknown as MpClient;

    const snap = await buildCleanupCandidatesSnapshot(
      fakeClient,
      Date.parse("2026-01-02T12:00:00Z"),
    );
    const inLib = filterCleanupCandidates(snap, { inLibraryOnly: true });
    expect(inLib).toHaveLength(1);
    expect(inLib[0]).toMatchObject({
      title: "保留影片",
      sizeGb: 10,
      watched: true,
      inLibrary: true,
      hasHardlink: true,
    });

    const includeMissing = filterCleanupCandidates(snap, {
      inLibraryOnly: false,
    });
    expect(includeMissing).toHaveLength(2);
    expect(includeMissing[0]?.title).toBe("已删除旧片");
  });

  it("classifies completed/abandoned/in_progress/never_watched and builds prepareCleanupPlan", async () => {
    const fakeClient = {
      listTransferHistory: () =>
        Promise.resolve({
          data: {
            total: 4,
            list: [
              {
                id: 10,
                title: "已看完老剧",
                year: "2025",
                type: "电视剧",
                mode: "link",
                date: "2026-01-01 12:00:00",
                src_fileitem: { fileid: "44:10", size: 25 * 1024 ** 3 },
              },
              {
                id: 20,
                title: "弃剧三个月",
                year: "2025",
                type: "电视剧",
                mode: "link",
                date: "2026-02-01 12:00:00",
                src_fileitem: { fileid: "44:20", size: 40 * 1024 ** 3 },
              },
              {
                id: 21,
                title: "弃剧三个月",
                year: "2025",
                type: "电视剧",
                mode: "link",
                date: "2026-02-01 12:05:00",
                src_fileitem: { fileid: "44:21", size: 40 * 1024 ** 3 },
              },
              {
                id: 30,
                title: "正在追的新剧",
                year: "2026",
                type: "电视剧",
                mode: "link",
                date: "2026-12-01 12:00:00",
                src_fileitem: { fileid: "44:30", size: 30 * 1024 ** 3 },
              },
              {
                id: 40,
                title: "吃灰半年没看",
                year: "2024",
                type: "电影",
                mode: "link",
                date: "2026-05-01 12:00:00",
                src_fileitem: { fileid: "44:40", size: 15 * 1024 ** 3 },
              },
            ],
          },
        }),
    } as unknown as MpClient;

    const fakeJellyfin: JellyfinClient = {
      resolveUser: () => Promise.resolve({ id: "u404", name: "viewer404" }),
      getResumeItems: () =>
        Promise.resolve({ user: { id: "u404", name: "viewer404" }, items: [] }),
      getNextUpItems: () =>
        Promise.resolve({ user: { id: "u404", name: "viewer404" }, items: [] }),
      getRecentlyPlayedItems: () =>
        Promise.resolve({ user: { id: "u404", name: "viewer404" }, items: [] }),
      listLibraryWatchStatus: () =>
        Promise.resolve({
          user: { id: "u404", name: "viewer404" },
          items: [
            {
              title: "已看完老剧",
              year: "2025",
              mediaType: "电视剧",
              played: true,
              totalEpisodes: 24,
              playedEpisodes: 24,
              inProgressEpisodes: 0,
              unplayedCount: 0,
              playedPercentage: 100,
              lastPlayedAt: "2026-06-01T12:00:00Z",
              lastWatchedEpisode: "S01E24",
            },
            {
              title: "弃剧三个月",
              year: "2025",
              mediaType: "电视剧",
              played: false,
              totalEpisodes: 40,
              playedEpisodes: 5,
              inProgressEpisodes: 1,
              unplayedCount: 35,
              playedPercentage: 12.5,
              lastPlayedAt: "2026-07-01T12:00:00Z",
              lastWatchedEpisode: "S01E06",
            },
            {
              title: "正在追的新剧",
              year: "2026",
              mediaType: "电视剧",
              played: false,
              totalEpisodes: 20,
              playedEpisodes: 3,
              inProgressEpisodes: 1,
              unplayedCount: 17,
              playedPercentage: 15,
              lastPlayedAt: "2026-12-25T12:00:00Z",
              lastWatchedEpisode: "S01E04",
            },
            {
              title: "吃灰半年没看",
              year: "2024",
              mediaType: "电影",
              played: false,
              totalEpisodes: null,
              playedEpisodes: 0,
              inProgressEpisodes: 0,
              unplayedCount: 1,
              playedPercentage: 0,
            },
          ],
        }),
    };

    const snap = await buildCleanupCandidatesSnapshot(
      fakeClient,
      Date.parse("2026-12-31T12:00:00Z"),
      fakeJellyfin,
    );
    expect(snap.watchStatusSource).toBe("jellyfin");
    expect(snap.watchStatusUser).toBe("viewer404");

    const summary = summarizeWatchStates(snap.items, 90, true);
    expect(summary).toEqual({
      completed: 1,
      abandoned: 1,
      in_progress: 1,
      never_watched: 1,
      unknown: 0,
      stale: 3,
    });

    const abandoned = filterCleanupCandidates(snap, {
      watchState: "abandoned",
      inactiveDays: 90,
    });
    expect(abandoned).toHaveLength(1);
    expect(abandoned[0]).toMatchObject({
      title: "弃剧三个月",
      watchState: "abandoned",
      lastWatchedEpisode: "S01E06",
      daysSinceLastPlayed: 183,
      sizeGb: 80,
    });
    // Ensure historyIds are omitted from candidate list view
    expect("historyIds" in abandoned[0]!).toBe(false);

    const staleByInactive = filterCleanupCandidates(snap, {
      watchState: "stale",
      inactiveDays: 90,
      sortBy: "inactive",
    });
    expect(staleByInactive.map((i) => i.title)).toEqual([
      "吃灰半年没看",
      "已看完老剧",
      "弃剧三个月",
    ]);

    const plan = prepareCleanupPlan(
      snap,
      ["弃剧三个月", "正在追的新剧", "不存在片名"],
      {
        inactiveDays: 90,
        protectRecentDays: 30,
      },
    );
    expect(plan.matchedCount).toBe(2);
    expect(plan.totalRecords).toBe(3);
    expect(plan.totalSizeGb).toBe(110);
    expect(plan.unmatchedTitles).toEqual(["不存在片名"]);
    expect(plan.entries[0]).toMatchObject({
      title: "弃剧三个月",
      watchState: "abandoned",
      historyIds: [20, 21],
      warnings: [],
    });
    expect(plan.entries[1]?.warnings.length).toBeGreaterThan(0);
    expect(plan.recommendedBatches).toEqual([
      {
        batchIndex: 1,
        label: "弃剧三个月、正在追的新剧",
        count: 3,
        historyIds: [20, 21, 30],
      },
    ]);
  });
});
