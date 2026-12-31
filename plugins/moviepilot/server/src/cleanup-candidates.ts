import type { JellyfinClient } from "./jellyfin-client.js";
import { normalizeMediaType, type MpClient } from "./mp-client.js";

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
  unplayedEpisodes: number | null;
  watchedPercent: number | null;
  hasHardlink: boolean;
  hasDownloadHash: boolean;
  transferModes: string[];
}

export interface CleanupCandidatesQuery {
  mediaType?: "all" | "movie" | "tv";
  watched?: "all" | "played" | "unplayed";
  minSizeGb?: number;
  minAgeDays?: number;
  inLibraryOnly?: boolean;
  sortBy?: "size" | "age";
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

interface LibraryEntry {
  title: string;
  originalTitle?: string;
  year?: string;
  mediaType: string;
  played: boolean;
  unplayedCount: number | null;
  playedPercentage: number | null;
}

const MAX_TRANSFER_PAGES = 50;
const TRANSFER_PAGE_SIZE = 100;
const MAX_BROWSE_PAGES_PER_LIBRARY = 20;
const BROWSE_PAGE_SIZE = 100;
const GIB = 1024 ** 3;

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

function parseMpDateMs(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // MoviePilot returns local timestamps like "2026-12-18 17:17:24" or ISO strings.
  const isoLike = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const ms = Date.parse(isoLike);
  return Number.isFinite(ms) ? ms : null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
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
        entries.push({
          title,
          ...(originalTitle ? { originalTitle } : {}),
          ...(year ? { year } : {}),
          mediaType: normalizeMediaType(rawType),
          played: item.played === true,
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
      `rec:${pickNum(rec, "id") ?? acc.recordCount}`;
    const prevSize = acc.seenFiles.get(dedupKey) ?? 0;
    if (size > prevSize || !acc.seenFiles.has(dedupKey)) {
      acc.seenFiles.set(dedupKey, size);
    }

    const dateStr = pickStr(rec, "date");
    const dateMs = parseMpDateMs(dateStr);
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
      unplayedEpisodes: matched ? matched.unplayedCount : null,
      watchedPercent: matched ? matched.playedPercentage : null,
      hasHardlink: acc.modes.has("link"),
      hasDownloadHash: acc.hasDownloadHash,
      transferModes: [...acc.modes].sort(),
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
): CleanupCandidateItem[] {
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
  const sortBy = query.sortBy ?? "size";
  const limit = Math.max(1, Math.min(50, query.limit ?? 15));

  const filtered = snapshot.items.filter((item) => {
    if (inLibraryOnly && !item.inLibrary) return false;
    if (wantedType && item.mediaType !== wantedType) return false;
    if (item.sizeGb < minSizeGb) return false;
    if (
      minAgeDays > 0 &&
      (item.ageDays === null || item.ageDays < minAgeDays)
    ) {
      return false;
    }
    if (watched === "played" && item.watched !== true) return false;
    if (watched === "unplayed" && item.watched !== false) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (sortBy === "age") {
      const ageDiff = (b.ageDays ?? -1) - (a.ageDays ?? -1);
      if (ageDiff !== 0) return ageDiff;
      return b.sizeBytes - a.sizeBytes;
    }
    const sizeDiff = b.sizeBytes - a.sizeBytes;
    if (sizeDiff !== 0) return sizeDiff;
    return (b.ageDays ?? -1) - (a.ageDays ?? -1);
  });

  return filtered.slice(0, limit);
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
