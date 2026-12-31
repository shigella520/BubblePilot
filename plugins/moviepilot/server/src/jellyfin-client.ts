import { MpAdapterError } from "./errors.js";

export interface JellyfinClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Username or 32-char Jellyfin userId. When omitted, picks the single/first active user. */
  user?: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export interface JellyfinResolvedUser {
  id: string;
  name: string;
}

export interface JellyfinWatchEntry {
  id?: string;
  title: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  year?: string;
  type: string;
  played: boolean;
  playedPercentage?: number;
  positionMinutes?: number;
  runtimeMinutes?: number;
  lastPlayedAt?: string;
  playCount?: number;
}

export interface JellyfinLibraryWatchItem {
  title: string;
  originalTitle?: string;
  year?: string;
  mediaType: string;
  played: boolean;
  unplayedCount: number | null;
  playedPercentage: number | null;
}

export interface JellyfinClient {
  resolveUser(): Promise<JellyfinResolvedUser>;
  getResumeItems(limit: number): Promise<{
    user: JellyfinResolvedUser;
    items: JellyfinWatchEntry[];
  }>;
  getNextUpItems(limit: number): Promise<{
    user: JellyfinResolvedUser;
    items: JellyfinWatchEntry[];
  }>;
  getRecentlyPlayedItems(limit: number): Promise<{
    user: JellyfinResolvedUser;
    items: JellyfinWatchEntry[];
  }>;
  listLibraryWatchStatus(): Promise<{
    user: JellyfinResolvedUser;
    items: JellyfinLibraryWatchItem[];
  }>;
}

const USER_CACHE_TTL_MS = 300_000;
const LIBRARY_PAGE_SIZE = 200;
const MAX_LIBRARY_PAGES = 20;
const TICKS_PER_MINUTE = 600_000_000;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map((item) => asRecord(item)) : [];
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

function normalizeId(raw: string): string {
  return raw.trim().toLowerCase().replace(/-/gu, "");
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function mapWatchEntry(
  raw: Record<string, unknown>,
): JellyfinWatchEntry | null {
  const name = pickStr(raw, "Name");
  const seriesName = pickStr(raw, "SeriesName");
  const title = name ?? seriesName;
  if (!title) return null;

  const itemType = pickStr(raw, "Type");
  const type =
    itemType === "Movie"
      ? "电影"
      : itemType === "Episode" || itemType === "Series"
        ? "电视剧"
        : (itemType ?? "未知");

  const userData = asRecord(raw.UserData);
  const runTimeTicks = pickNum(raw, "RunTimeTicks");
  const positionTicks = pickNum(userData, "PlaybackPositionTicks");

  let playedPercentage = pickNum(userData, "PlayedPercentage");
  if (
    playedPercentage === undefined &&
    positionTicks !== undefined &&
    runTimeTicks !== undefined &&
    runTimeTicks > 0
  ) {
    playedPercentage = (positionTicks / runTimeTicks) * 100;
  }

  const id = pickStr(raw, "Id");
  const seasonNumber = pickNum(raw, "ParentIndexNumber");
  const episodeNumber = pickNum(raw, "IndexNumber");
  const year = pickStr(raw, "ProductionYear");
  const lastPlayedAt = pickStr(userData, "LastPlayedDate");
  const playCount = pickNum(userData, "PlayCount");

  return {
    ...(id ? { id } : {}),
    title,
    ...(seriesName ? { seriesName } : {}),
    ...(seasonNumber !== undefined ? { seasonNumber } : {}),
    ...(episodeNumber !== undefined ? { episodeNumber } : {}),
    ...(year ? { year } : {}),
    type,
    played: userData.Played === true,
    ...(playedPercentage !== undefined
      ? {
          playedPercentage: round1(
            Math.min(100, Math.max(0, playedPercentage)),
          ),
        }
      : {}),
    ...(positionTicks !== undefined && positionTicks > 0
      ? { positionMinutes: Math.round(positionTicks / TICKS_PER_MINUTE) }
      : {}),
    ...(runTimeTicks !== undefined && runTimeTicks > 0
      ? { runtimeMinutes: Math.round(runTimeTicks / TICKS_PER_MINUTE) }
      : {}),
    ...(lastPlayedAt ? { lastPlayedAt } : {}),
    ...(playCount !== undefined ? { playCount } : {}),
  };
}

export function createJellyfinClient(
  options: JellyfinClientOptions,
): JellyfinClient {
  const fetchFn = options.fetchImpl ?? fetch;
  const base = options.baseUrl.replace(/\/+$/u, "");
  let cachedUser: { value: JellyfinResolvedUser; expiresAt: number } | null =
    null;

  async function requestGet(
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
  ): Promise<unknown> {
    const params = new URLSearchParams();
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== "") params.set(k, String(v));
      }
    }
    const qs = params.toString();
    const url = `${base}${path}${qs ? `?${qs}` : ""}`;

    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `MediaBrowser Token="${options.apiKey}"`,
        },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (cause) {
      if (cause instanceof Error && cause.name === "TimeoutError") {
        throw new MpAdapterError(
          "MP_TIMEOUT",
          `Jellyfin request timed out after ${Math.round(options.timeoutMs / 1000)}s`,
        );
      }
      throw new MpAdapterError(
        "MP_UNAVAILABLE",
        `Failed to reach Jellyfin: ${cause instanceof Error ? cause.message : "network error"}`,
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
        typeof parsed === "string" ? parsed : `HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) {
        throw new MpAdapterError(
          "MP_AUTH_FAILED",
          `Jellyfin authentication failed (${response.status}): ${detail}`,
        );
      }
      if (response.status === 404) {
        throw new MpAdapterError(
          "MP_NOT_FOUND",
          `Jellyfin resource not found: ${detail}`,
        );
      }
      throw new MpAdapterError(
        "MP_UPSTREAM_ERROR",
        `Jellyfin returned HTTP ${response.status}: ${detail}`,
      );
    }

    return parsed;
  }

  async function resolveUser(): Promise<JellyfinResolvedUser> {
    const now = Date.now();
    if (cachedUser && cachedUser.expiresAt > now) {
      return cachedUser.value;
    }

    const rawUsers = await requestGet("/Users");
    const users = asArray(rawUsers)
      .map((u) => ({
        id: pickStr(u, "Id") ?? "",
        name: pickStr(u, "Name") ?? "",
        disabled: asRecord(u.Policy).IsDisabled === true,
      }))
      .filter((u) => u.id.length > 0 && u.name.length > 0);

    if (users.length === 0) {
      throw new MpAdapterError(
        "MP_NOT_FOUND",
        "Jellyfin returned no users; verify JELLYFIN_API_KEY permissions.",
      );
    }

    let matched: { id: string; name: string } | undefined;
    if (options.user) {
      const wanted = options.user.trim();
      const wantedId = normalizeId(wanted);
      const wantedName = wanted.toLowerCase();
      matched =
        users.find((u) => normalizeId(u.id) === wantedId) ??
        users.find((u) => u.name.toLowerCase() === wantedName);
      if (!matched) {
        throw new MpAdapterError(
          "MP_NOT_FOUND",
          `Configured JELLYFIN_USER "${wanted}" was not found on Jellyfin server.`,
        );
      }
    } else {
      matched = users.find((u) => !u.disabled) ?? users[0];
    }

    if (!matched) {
      throw new MpAdapterError(
        "MP_NOT_FOUND",
        "Unable to resolve a Jellyfin user.",
      );
    }

    const value: JellyfinResolvedUser = { id: matched.id, name: matched.name };
    cachedUser = { value, expiresAt: now + USER_CACHE_TTL_MS };
    return value;
  }

  return {
    resolveUser,

    async getResumeItems(limit) {
      const user = await resolveUser();
      const raw = await requestGet(
        `/Users/${encodeURIComponent(user.id)}/Items/Resume`,
        {
          Limit: limit,
          Recursive: true,
          MediaTypes: "Video",
          Fields: "ProductionYear,UserData",
          EnableImageTypes: "None",
        },
      );
      const items = asArray(asRecord(raw).Items)
        .map(mapWatchEntry)
        .filter((x): x is JellyfinWatchEntry => x !== null);
      return { user, items };
    },

    async getNextUpItems(limit) {
      const user = await resolveUser();
      const raw = await requestGet("/Shows/NextUp", {
        UserId: user.id,
        Limit: limit,
        Fields: "ProductionYear,UserData",
        EnableImageTypes: "None",
      });
      const items = asArray(asRecord(raw).Items)
        .map(mapWatchEntry)
        .filter((x): x is JellyfinWatchEntry => x !== null);
      return { user, items };
    },

    async getRecentlyPlayedItems(limit) {
      const user = await resolveUser();
      const raw = await requestGet(
        `/Users/${encodeURIComponent(user.id)}/Items`,
        {
          Recursive: true,
          IncludeItemTypes: "Movie,Episode",
          Filters: "IsPlayed",
          SortBy: "DatePlayed",
          SortOrder: "Descending",
          Limit: limit,
          Fields: "ProductionYear,UserData",
          EnableImageTypes: "None",
        },
      );
      const items = asArray(asRecord(raw).Items)
        .map(mapWatchEntry)
        .filter((x): x is JellyfinWatchEntry => x !== null);
      return { user, items };
    },

    async listLibraryWatchStatus() {
      const user = await resolveUser();
      const entries: JellyfinLibraryWatchItem[] = [];
      let startIndex = 0;

      for (let page = 0; page < MAX_LIBRARY_PAGES; page += 1) {
        const raw = await requestGet(
          `/Users/${encodeURIComponent(user.id)}/Items`,
          {
            Recursive: true,
            IncludeItemTypes: "Movie,Series",
            StartIndex: startIndex,
            Limit: LIBRARY_PAGE_SIZE,
            Fields: "OriginalTitle,ProductionYear,UserData",
            EnableImageTypes: "None",
          },
        );
        const rec = asRecord(raw);
        const batch = asArray(rec.Items);
        if (batch.length === 0) break;

        for (const item of batch) {
          const title = pickStr(item, "Name");
          if (!title) continue;
          const originalTitle = pickStr(item, "OriginalTitle");
          const year = pickStr(item, "ProductionYear");
          const itemType = pickStr(item, "Type");
          const userData = asRecord(item.UserData);
          const played = userData.Played === true;
          const unplayedCount = pickNum(userData, "UnplayedItemCount") ?? null;
          const playedPercentage =
            pickNum(userData, "PlayedPercentage") ?? (played ? 100 : null);

          entries.push({
            title,
            ...(originalTitle ? { originalTitle } : {}),
            ...(year ? { year } : {}),
            mediaType: itemType === "Series" ? "电视剧" : "电影",
            played,
            unplayedCount,
            playedPercentage,
          });
        }

        startIndex += batch.length;
        const total = pickNum(rec, "TotalRecordCount");
        if (
          batch.length < LIBRARY_PAGE_SIZE ||
          (total !== undefined && startIndex >= total)
        ) {
          break;
        }
      }

      return { user, items: entries };
    },
  };
}
