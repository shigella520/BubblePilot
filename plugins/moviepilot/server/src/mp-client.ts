import { MpAdapterError } from "./errors.js";

export interface MpClientOptions {
  baseUrl: string;
  apiToken: string;
  timeoutMs: number;
  deleteTimeoutMs: number;
  fetchImpl?: typeof fetch;
}

export interface MpClient {
  searchMedia(params: {
    title: string;
    type?: string;
    page?: number;
    count?: number;
    mediaSource?: string;
  }): Promise<unknown>;
  getMediaDetail(params: {
    mediaId: string;
    mediaSource: string;
    typeName: string;
  }): Promise<unknown>;
  searchMediaServer(keyword: string): Promise<unknown>;
  checkMediaServerExists(params: {
    title?: string;
    year?: string;
    mtype?: string;
    mediaSource?: string;
    mediaId?: string;
    season?: number;
  }): Promise<unknown>;
  listMediaServerClients(): Promise<unknown>;
  listMediaServerLibraries(server: string): Promise<unknown>;
  browseMediaServerLibrary(params: {
    server: string;
    libraryId?: string;
    playedFilter?: "played" | "unplayed";
    startIndex?: number;
    limit?: number;
  }): Promise<unknown>;
  listLatestMedia(params: { server: string; count?: number }): Promise<unknown>;
  listPlayingMedia(params: {
    server: string;
    count?: number;
  }): Promise<unknown>;
  getDashboardStatistic(server?: string): Promise<unknown>;
  getDashboardStorage(): Promise<unknown>;
  listSubscriptions(): Promise<unknown>;
  getSubscription(subscribeId: number): Promise<unknown>;
  addSubscription(payload: Record<string, unknown>): Promise<unknown>;
  updateSubscription(payload: Record<string, unknown>): Promise<unknown>;
  updateSubscriptionStatus(
    subscribeId: number,
    state: "R" | "S",
  ): Promise<unknown>;
  searchSubscription(subscribeId: number): Promise<unknown>;
  deleteSubscription(subscribeId: number): Promise<unknown>;
  listActiveDownloads(downloader?: string): Promise<unknown>;
  listTransferHistory(params: {
    title?: string;
    page?: number;
    count?: number;
    status?: boolean;
  }): Promise<unknown>;
  redoTransferHistory(historyId: number): Promise<unknown>;
  deleteTransferHistory(
    historyId: number,
    options: { deleteSource: boolean; deleteDestination: boolean },
  ): Promise<unknown>;
}

export function normalizeMediaType(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "movie" || lowered === "电影") return "电影";
  if (
    lowered === "tv" ||
    lowered === "series" ||
    lowered === "show" ||
    lowered === "电视剧"
  ) {
    return "电视剧";
  }
  if (lowered === "music" || lowered === "音乐") return "音乐";
  return raw.trim();
}

export function normalizeMediaSource(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "tmdb" || lowered === "themoviedb") return "themoviedb";
  return lowered;
}

function buildQuery(
  entries: Record<string, string | number | boolean | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== "") {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function createMpClient(options: MpClientOptions): MpClient {
  const fetchFn = options.fetchImpl ?? fetch;
  const base = options.baseUrl.replace(/\/+$/u, "");

  async function request(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts?: { body?: unknown; timeoutMs?: number },
  ): Promise<unknown> {
    const url = `${base}${path}`;
    const timeoutMs = opts?.timeoutMs ?? options.timeoutMs;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-API-KEY": options.apiToken,
    };
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (opts?.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    let response: Response;
    try {
      response = await fetchFn(url, init);
    } catch (cause) {
      if (cause instanceof Error && cause.name === "TimeoutError") {
        throw new MpAdapterError(
          "MP_TIMEOUT",
          `MoviePilot request timed out after ${Math.round(timeoutMs / 1000)}s`,
        );
      }
      throw new MpAdapterError(
        "MP_UNAVAILABLE",
        `Failed to reach MoviePilot: ${cause instanceof Error ? cause.message : "network error"}`,
      );
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text.trim().length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = text.slice(0, 400);
      }
    }

    if (!response.ok) {
      const detail =
        typeof parsed === "object" && parsed !== null && "detail" in parsed
          ? String(parsed.detail)
          : typeof parsed === "object" && parsed !== null && "message" in parsed
            ? String(parsed.message)
            : typeof parsed === "string"
              ? parsed
              : `HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) {
        throw new MpAdapterError(
          "MP_AUTH_FAILED",
          `MoviePilot authentication/authorization failed (${response.status}): ${detail}`,
        );
      }
      if (response.status === 404) {
        throw new MpAdapterError(
          "MP_NOT_FOUND",
          `MoviePilot resource not found: ${detail}`,
        );
      }
      throw new MpAdapterError(
        "MP_UPSTREAM_ERROR",
        `MoviePilot returned HTTP ${response.status}: ${detail}`,
      );
    }

    return parsed;
  }

  return {
    searchMedia(params) {
      const qs = buildQuery({
        title: params.title,
        type: params.type ?? "media",
        page: params.page ?? 1,
        count: params.count ?? 8,
        media_source: params.mediaSource
          ? normalizeMediaSource(params.mediaSource)
          : undefined,
      });
      return request("GET", `/api/v1/media/search${qs}`);
    },
    getMediaDetail(params) {
      const qs = buildQuery({
        media_source: normalizeMediaSource(params.mediaSource),
        type_name: normalizeMediaType(params.typeName),
      });
      return request(
        "GET",
        `/api/v1/media/${encodeURIComponent(params.mediaId)}${qs}`,
      );
    },
    searchMediaServer(keyword) {
      return request(
        "GET",
        `/api/v1/mediaserver/search${buildQuery({ keyword })}`,
      );
    },
    checkMediaServerExists(params) {
      const qs = buildQuery({
        title: params.title,
        year: params.year,
        mtype: params.mtype ? normalizeMediaType(params.mtype) : undefined,
        media_source: params.mediaSource
          ? normalizeMediaSource(params.mediaSource)
          : undefined,
        media_id: params.mediaId,
        season: params.season,
      });
      return request("GET", `/api/v1/mediaserver/exists${qs}`);
    },
    listMediaServerClients() {
      return request("GET", "/api/v1/mediaserver/clients");
    },
    listMediaServerLibraries(server) {
      return request(
        "GET",
        `/api/v1/mediaserver/library${buildQuery({ server })}`,
      );
    },
    browseMediaServerLibrary(params) {
      const qs = buildQuery({
        server: params.server,
        library_id: params.libraryId,
        played_filter: params.playedFilter,
        start_index: params.startIndex ?? 0,
        limit: params.limit ?? 100,
      });
      return request("GET", `/api/v1/mediaserver/browse${qs}`);
    },
    listLatestMedia(params) {
      const qs = buildQuery({
        server: params.server,
        count: params.count ?? 15,
      });
      return request("GET", `/api/v1/mediaserver/latest${qs}`);
    },
    listPlayingMedia(params) {
      const qs = buildQuery({
        server: params.server,
        count: params.count ?? 12,
      });
      return request("GET", `/api/v1/mediaserver/playing${qs}`);
    },
    getDashboardStatistic(server) {
      return request(
        "GET",
        `/api/v1/dashboard/statistic${buildQuery({ name: server })}`,
      );
    },
    getDashboardStorage() {
      return request("GET", "/api/v1/dashboard/storage");
    },
    listSubscriptions() {
      return request("GET", "/api/v1/subscribe/");
    },
    getSubscription(subscribeId) {
      return request("GET", `/api/v1/subscribe/${subscribeId}`);
    },
    addSubscription(payload) {
      return request("POST", "/api/v1/subscribe/", { body: payload });
    },
    updateSubscription(payload) {
      return request("PUT", "/api/v1/subscribe/", { body: payload });
    },
    updateSubscriptionStatus(subscribeId, state) {
      return request(
        "PUT",
        `/api/v1/subscribe/status/${subscribeId}${buildQuery({ state })}`,
      );
    },
    searchSubscription(subscribeId) {
      return request("POST", `/api/v1/subscribe/search/${subscribeId}`);
    },
    deleteSubscription(subscribeId) {
      return request("DELETE", `/api/v1/subscribe/${subscribeId}`);
    },
    listActiveDownloads(downloader) {
      return request(
        "GET",
        `/api/v1/download/${buildQuery({ name: downloader })}`,
      );
    },
    listTransferHistory(params) {
      const qs = buildQuery({
        title: params.title,
        page: params.page ?? 1,
        count: params.count ?? 30,
        status: params.status,
      });
      return request("GET", `/api/v1/history/transfer${qs}`);
    },
    redoTransferHistory(historyId) {
      return request("POST", `/api/v1/history/transfer/${historyId}/ai-redo`);
    },
    deleteTransferHistory(historyId, opts) {
      const qs = buildQuery({
        deletesrc: opts.deleteSource,
        deletedest: opts.deleteDestination,
      });
      return request("DELETE", `/api/v1/history/transfer${qs}`, {
        body: { id: historyId },
        timeoutMs: options.deleteTimeoutMs,
      });
    },
  };
}
