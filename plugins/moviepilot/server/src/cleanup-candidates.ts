import type { JellyfinClient } from "./jellyfin-client.js";
import { normalizeMediaType, type MpClient } from "./mp-client.js";

export type WatchState =
  "completed" | "abandoned" | "in_progress" | "never_watched" | "unknown";

export type WatchStateFilter =
  "all" | "completed" | "abandoned" | "in_progress" | "never_watched" | "stale";

export interface CleanupCandidateItem {
  title: string;
  year?: string;
  mediaType: string;
  mediaSource?: string;
  mediaId?: string;
  recordCount: number;
  seasons: string[];
  sizeBytes: number;
  sizeGb: number;
  firstTransferredAt?: string;
  lastTransferredAt?: string;
  ageDays: number | null;
  inLibrary: boolean;
  watched: boolean | null;
  totalEpisodes: number | null;
  playedEpisodes: number | null;
  inProgressEpisodes: number | null;
  unplayedEpisodes: number | null;
  watchedPercent: number | null;
  lastPlayedAt?: string;
  daysSinceLastPlayed: number | null;
  lastWatchedEpisode?: string;
  hasHardlink: boolean;
  hasDownloadHash: boolean;
  transferModes: string[];
  /** Sorted transfer history IDs backing this grouped title (stripped from list views, exposed by mp_prepare_cleanup). */
  historyIds: number[];
}

export interface CleanupCandidateView extends Omit<
  CleanupCandidateItem,
  "historyIds"
> {
  watchState: WatchState;
}

export interface CleanupCandidatesQuery {
  mediaType?: "all" | "movie" | "tv";
  watched?: "all" | "played" | "unplayed";
  watchState?: WatchStateFilter;
  inactiveDays?: number;
  minSizeGb?: number;
  minAgeDays?: number;
  inLibraryOnly?: boolean;
  sortBy?: "size" | "age" | "inactive";
  limit?: number;
  refresh?: boolean;
}

export interface CleanupCandidatesSnapshot {
  snapshotAt: string;
  server: string | null;
  watchStatusSource: "jellyfin" | "moviepilot";
  watchStatusUser?: string;
  scannedTransferRecords: number;
  totalTransferRecords: number;
  transferTruncated: boolean;
  libraryItemsCount: number;
  items: CleanupCandidateItem[];
}

export interface PreparedCleanupEntry {
  requestedTitle: string;
  title: string;
  year?: string;
  mediaType: string;
  seasons: string[];
  sizeGb: number;
  ageDays: number | null;
  inLibrary: boolean;
  watchState: WatchState;
  watched: boolean | null;
  totalEpisodes: number | null;
  playedEpisodes: number | null;
  inProgressEpisodes: number | null;
  unplayedEpisodes: number | null;
  watchedPercent: number | null;
  lastPlayedAt?: string;
  daysSinceLastPlayed: number | null;
  lastWatchedEpisode?: string;
  recordCount: number;
  historyIds: number[];
  warnings: string[];
}

export interface PreparedCleanupPlan {
  watchStatusSource: "jellyfin" | "moviepilot";
  watchStatusUser?: string;
  transferTruncated: boolean;
  inactiveDays: number;
  protectRecentDays: number;
  matchedCount: number;
  totalRecords: number;
  totalSizeGb: number;
  entries: PreparedCleanupEntry[];
  unmatchedTitles: string[];
  ambiguousTitles: Array<{ requestedTitle: string; candidates: string[] }>;
  recommendedBatches: Array<{
    batchIndex: number;
    label: string;
    count: number;
    historyIds: number[];
  }>;
}

interface LibraryEntry {
  title: string;
  originalTitle?: string;
  year?: string;
  mediaType: string;
  played: boolean;
  totalEpisodes: number | null;
  playedEpisodes: number | null;
  inProgressEpisodes: number | null;
  unplayedCount: number | null;
  playedPercentage: number | null;
  lastPlayedAt?: string;
  lastWatchedEpisode?: string;
}

const MAX_TRANSFER_PAGES = 50;
const TRANSFER_PAGE_SIZE = 100;
const MAX_BROWSE_PAGES_PER_LIBRARY = 20;
const BROWSE_PAGE_SIZE = 100;
const GIB = 1024 ** 3;
const DEFAULT_INACTIVE_DAYS = 90;
const MAX_BATCH_IDS = 200;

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

function normalizeTitleKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s:：·\-—_,.，。!?！？()（）[\]【】'"]+/gu, "");
}

function parseDateMs(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const isoLike = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const ms = Date.parse(isoLike);
  return Number.isFinite(ms) ? ms : null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function classifyWatchState(
  item: Pick<
    CleanupCandidateItem,
    | "inLibrary"
    | "watched"
    | "playedEpisodes"
    | "inProgressEpisodes"
    | "watchedPercent"
    | "lastPlayedAt"
    | "daysSinceLastPlayed"
    | "ageDays"
  >,
  inactiveDays = DEFAULT_INACTIVE_DAYS,
): WatchState {
  if (!item.inLibrary || item.watched === null) return "unknown";
  if (item.watched === true) return "completed";

  const hasWatchActivity =
    (item.playedEpisodes ?? 0) > 0 ||
    (item.inProgressEpisodes ?? 0) > 0 ||
    (item.watchedPercent ?? 0) > 0 ||
    Boolean(item.lastPlayedAt);

  if (!hasWatchActivity) return "never_watched";

  if (item.daysSinceLastPlayed !== null) {
    return item.daysSinceLastPlayed >= inactiveDays
      ? "abandoned"
      : "in_progress";
  }
  if (item.ageDays !== null && item.ageDays >= inactiveDays) {
    return "abandoned";
  }
  return "in_progress";
}

export function summarizeWatchStates(
  items: readonly CleanupCandidateItem[],
  inactiveDays = DEFAULT_INACTIVE_DAYS,
  inLibraryOnly = true,
): Record<WatchState | "stale", number> {
  const summary: Record<WatchState | "stale", number> = {
    completed: 0,
    abandoned: 0,
    in_progress: 0,
    never_watched: 0,
    unknown: 0,
    stale: 0,
  };
  for (const item of items) {
    if (inLibraryOnly && !item.inLibrary) continue;
    const state = classifyWatchState(item, inactiveDays);
    summary[state] += 1;
    if (
      state === "completed" ||
      state === "abandoned" ||
      (state === "never_watched" &&
        item.ageDays !== null &&
        item.ageDays >= inactiveDays)
    ) {
      summary.stale += 1;
    }
  }
  return summary;
}

async function fetchAllLibraryItems(
  client: MpClient,
  jellyfin?: JellyfinClient,
): Promise<{
  server: string | null;
  watchStatusSource: "jellyfin" | "moviepilot";
  watchStatusUser?: string;
  items: LibraryEntry[];
}> {
  if (jellyfin) {
    const res = await jellyfin.listLibraryWatchStatus();
    return {
      server: "Jellyfin",
      watchStatusSource: "jellyfin",
      watchStatusUser: res.user.name,
      items: res.items,
    };
  }

  const clientsRaw = await client.listMediaServerClients().catch(() => null);
  const server =
    asArray(unwrapData(clientsRaw))
      .map((c) => pickStr(c, "name"))
      .find((v): v is string => Boolean(v)) ?? null;
  if (!server) {
    return {
      server: null,
      watchStatusSource: "moviepilot",
      items: [],
    };
  }

  const libsRaw = await client
    .listMediaServerLibraries(server)
    .catch(() => null);
  const libs = asArray(unwrapData(libsRaw));
  const entries: LibraryEntry[] = [];

  for (const lib of libs) {
    const libId = pickStr(lib, "id");
    if (!libId) continue;
    let startIndex = 0;
    for (let page = 0; page < MAX_BROWSE_PAGES_PER_LIBRARY; page += 1) {
      const browseRaw = await client
        .browseMediaServerLibrary({
          server,
          libraryId: libId,
          startIndex,
          limit: BROWSE_PAGE_SIZE,
        })
        .catch(() => null);
      const data = asRecord(unwrapData(browseRaw));
      const batch = asArray(data.items);
      if (batch.length === 0) break;

      for (const item of batch) {
        const title = pickStr(item, "title");
        if (!title) continue;
        const originalTitle = pickStr(item, "original_title");
        const year = pickStr(item, "year");
        const rawType =
          pickStr(item, "media_type") ??
          (pickStr(item, "item_type")?.toLowerCase() === "series"
            ? "电视剧"
            : "电影");
        const played = item.played === true;
        entries.push({
          title,
          ...(originalTitle ? { originalTitle } : {}),
          ...(year ? { year } : {}),
          mediaType: normalizeMediaType(rawType),
          played,
          totalEpisodes: null,
          playedEpisodes: null,
          inProgressEpisodes: null,
          unplayedCount: pickNum(item, "unplayed_count") ?? null,
          playedPercentage: pickNum(item, "played_percentage") ?? null,
        });
      }

      startIndex += batch.length;
      if (data.has_more !== true) break;
    }
  }

  return { server, watchStatusSource: "moviepilot", items: entries };
}

async function fetchAllSuccessfulTransfers(client: MpClient): Promise<{
  records: Record<string, unknown>[];
  total: number;
  truncated: boolean;
}> {
  const firstRaw = await client.listTransferHistory({
    page: 1,
    count: TRANSFER_PAGE_SIZE,
    status: true,
  });
  const firstData = asRecord(unwrapData(firstRaw));
  const firstList = asArray(firstData.list);
  const total = pickNum(firstData, "total") ?? firstList.length;
  const totalPages = Math.max(1, Math.ceil(total / TRANSFER_PAGE_SIZE));
  const pagesToFetch = Math.min(totalPages, MAX_TRANSFER_PAGES);

  const records: Record<string, unknown>[] = [...firstList];
  const batchSize = 3;
  for (let start = 2; start <= pagesToFetch; start += batchSize) {
    const pageNums: number[] = [];
    for (let p = start; p < start + batchSize && p <= pagesToFetch; p += 1) {
      pageNums.push(p);
    }
    const pages = await Promise.all(
      pageNums.map((p) =>
        client
          .listTransferHistory({
            page: p,
            count: TRANSFER_PAGE_SIZE,
            status: true,
          })
          .then((raw) => asArray(asRecord(unwrapData(raw)).list)),
      ),
    );
    for (const list of pages) {
      records.push(...list);
    }
  }

  return {
    records,
    total,
    truncated: totalPages > MAX_TRANSFER_PAGES,
  };
}

function buildLibraryMatcher(entries: readonly LibraryEntry[]) {
  const byTypeTitleYear = new Map<string, LibraryEntry>();
  const byTypeTitle = new Map<string, LibraryEntry>();
  const byTitleOnly = new Map<string, LibraryEntry>();

  for (const entry of entries) {
    const names = [entry.title];
    if (entry.originalTitle) names.push(entry.originalTitle);
    for (const name of names) {
      const norm = normalizeTitleKey(name);
      if (!norm) continue;
      if (entry.year) {
        const k1 = `${entry.mediaType}|${norm}|${entry.year}`;
        if (!byTypeTitleYear.has(k1)) byTypeTitleYear.set(k1, entry);
      }
      const k2 = `${entry.mediaType}|${norm}`;
      if (!byTypeTitle.has(k2)) byTypeTitle.set(k2, entry);
      if (!byTitleOnly.has(norm)) byTitleOnly.set(norm, entry);
    }
  }

  return (
    mediaType: string,
    title: string,
    year?: string,
  ): LibraryEntry | null => {
    const norm = normalizeTitleKey(title);
    if (!norm) return null;
    if (year) {
      const exact = byTypeTitleYear.get(`${mediaType}|${norm}|${year}`);
      if (exact) return exact;
    }
    return (
      byTypeTitle.get(`${mediaType}|${norm}`) ?? byTitleOnly.get(norm) ?? null
    );
  };
}

export async function buildCleanupCandidatesSnapshot(
  client: MpClient,
  nowMs = Date.now(),
  jellyfin?: JellyfinClient,
): Promise<CleanupCandidatesSnapshot> {
  const [libResult, transferResult] = await Promise.all([
    fetchAllLibraryItems(client, jellyfin),
    fetchAllSuccessfulTransfers(client),
  ]);
  const matchLibrary = buildLibraryMatcher(libResult.items);

  interface GroupAcc {
    title: string;
    year?: string;
    mediaType: string;
    mediaSource?: string;
    mediaId?: string;
    recordCount: number;
    historyIds: Set<number>;
    seasons: Set<string>;
    seenFiles: Map<string, number>;
    firstMs: number | null;
    firstRaw?: string;
    lastMs: number | null;
    lastRaw?: string;
    modes: Set<string>;
    hasDownloadHash: boolean;
  }

  const groups = new Map<string, GroupAcc>();

  for (const rec of transferResult.records) {
    const title = pickStr(rec, "title");
    if (!title) continue;
    const rawType = pickStr(rec, "type") ?? "电影";
    const mediaType = normalizeMediaType(rawType);
    const year = pickStr(rec, "year");
    const mediaSource = pickStr(rec, "media_source");
    const mediaId = pickStr(rec, "media_id");
    const groupKey =
      mediaSource && mediaId
        ? `${mediaType}|${mediaSource}:${mediaId}`
        : `${mediaType}|${normalizeTitleKey(title)}|${year ?? ""}`;

    let acc = groups.get(groupKey);
    if (!acc) {
      acc = {
        title,
        ...(year ? { year } : {}),
        mediaType,
        ...(mediaSource ? { mediaSource } : {}),
        ...(mediaId ? { mediaId } : {}),
        recordCount: 0,
        historyIds: new Set<number>(),
        seasons: new Set<string>(),
        seenFiles: new Map<string, number>(),
        firstMs: null,
        lastMs: null,
        modes: new Set<string>(),
        hasDownloadHash: false,
      };
      groups.set(groupKey, acc);
    }

    acc.recordCount += 1;
    const recId = pickNum(rec, "id");
    if (recId !== undefined && Number.isInteger(recId) && recId > 0) {
      acc.historyIds.add(recId);
    }
    const season = pickStr(rec, "seasons");
    if (season) acc.seasons.add(season);
    const mode = pickStr(rec, "mode");
    if (mode) acc.modes.add(mode);
    if (pickStr(rec, "download_hash")) acc.hasDownloadHash = true;

    const srcItem = asRecord(rec.src_fileitem);
    const destItem = asRecord(rec.dest_fileitem);
    const size = pickNum(srcItem, "size") ?? pickNum(destItem, "size") ?? 0;
    const dedupKey =
      pickStr(srcItem, "fileid") ??
      pickStr(srcItem, "path") ??
      pickStr(rec, "src") ??
      pickStr(destItem, "path") ??
      pickStr(rec, "dest") ??
      `rec:${recId ?? acc.recordCount}`;
    const prevSize = acc.seenFiles.get(dedupKey) ?? 0;
    if (size > prevSize || !acc.seenFiles.has(dedupKey)) {
      acc.seenFiles.set(dedupKey, size);
    }

    const dateStr = pickStr(rec, "date");
    const dateMs = parseDateMs(dateStr);
    if (dateMs !== null && dateStr) {
      if (acc.firstMs === null || dateMs < acc.firstMs) {
        acc.firstMs = dateMs;
        acc.firstRaw = dateStr;
      }
      if (acc.lastMs === null || dateMs > acc.lastMs) {
        acc.lastMs = dateMs;
        acc.lastRaw = dateStr;
      }
    }
  }

  const items: CleanupCandidateItem[] = [];
  for (const acc of groups.values()) {
    let sizeBytes = 0;
    for (const s of acc.seenFiles.values()) {
      sizeBytes += s;
    }
    const matched = matchLibrary(acc.mediaType, acc.title, acc.year);
    const ageDays =
      acc.lastMs !== null
        ? Math.max(0, Math.floor((nowMs - acc.lastMs) / 86_400_000))
        : null;
    const lastPlayedMs = parseDateMs(matched?.lastPlayedAt);
    const daysSinceLastPlayed =
      lastPlayedMs !== null
        ? Math.max(0, Math.floor((nowMs - lastPlayedMs) / 86_400_000))
        : null;

    items.push({
      title: acc.title,
      ...(acc.year ? { year: acc.year } : {}),
      mediaType: acc.mediaType,
      ...(acc.mediaSource ? { mediaSource: acc.mediaSource } : {}),
      ...(acc.mediaId ? { mediaId: acc.mediaId } : {}),
      recordCount: acc.recordCount,
      seasons: [...acc.seasons].sort(),
      sizeBytes,
      sizeGb: round2(sizeBytes / GIB),
      ...(acc.firstRaw ? { firstTransferredAt: acc.firstRaw } : {}),
      ...(acc.lastRaw ? { lastTransferredAt: acc.lastRaw } : {}),
      ageDays,
      inLibrary: matched !== null,
      watched: matched ? matched.played : null,
      totalEpisodes: matched ? matched.totalEpisodes : null,
      playedEpisodes: matched ? matched.playedEpisodes : null,
      inProgressEpisodes: matched ? matched.inProgressEpisodes : null,
      unplayedEpisodes: matched ? matched.unplayedCount : null,
      watchedPercent: matched ? matched.playedPercentage : null,
      ...(matched?.lastPlayedAt ? { lastPlayedAt: matched.lastPlayedAt } : {}),
      daysSinceLastPlayed,
      ...(matched?.lastWatchedEpisode
        ? { lastWatchedEpisode: matched.lastWatchedEpisode }
        : {}),
      hasHardlink: acc.modes.has("link"),
      hasDownloadHash: acc.hasDownloadHash,
      transferModes: [...acc.modes].sort(),
      historyIds: [...acc.historyIds].sort((a, b) => a - b),
    });
  }

  return {
    snapshotAt: new Date(nowMs).toISOString(),
    server: libResult.server,
    watchStatusSource: libResult.watchStatusSource,
    ...(libResult.watchStatusUser
      ? { watchStatusUser: libResult.watchStatusUser }
      : {}),
    scannedTransferRecords: transferResult.records.length,
    totalTransferRecords: transferResult.total,
    transferTruncated: transferResult.truncated,
    libraryItemsCount: libResult.items.length,
    items,
  };
}

export function filterCleanupCandidates(
  snapshot: CleanupCandidatesSnapshot,
  query: CleanupCandidatesQuery,
): CleanupCandidateView[] {
  const wantedType =
    query.mediaType === "movie"
      ? "电影"
      : query.mediaType === "tv"
        ? "电视剧"
        : null;
  const inLibraryOnly = query.inLibraryOnly !== false;
  const minSizeGb = query.minSizeGb ?? 0;
  const minAgeDays = query.minAgeDays ?? 0;
  const watched = query.watched ?? "all";
  const watchStateFilter = query.watchState ?? "all";
  const inactiveDays = Math.max(1, query.inactiveDays ?? DEFAULT_INACTIVE_DAYS);
  const sortBy = query.sortBy ?? "size";
  const limit = Math.max(1, Math.min(50, query.limit ?? 15));

  const enriched: CleanupCandidateView[] = [];
  for (const item of snapshot.items) {
    if (inLibraryOnly && !item.inLibrary) continue;
    if (wantedType && item.mediaType !== wantedType) continue;
    if (item.sizeGb < minSizeGb) continue;
    if (
      minAgeDays > 0 &&
      (item.ageDays === null || item.ageDays < minAgeDays)
    ) {
      continue;
    }
    if (watched === "played" && item.watched !== true) continue;
    if (watched === "unplayed" && item.watched !== false) continue;

    const watchState = classifyWatchState(item, inactiveDays);
    if (watchStateFilter === "stale") {
      const isStale =
        watchState === "completed" ||
        watchState === "abandoned" ||
        (watchState === "never_watched" &&
          item.ageDays !== null &&
          item.ageDays >= inactiveDays);
      if (!isStale) continue;
    } else if (watchStateFilter !== "all" && watchState !== watchStateFilter) {
      continue;
    }

    const viewBase: CleanupCandidateView = {
      title: item.title,
      ...(item.year ? { year: item.year } : {}),
      mediaType: item.mediaType,
      ...(item.mediaSource ? { mediaSource: item.mediaSource } : {}),
      ...(item.mediaId ? { mediaId: item.mediaId } : {}),
      recordCount: item.recordCount,
      seasons: item.seasons,
      sizeBytes: item.sizeBytes,
      sizeGb: item.sizeGb,
      ...(item.firstTransferredAt
        ? { firstTransferredAt: item.firstTransferredAt }
        : {}),
      ...(item.lastTransferredAt
        ? { lastTransferredAt: item.lastTransferredAt }
        : {}),
      ageDays: item.ageDays,
      inLibrary: item.inLibrary,
      watchState,
      watched: item.watched,
      totalEpisodes: item.totalEpisodes,
      playedEpisodes: item.playedEpisodes,
      inProgressEpisodes: item.inProgressEpisodes,
      unplayedEpisodes: item.unplayedEpisodes,
      watchedPercent: item.watchedPercent,
      ...(item.lastPlayedAt ? { lastPlayedAt: item.lastPlayedAt } : {}),
      daysSinceLastPlayed: item.daysSinceLastPlayed,
      ...(item.lastWatchedEpisode
        ? { lastWatchedEpisode: item.lastWatchedEpisode }
        : {}),
      hasHardlink: item.hasHardlink,
      hasDownloadHash: item.hasDownloadHash,
      transferModes: item.transferModes,
    };
    enriched.push(viewBase);
  }

  enriched.sort((a, b) => {
    if (sortBy === "inactive") {
      const aInactive = a.daysSinceLastPlayed ?? a.ageDays ?? -1;
      const bInactive = b.daysSinceLastPlayed ?? b.ageDays ?? -1;
      const diff = bInactive - aInactive;
      if (diff !== 0) return diff;
      return b.sizeBytes - a.sizeBytes;
    }
    if (sortBy === "age") {
      const ageDiff = (b.ageDays ?? -1) - (a.ageDays ?? -1);
      if (ageDiff !== 0) return ageDiff;
      return b.sizeBytes - a.sizeBytes;
    }
    const sizeDiff = b.sizeBytes - a.sizeBytes;
    if (sizeDiff !== 0) return sizeDiff;
    return (b.ageDays ?? -1) - (a.ageDays ?? -1);
  });

  return enriched.slice(0, limit);
}

export function prepareCleanupPlan(
  snapshot: CleanupCandidatesSnapshot,
  titles: readonly string[],
  options?: { inactiveDays?: number; protectRecentDays?: number },
): PreparedCleanupPlan {
  const inactiveDays = Math.max(
    1,
    options?.inactiveDays ?? DEFAULT_INACTIVE_DAYS,
  );
  const protectRecentDays = Math.max(0, options?.protectRecentDays ?? 30);

  const entries: PreparedCleanupEntry[] = [];
  const unmatchedTitles: string[] = [];
  const ambiguousTitles: Array<{
    requestedTitle: string;
    candidates: string[];
  }> = [];
  const seenKeys = new Set<string>();

  for (const rawTitle of titles) {
    const requestedTitle = rawTitle.trim();
    const norm = normalizeTitleKey(requestedTitle);
    if (!norm) continue;

    // 1. Exact normalized title match (prefer in-library items if duplicates exist)
    let matches = snapshot.items.filter(
      (item) => normalizeTitleKey(item.title) === norm,
    );
    if (matches.length === 0) {
      // 2. Substring match fallback
      matches = snapshot.items.filter((item) =>
        normalizeTitleKey(item.title).includes(norm),
      );
    }
    if (matches.length > 1) {
      const inLibMatches = matches.filter((m) => m.inLibrary);
      if (inLibMatches.length === 1) {
        matches = inLibMatches;
      }
    }

    if (matches.length === 0) {
      unmatchedTitles.push(requestedTitle);
      continue;
    }
    if (matches.length > 1) {
      ambiguousTitles.push({
        requestedTitle,
        candidates: matches.map((m) =>
          m.year ? `${m.title} (${m.year})` : m.title,
        ),
      });
      continue;
    }

    const item = matches[0]!;
    const dedupKey = `${item.mediaType}|${normalizeTitleKey(item.title)}|${item.year ?? ""}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const watchState = classifyWatchState(item, inactiveDays);
    const warnings: string[] = [];
    if (
      protectRecentDays > 0 &&
      item.watched !== true &&
      item.daysSinceLastPlayed !== null &&
      item.daysSinceLastPlayed < protectRecentDays
    ) {
      warnings.push(
        `最近 ${item.daysSinceLastPlayed} 天内观看过（${item.lastWatchedEpisode ?? "有播放进度"}），请再次确认不要误删在追内容`,
      );
    } else if (watchState === "in_progress") {
      warnings.push("该作品当前处于近期追剧状态，请确认后再删除");
    }
    if (snapshot.transferTruncated) {
      warnings.push(
        "整理历史总数超过扫描上限，建议删除前用 mp_list_transfer_history 抽核记录数",
      );
    }

    entries.push({
      requestedTitle,
      title: item.title,
      ...(item.year ? { year: item.year } : {}),
      mediaType: item.mediaType,
      seasons: item.seasons,
      sizeGb: item.sizeGb,
      ageDays: item.ageDays,
      inLibrary: item.inLibrary,
      watchState,
      watched: item.watched,
      totalEpisodes: item.totalEpisodes,
      playedEpisodes: item.playedEpisodes,
      inProgressEpisodes: item.inProgressEpisodes,
      unplayedEpisodes: item.unplayedEpisodes,
      watchedPercent: item.watchedPercent,
      ...(item.lastPlayedAt ? { lastPlayedAt: item.lastPlayedAt } : {}),
      daysSinceLastPlayed: item.daysSinceLastPlayed,
      ...(item.lastWatchedEpisode
        ? { lastWatchedEpisode: item.lastWatchedEpisode }
        : {}),
      recordCount: item.historyIds.length,
      historyIds: item.historyIds,
      warnings,
    });
  }

  const totalRecords = entries.reduce((sum, e) => sum + e.historyIds.length, 0);
  const totalSizeGb = round2(entries.reduce((sum, e) => sum + e.sizeGb, 0));

  // Pack matched shows into <=200-ID batches ready for mp_batch_delete_transfer_history
  const recommendedBatches: PreparedCleanupPlan["recommendedBatches"] = [];
  let currentIds: number[] = [];
  let currentTitles: string[] = [];

  const flushBatch = () => {
    if (currentIds.length === 0) return;
    recommendedBatches.push({
      batchIndex: recommendedBatches.length + 1,
      label: currentTitles.join("、").slice(0, 110),
      count: currentIds.length,
      historyIds: currentIds,
    });
    currentIds = [];
    currentTitles = [];
  };

  for (const entry of entries) {
    if (entry.historyIds.length === 0) continue;
    if (entry.historyIds.length > MAX_BATCH_IDS) {
      flushBatch();
      for (let i = 0; i < entry.historyIds.length; i += MAX_BATCH_IDS) {
        const chunk = entry.historyIds.slice(i, i + MAX_BATCH_IDS);
        recommendedBatches.push({
          batchIndex: recommendedBatches.length + 1,
          label:
            `${entry.title} (第 ${Math.floor(i / MAX_BATCH_IDS) + 1} 批)`.slice(
              0,
              110,
            ),
          count: chunk.length,
          historyIds: chunk,
        });
      }
      continue;
    }
    if (currentIds.length + entry.historyIds.length > MAX_BATCH_IDS) {
      flushBatch();
    }
    currentIds.push(...entry.historyIds);
    currentTitles.push(entry.title);
  }
  flushBatch();

  return {
    watchStatusSource: snapshot.watchStatusSource,
    ...(snapshot.watchStatusUser
      ? { watchStatusUser: snapshot.watchStatusUser }
      : {}),
    transferTruncated: snapshot.transferTruncated,
    inactiveDays,
    protectRecentDays,
    matchedCount: entries.length,
    totalRecords,
    totalSizeGb,
    entries,
    unmatchedTitles,
    ambiguousTitles,
    recommendedBatches,
  };
}

export class CleanupCandidateCache {
  private cached: {
    snapshot: CleanupCandidatesSnapshot;
    expiresAt: number;
  } | null = null;
  private readonly ttlMs: number;

  constructor(ttlMs = 180_000) {
    this.ttlMs = ttlMs;
  }

  async getSnapshot(
    client: MpClient,
    refresh = false,
    jellyfin?: JellyfinClient,
  ): Promise<{ snapshot: CleanupCandidatesSnapshot; fromCache: boolean }> {
    const now = Date.now();
    if (!refresh && this.cached && this.cached.expiresAt > now) {
      return { snapshot: this.cached.snapshot, fromCache: true };
    }
    const snapshot = await buildCleanupCandidatesSnapshot(
      client,
      now,
      jellyfin,
    );
    this.cached = { snapshot, expiresAt: now + this.ttlMs };
    return { snapshot, fromCache: false };
  }

  invalidate(): void {
    this.cached = null;
  }
}
