import { describe, expect, it, vi } from "vitest";
import { CleanupJobManager } from "../src/cleanup-jobs.js";
import { readConfig } from "../src/config.js";
import type { MpAdapterError } from "../src/errors.js";
import {
  createMpClient,
  normalizeMediaSource,
  normalizeMediaType,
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
    const manager = new CleanupJobManager({ maxConcurrency: 2, ttlMs: 60_000 });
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
      if (snap && snap.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    const done = manager.get(started.jobId);
    expect(done).not.toBeNull();
    expect(done!.status).toBe("completed_with_errors");
    expect(done!.processed).toBe(4);
    expect(done!.succeeded).toBe(3);
    expect(done!.failed).toBe(1);
    expect(done!.failedItems).toEqual([{ historyId: 103, error: "disk busy" }]);
    expect(peakActive).toBeLessThanOrEqual(2);
  });
});
