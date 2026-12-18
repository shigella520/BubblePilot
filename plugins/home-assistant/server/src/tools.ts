import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "./config.js";
import { ToolError, toolErrors } from "./errors.js";
import type {
  HaHistoryPoint,
  HaReadOnlyClient,
  HaRegistrySnapshot,
  HaState,
  HaStatisticBucket,
  StatisticPeriod,
} from "./ha-client.js";
import {
  entityDomain,
  isValidEntityId,
  normalizeEntityId,
  sanitizeAttributes,
  type PrivacyPolicy,
} from "./privacy.js";

/** Structured operational log. Never receives tokens, raw payloads, or private values. */
export type Logger = (
  event: Record<string, string | number | boolean | null>,
) => void;

export const jsonLogger: Logger = (event) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), ...event }));

export interface ToolDeps {
  client: HaReadOnlyClient;
  policy: PrivacyPolicy;
  config: Pick<
    Config,
    "HA_TIMEZONE" | "HA_HISTORY_MAX_DAYS" | "HA_HISTORY_MAX_POINTS_PER_ENTITY"
  >;
  log: Logger;
  now?: () => Date;
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const separatorPattern = /[\s.。,，、/\\|·:：;；—–_-]+/u;

const guidance: Record<string, string> = {
  upstream_unavailable:
    "Home Assistant is temporarily unreachable. Explain this to the user without guessing device states.",
  upstream_timeout:
    "Home Assistant query timed out. Narrow the time range or entity list before retrying.",
  upstream_auth_failed:
    "Home Assistant access token was rejected. Tell the user the administrator needs to check the Home Assistant token.",
  invalid_time_range:
    "Provide valid ISO-8601 timestamps with start_time earlier than end_time, within the configured maximum range.",
  entity_not_allowed:
    "One or more requested entities are restricted by the read-only group-chat privacy policy.",
  entity_not_found:
    "Use ha_search_entities or ha_list_areas first to find exact entity IDs.",
  too_many_entities: "Reduce the number of entity IDs in a single query.",
  statistics_unavailable:
    "Long-term statistics are unavailable for the requested entities or period. Try ha_get_history for recent state changes.",
};

function reply(data: Record<string, unknown>, isError = false) {
  return {
    isError,
    structuredContent: data,
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function failure(error: unknown) {
  const status =
    error instanceof ToolError && toolErrors.has(error.message)
      ? error.message
      : "upstream_unavailable";
  return reply(
    {
      status,
      ...(guidance[status] ? { guidance: guidance[status] } : {}),
    },
    true,
  );
}

function friendlyNameOf(state: HaState): string {
  const raw = state.attributes?.friendly_name;
  return typeof raw === "string" && raw.trim() ? raw.trim() : state.entity_id;
}

function stringAttr(state: HaState, key: string): string | null {
  const value = state.attributes?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function tokenize(query: string): string[] {
  return [
    ...new Set(
      query.toLowerCase().trim().split(separatorPattern).filter(Boolean),
    ),
  ].slice(0, 12);
}

export function formatTimestamp(
  value: string | number,
  timeZone: string,
): string {
  const date =
    typeof value === "number"
      ? new Date(value < 1e12 ? value * 1000 : value)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

function roundNumber(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function parseTimeRange(input: {
  startTime?: string | undefined;
  endTime?: string | undefined;
  defaultDurationMs: number;
  maxDurationMs: number;
  now: Date;
}): { startIso: string; endIso: string } {
  const end = input.endTime ? new Date(input.endTime) : input.now;
  if (Number.isNaN(end.getTime())) throw new ToolError("invalid_time_range");
  const start = input.startTime
    ? new Date(input.startTime)
    : new Date(end.getTime() - input.defaultDurationMs);
  if (Number.isNaN(start.getTime())) throw new ToolError("invalid_time_range");
  const span = end.getTime() - start.getTime();
  if (span <= 0 || span > input.maxDurationMs)
    throw new ToolError("invalid_time_range");
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

function isEntityAllowedWithRegistry(
  policy: PrivacyPolicy,
  entityId: string,
  registry: HaRegistrySnapshot,
  friendlyName?: string | null,
): boolean {
  const normalized = normalizeEntityId(entityId);
  if (!policy.isAllowed(normalized, friendlyName)) return false;
  const meta = registry.entities.get(normalized);
  if (meta?.name && !policy.isAllowed(normalized, meta.name)) return false;
  if (meta?.deviceName && !policy.isAllowed(normalized, meta.deviceName))
    return false;
  return true;
}

function scoreEntity(
  words: readonly string[],
  fields: {
    entityId: string;
    name: string;
    area: string;
    device: string;
    domain: string;
  },
): number {
  if (words.length === 0) return 1;
  const id = fields.entityId.toLowerCase();
  const name = fields.name.toLowerCase();
  const area = fields.area.toLowerCase();
  const device = fields.device.toLowerCase();
  const domain = fields.domain.toLowerCase();
  const combined = `${id} ${name} ${area} ${device} ${domain}`;
  let matched = 0;
  let score = 0;
  for (const w of words) {
    if (!combined.includes(w)) continue;
    matched++;
    if (name === w || id === w) score += 24;
    else if (name.includes(w)) score += 12;
    if (area && area === w) score += 10;
    else if (area && area.includes(w)) score += 6;
    if (device && device.includes(w)) score += 6;
    if (id.includes(w)) score += 5;
    if (domain === w) score += 4;
  }
  return matched === 0 ? 0 : score + matched * 4;
}

export function compressHistorySeries(
  points: readonly HaHistoryPoint[],
  maxPoints: number,
  timeZone: string,
) {
  const deduped: HaHistoryPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    const prev = deduped[deduped.length - 1];
    if (!prev || prev.state !== point.state || i === points.length - 1) {
      deduped.push(point);
    }
  }
  const numericValues: number[] = [];
  for (const p of points) {
    const num = Number(p.state);
    if (p.state.trim() !== "" && Number.isFinite(num)) numericValues.push(num);
  }
  const numericSummary =
    numericValues.length > 0
      ? {
          min: roundNumber(Math.min(...numericValues)),
          max: roundNumber(Math.max(...numericValues)),
          avg: roundNumber(
            numericValues.reduce((acc, cur) => acc + cur, 0) /
              numericValues.length,
          ),
        }
      : null;

  let sampled = deduped;
  let downsampled = false;
  if (deduped.length > maxPoints) {
    downsampled = true;
    sampled = [];
    const step = (deduped.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
      sampled.push(deduped[Math.round(i * step)]!);
    }
  }

  return {
    rawPointCount: points.length,
    changeCount: deduped.length,
    downsampled,
    firstState: deduped[0]?.state ?? null,
    lastState: deduped[deduped.length - 1]?.state ?? null,
    ...(numericSummary ? { numericSummary } : {}),
    points: sampled.map((p) => ({
      time: formatTimestamp(p.last_changed, timeZone),
      state: p.state,
    })),
  };
}

function summarizeStatistics(
  buckets: readonly HaStatisticBucket[],
  timeZone: string,
) {
  const maxBuckets = 120;
  let trimmed = buckets;
  let truncated = false;
  if (buckets.length > maxBuckets) {
    truncated = true;
    trimmed = buckets.slice(-maxBuckets);
  }
  const mins = buckets
    .map((b) => b.min)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const maxs = buckets
    .map((b) => b.max)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const means = buckets
    .map((b) => b.mean)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const changes = buckets
    .map((b) => b.change)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

  return {
    bucketCount: buckets.length,
    truncated,
    ...(mins.length > 0 ? { min: roundNumber(Math.min(...mins)) } : {}),
    ...(maxs.length > 0 ? { max: roundNumber(Math.max(...maxs)) } : {}),
    ...(means.length > 0
      ? {
          avg: roundNumber(
            means.reduce((acc, cur) => acc + cur, 0) / means.length,
          ),
        }
      : {}),
    ...(changes.length > 0
      ? {
          totalChange: roundNumber(changes.reduce((acc, cur) => acc + cur, 0)),
        }
      : {}),
    buckets: trimmed.map((b) => ({
      start: formatTimestamp(b.start, timeZone),
      ...(typeof b.mean === "number" ? { mean: roundNumber(b.mean) } : {}),
      ...(typeof b.min === "number" ? { min: roundNumber(b.min) } : {}),
      ...(typeof b.max === "number" ? { max: roundNumber(b.max) } : {}),
      ...(typeof b.sum === "number" ? { sum: roundNumber(b.sum) } : {}),
      ...(typeof b.state === "number" ? { state: roundNumber(b.state) } : {}),
      ...(typeof b.change === "number"
        ? { change: roundNumber(b.change) }
        : {}),
    })),
  };
}

export function registerTools(server: McpServer, deps: ToolDeps) {
  const nowFn = deps.now ?? (() => new Date());
  const tz = deps.config.HA_TIMEZONE;

  const runTool = async (
    tool: string,
    fn: () => Promise<Record<string, unknown>>,
  ) => {
    const started = Date.now();
    let outcome = "failed";
    try {
      const data = await fn();
      outcome = "succeeded";
      return reply(data, false);
    } catch (error) {
      if (error instanceof ToolError && toolErrors.has(error.message))
        outcome = error.message;
      return failure(error);
    } finally {
      deps.log({
        event: "tool_call",
        tool,
        outcome,
        durationMs: Date.now() - started,
      });
    }
  };

  server.registerTool(
    "ha_list_areas",
    {
      description:
        "List Home Assistant rooms/areas and counts of visible read-only entities per area. Use this first when the user asks about a room or overview of home devices.",
      inputSchema: {},
      annotations: readOnlyAnnotations,
      _meta: { "bubblepilot/risk": "read" },
    },
    async (_args, extra) =>
      runTool("ha_list_areas", async () => {
        const [states, registry] = await Promise.all([
          deps.client.getStates(extra.signal),
          deps.client.getRegistry(extra.signal),
        ]);
        const areaStats = new Map<
          string,
          { areaId: string; name: string; count: number; domains: Set<string> }
        >();
        for (const area of registry.areas.values()) {
          areaStats.set(area.areaId, {
            areaId: area.areaId,
            name: area.name,
            count: 0,
            domains: new Set(),
          });
        }
        let visibleCount = 0;
        let unassignedCount = 0;
        const domainTotals = new Map<string, number>();

        for (const state of states) {
          const name = friendlyNameOf(state);
          if (
            !isEntityAllowedWithRegistry(
              deps.policy,
              state.entity_id,
              registry,
              name,
            )
          )
            continue;
          visibleCount++;
          const domain = entityDomain(state.entity_id);
          domainTotals.set(domain, (domainTotals.get(domain) ?? 0) + 1);
          const meta = registry.entities.get(
            normalizeEntityId(state.entity_id),
          );
          if (meta?.areaId && areaStats.has(meta.areaId)) {
            const entry = areaStats.get(meta.areaId)!;
            entry.count++;
            entry.domains.add(domain);
          } else {
            unassignedCount++;
          }
        }

        return {
          status: "ok",
          timeZone: tz,
          registryAvailable: registry.registryAvailable,
          totalVisibleEntities: visibleCount,
          unassignedEntityCount: unassignedCount,
          areas: [...areaStats.values()]
            .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
            .map((a) => ({
              areaId: a.areaId,
              name: a.name,
              entityCount: a.count,
              domains: [...a.domains].sort(),
            })),
          domainCounts: Object.fromEntries(
            [...domainTotals.entries()].sort((a, b) => b[1] - a[1]),
          ),
        };
      }),
  );

  server.registerTool(
    "ha_search_entities",
    {
      description:
        "Search visible read-only Home Assistant entities by keyword, area name, or domain (e.g. sensor, climate, light, switch, fan). Returns concise summaries including current state and exact entity_id.",
      inputSchema: {
        query: z
          .string()
          .trim()
          .max(120)
          .optional()
          .describe(
            "Keywords matching entity name, area, device, or entity_id.",
          ),
        area: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe("Optional room/area name or area_id filter."),
        domain: z
          .string()
          .trim()
          .max(40)
          .optional()
          .describe(
            "Optional Home Assistant domain filter, e.g. sensor, climate, light.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe("Maximum results to return (1-30, default 15)."),
      },
      annotations: readOnlyAnnotations,
      _meta: { "bubblepilot/risk": "read" },
    },
    async (args, extra) =>
      runTool("ha_search_entities", async () => {
        const [states, registry] = await Promise.all([
          deps.client.getStates(extra.signal),
          deps.client.getRegistry(extra.signal),
        ]);
        const words = tokenize(args.query ?? "");
        const areaFilter = args.area?.trim().toLowerCase() ?? "";
        const domainFilter = args.domain?.trim().toLowerCase() ?? "";
        const limit = args.limit ?? 15;

        const scored: Array<{
          score: number;
          item: Record<string, unknown>;
          entityId: string;
        }> = [];

        for (const state of states) {
          const normalizedId = normalizeEntityId(state.entity_id);
          const friendlyName = friendlyNameOf(state);
          if (
            !isEntityAllowedWithRegistry(
              deps.policy,
              normalizedId,
              registry,
              friendlyName,
            )
          )
            continue;
          const domain = entityDomain(normalizedId);
          if (domainFilter && domain !== domainFilter) continue;
          const meta = registry.entities.get(normalizedId);
          const areaName = meta?.areaName ?? "";
          const areaId = meta?.areaId ?? "";
          if (
            areaFilter &&
            !areaName.toLowerCase().includes(areaFilter) &&
            !areaId.toLowerCase().includes(areaFilter)
          )
            continue;
          const score = scoreEntity(words, {
            entityId: normalizedId,
            name: friendlyName,
            area: areaName,
            device: meta?.deviceName ?? "",
            domain,
          });
          if (score <= 0) continue;

          scored.push({
            score,
            entityId: normalizedId,
            item: {
              entityId: normalizedId,
              name: friendlyName,
              domain,
              area: areaName || null,
              state: state.state,
              unit: stringAttr(state, "unit_of_measurement"),
              deviceClass: stringAttr(state, "device_class"),
              lastChanged: formatTimestamp(state.last_changed, tz),
            },
          });
        }

        scored.sort(
          (a, b) => b.score - a.score || a.entityId.localeCompare(b.entityId),
        );
        return {
          status: "ok",
          timeZone: tz,
          totalMatched: scored.length,
          truncated: scored.length > limit,
          entities: scored.slice(0, limit).map((s) => s.item),
        };
      }),
  );

  server.registerTool(
    "ha_get_states",
    {
      description:
        "Read current states and sanitized attributes for 1 to 20 exact Home Assistant entity IDs.",
      inputSchema: {
        entity_ids: z
          .array(z.string().trim().min(1).max(160))
          .min(1)
          .max(20)
          .describe("Exact entity IDs returned by ha_search_entities."),
      },
      annotations: readOnlyAnnotations,
      _meta: { "bubblepilot/risk": "read" },
    },
    async (args, extra) =>
      runTool("ha_get_states", async () => {
        const registry = await deps.client.getRegistry(extra.signal);
        const uniqueIds = [
          ...new Set(args.entity_ids.map((id) => normalizeEntityId(id))),
        ];
        const results = await Promise.all(
          uniqueIds.map(async (entityId) => {
            if (
              !isValidEntityId(entityId) ||
              !isEntityAllowedWithRegistry(deps.policy, entityId, registry)
            ) {
              return { entityId, status: "denied" };
            }
            const state = await deps.client.getState(entityId, extra.signal);
            if (!state) return { entityId, status: "not_found" };
            const name = friendlyNameOf(state);
            if (
              !isEntityAllowedWithRegistry(
                deps.policy,
                state.entity_id,
                registry,
                name,
              )
            ) {
              return { entityId, status: "denied" };
            }
            const meta = registry.entities.get(entityId);
            return {
              entityId,
              status: "ok",
              name,
              domain: entityDomain(entityId),
              area: meta?.areaName ?? null,
              state: state.state,
              unit: stringAttr(state, "unit_of_measurement"),
              lastChanged: formatTimestamp(state.last_changed, tz),
              lastUpdated: formatTimestamp(state.last_updated, tz),
              attributes: sanitizeAttributes(state.attributes),
            };
          }),
        );
        return {
          status: "ok",
          timeZone: tz,
          entities: results,
        };
      }),
  );

  server.registerTool(
    "ha_get_history",
    {
      description:
        "Read recent state-change history for 1 to 5 Home Assistant entities within a bounded window (default 24 hours, max configured days). Prefer ha_get_statistics for multi-day or monthly trends.",
      inputSchema: {
        entity_ids: z
          .array(z.string().trim().min(1).max(160))
          .min(1)
          .max(5)
          .describe("1 to 5 exact entity IDs."),
        start_time: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe(
            "Optional ISO-8601 start timestamp (e.g. 2026-12-15T00:00:00+08:00).",
          ),
        end_time: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Optional ISO-8601 end timestamp; defaults to now."),
        hours: z
          .number()
          .int()
          .min(1)
          .max(720)
          .optional()
          .describe("Lookback hours when start_time is omitted (default 24)."),
      },
      annotations: readOnlyAnnotations,
      _meta: { "bubblepilot/risk": "read" },
    },
    async (args, extra) =>
      runTool("ha_get_history", async () => {
        const registry = await deps.client.getRegistry(extra.signal);
        const uniqueIds = [
          ...new Set(args.entity_ids.map((id) => normalizeEntityId(id))),
        ];
        const allowedIds: string[] = [];
        const deniedIds: string[] = [];
        for (const id of uniqueIds) {
          if (
            isValidEntityId(id) &&
            isEntityAllowedWithRegistry(deps.policy, id, registry)
          )
            allowedIds.push(id);
          else deniedIds.push(id);
        }
        if (allowedIds.length === 0) throw new ToolError("entity_not_allowed");

        const defaultHours = Math.min(
          args.hours ?? 24,
          deps.config.HA_HISTORY_MAX_DAYS * 24,
        );
        const range = parseTimeRange({
          startTime: args.start_time,
          endTime: args.end_time,
          defaultDurationMs: defaultHours * 3600 * 1000,
          maxDurationMs: deps.config.HA_HISTORY_MAX_DAYS * 86400 * 1000,
          now: nowFn(),
        });

        const history = await deps.client.getHistory(
          {
            entityIds: allowedIds,
            startTime: range.startIso,
            endTime: range.endIso,
          },
          extra.signal,
        );

        return {
          status: "ok",
          timeZone: tz,
          startTime: formatTimestamp(range.startIso, tz),
          endTime: formatTimestamp(range.endIso, tz),
          ...(deniedIds.length > 0 ? { deniedEntities: deniedIds } : {}),
          series: allowedIds.map((entityId) => ({
            entityId,
            ...compressHistorySeries(
              history[entityId] ?? [],
              deps.config.HA_HISTORY_MAX_POINTS_PER_ENTITY,
              tz,
            ),
          })),
        };
      }),
  );

  server.registerTool(
    "ha_get_statistics",
    {
      description:
        "Read Home Assistant long-term aggregated statistics (mean, min, max, sum, change) by 5minute/hour/day/week/month for 1 to 5 numeric sensor entities. Best for energy usage, temperature, and multi-day/monthly trends.",
      inputSchema: {
        entity_ids: z
          .array(z.string().trim().min(1).max(160))
          .min(1)
          .max(5)
          .describe("1 to 5 exact numeric sensor entity IDs."),
        period: z
          .enum(["5minute", "hour", "day", "week", "month"])
          .optional()
          .describe("Aggregation period (default day)."),
        start_time: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Optional ISO-8601 start timestamp."),
        end_time: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Optional ISO-8601 end timestamp; defaults to now."),
        days: z
          .number()
          .int()
          .min(1)
          .max(365)
          .optional()
          .describe("Lookback days when start_time is omitted (default 7)."),
      },
      annotations: readOnlyAnnotations,
      _meta: { "bubblepilot/risk": "read" },
    },
    async (args, extra) =>
      runTool("ha_get_statistics", async () => {
        const registry = await deps.client.getRegistry(extra.signal);
        const uniqueIds = [
          ...new Set(args.entity_ids.map((id) => normalizeEntityId(id))),
        ];
        const allowedIds: string[] = [];
        const deniedIds: string[] = [];
        for (const id of uniqueIds) {
          if (
            isValidEntityId(id) &&
            isEntityAllowedWithRegistry(deps.policy, id, registry)
          )
            allowedIds.push(id);
          else deniedIds.push(id);
        }
        if (allowedIds.length === 0) throw new ToolError("entity_not_allowed");

        const period: StatisticPeriod = args.period ?? "day";
        const range = parseTimeRange({
          startTime: args.start_time,
          endTime: args.end_time,
          defaultDurationMs: (args.days ?? 7) * 86400 * 1000,
          maxDurationMs: 366 * 86400 * 1000,
          now: nowFn(),
        });

        const stats = await deps.client.getStatistics(
          {
            statisticIds: allowedIds,
            startTime: range.startIso,
            endTime: range.endIso,
            period,
          },
          extra.signal,
        );

        return {
          status: "ok",
          timeZone: tz,
          period,
          startTime: formatTimestamp(range.startIso, tz),
          endTime: formatTimestamp(range.endIso, tz),
          ...(deniedIds.length > 0 ? { deniedEntities: deniedIds } : {}),
          series: allowedIds.map((entityId) => ({
            entityId,
            ...summarizeStatistics(stats[entityId] ?? [], tz),
          })),
        };
      }),
  );
}
