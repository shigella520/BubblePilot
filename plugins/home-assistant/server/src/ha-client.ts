import { ToolError } from "./errors.js";

export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

export interface HaHistoryPoint {
  state: string;
  last_changed: string;
  last_updated?: string;
}

export interface HaAreaInfo {
  areaId: string;
  name: string;
}

export interface HaEntityMeta {
  entityId: string;
  areaId: string | null;
  areaName: string | null;
  name: string | null;
  deviceName: string | null;
}

export interface HaRegistrySnapshot {
  registryAvailable: boolean;
  areas: Map<string, HaAreaInfo>;
  entities: Map<string, HaEntityMeta>;
}

export interface HaStatisticBucket {
  start: number;
  end?: number;
  mean?: number | null;
  min?: number | null;
  max?: number | null;
  sum?: number | null;
  state?: number | null;
  change?: number | null;
}

export type StatisticPeriod = "5minute" | "hour" | "day" | "week" | "month";

export interface HaReadOnlyClient {
  getStates(signal: AbortSignal): Promise<HaState[]>;
  getState(entityId: string, signal: AbortSignal): Promise<HaState | null>;
  getHistory(
    input: {
      entityIds: readonly string[];
      startTime: string;
      endTime: string;
    },
    signal: AbortSignal,
  ): Promise<Record<string, HaHistoryPoint[]>>;
  getRegistry(signal: AbortSignal): Promise<HaRegistrySnapshot>;
  getStatistics(
    input: {
      statisticIds: readonly string[];
      startTime: string;
      endTime: string;
      period: StatisticPeriod;
    },
    signal: AbortSignal,
  ): Promise<Record<string, HaStatisticBucket[]>>;
}

export interface WebSocketLike {
  readyState: number;
  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: { data?: unknown }) => void,
  ): void;
  send(data: string): void;
  close(): void;
}

export interface HaClientOptions {
  baseUrl: string;
  accessToken: string;
  timeoutMs: number;
  registryCacheMs: number;
  fetchImpl?: typeof fetch;
  webSocketFactory?: (url: string) => WebSocketLike;
}

function toWebSocketUrl(baseUrl: string): string {
  const url = new URL(baseUrl.replace(/\/+$/u, "") + "/api/websocket");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

interface WsCommand {
  type: string;
  [key: string]: unknown;
}

interface WsResult {
  ok: boolean;
  result?: unknown;
  errorCode?: string;
}

async function runWsCommands(
  wsUrl: string,
  accessToken: string,
  commands: readonly WsCommand[],
  timeoutMs: number,
  signal: AbortSignal,
  webSocketFactory: (url: string) => WebSocketLike,
): Promise<WsResult[]> {
  if (signal.aborted) throw new ToolError("upstream_timeout");
  return new Promise<WsResult[]>((resolve, reject) => {
    let settled = false;
    const results = new Array<WsResult>(commands.length);
    let pendingCount = commands.length;
    const ws = webSocketFactory(wsUrl);

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      try {
        ws.close();
      } catch {
        // Ignore close errors during teardown.
      }
      if (error) reject(error);
      else resolve(results);
    };

    const onAbort = () => finish(new ToolError("upstream_timeout"));
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(
      () => finish(new ToolError("upstream_timeout")),
      timeoutMs,
    );
    timer.unref();

    ws.addEventListener("error", () => {
      finish(new ToolError("upstream_unavailable"));
    });
    ws.addEventListener("close", () => {
      if (!settled) finish(new ToolError("upstream_unavailable"));
    });
    ws.addEventListener("message", (event) => {
      let msg: Record<string, unknown>;
      try {
        const text =
          typeof event.data === "string"
            ? event.data
            : Buffer.isBuffer(event.data)
              ? event.data.toString("utf8")
              : "";
        msg = JSON.parse(text) as Record<string, unknown>;
      } catch {
        finish(new ToolError("upstream_unavailable"));
        return;
      }
      if (msg.type === "auth_required") {
        ws.send(JSON.stringify({ type: "auth", access_token: accessToken }));
        return;
      }
      if (msg.type === "auth_invalid") {
        finish(new ToolError("upstream_auth_failed"));
        return;
      }
      if (msg.type === "auth_ok") {
        if (commands.length === 0) {
          finish();
          return;
        }
        commands.forEach((cmd, index) => {
          ws.send(JSON.stringify({ ...cmd, id: index + 1 }));
        });
        return;
      }
      if (msg.type === "result" && typeof msg.id === "number") {
        const idx = msg.id - 1;
        if (idx >= 0 && idx < commands.length && results[idx] === undefined) {
          const errObj =
            msg.error && typeof msg.error === "object"
              ? (msg.error as { code?: unknown })
              : null;
          results[idx] = {
            ok: msg.success === true,
            result: msg.result,
            ...(typeof errObj?.code === "string"
              ? { errorCode: errObj.code }
              : {}),
          };
          pendingCount--;
          if (pendingCount === 0) finish();
        }
      }
    });
  });
}

function emptyRegistry(): HaRegistrySnapshot {
  return {
    registryAvailable: false,
    areas: new Map(),
    entities: new Map(),
  };
}

/**
 * Strictly read-only Home Assistant client.
 * Only HTTP GET endpoints and read-only WebSocket queries exist here;
 * no service-calling or state-mutation methods are implemented.
 */
export function createHaReadOnlyClient(
  options: HaClientOptions,
): HaReadOnlyClient {
  const base = options.baseUrl.replace(/\/+$/u, "");
  const wsUrl = toWebSocketUrl(base);
  const fetchImpl = options.fetchImpl ?? fetch;
  const wsFactory =
    options.webSocketFactory ??
    ((url: string): WebSocketLike => new WebSocket(url));

  let cachedRegistry: {
    expiresAt: number;
    snapshot: HaRegistrySnapshot;
  } | null = null;

  async function getJson<T>(
    path: string,
    signal: AbortSignal,
    allow404 = false,
  ): Promise<T | null> {
    const combined = AbortSignal.any([
      signal,
      AbortSignal.timeout(options.timeoutMs),
    ]);
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${options.accessToken}`,
          accept: "application/json",
        },
        signal: combined,
        redirect: "manual",
      });
    } catch (error) {
      if (isAbortError(error) || signal.aborted)
        throw new ToolError("upstream_timeout");
      throw new ToolError("upstream_unavailable");
    }
    if (allow404 && response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw new ToolError("upstream_auth_failed");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ToolError("upstream_unavailable");
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new ToolError("upstream_unavailable");
    }
  }

  return {
    async getStates(signal) {
      const states = await getJson<HaState[]>("/api/states", signal);
      return Array.isArray(states) ? states : [];
    },

    async getState(entityId, signal) {
      const state = await getJson<HaState>(
        `/api/states/${encodeURIComponent(entityId)}`,
        signal,
        true,
      );
      return state;
    },

    async getHistory({ entityIds, startTime, endTime }, signal) {
      if (entityIds.length === 0) return {};
      const params = new URLSearchParams({
        filter_entity_id: entityIds.join(","),
        end_time: endTime,
        minimal_response: "1",
        no_attributes: "1",
      });
      const raw = await getJson<unknown[]>(
        `/api/history/period/${encodeURIComponent(startTime)}?${params.toString()}`,
        signal,
      );
      const byEntity: Record<string, HaHistoryPoint[]> = {};
      for (const id of entityIds) byEntity[id] = [];
      if (!Array.isArray(raw)) return byEntity;
      for (const series of raw) {
        if (!Array.isArray(series) || series.length === 0) continue;
        const first = series[0] as Record<string, unknown>;
        const entityId =
          typeof first.entity_id === "string"
            ? first.entity_id.toLowerCase()
            : null;
        if (!entityId) continue;
        const points: HaHistoryPoint[] = [];
        for (const item of series) {
          if (!item || typeof item !== "object") continue;
          const record = item as Record<string, unknown>;
          if (
            typeof record.state !== "string" ||
            typeof record.last_changed !== "string"
          )
            continue;
          points.push({
            state: record.state,
            last_changed: record.last_changed,
            ...(typeof record.last_updated === "string"
              ? { last_updated: record.last_updated }
              : {}),
          });
        }
        byEntity[entityId] = points;
      }
      return byEntity;
    },

    async getRegistry(signal) {
      const now = Date.now();
      if (cachedRegistry && cachedRegistry.expiresAt > now)
        return cachedRegistry.snapshot;

      try {
        const [areasRes, displayRes, devicesRes] = await runWsCommands(
          wsUrl,
          options.accessToken,
          [
            { type: "config/area_registry/list" },
            { type: "config/entity_registry/list_for_display" },
            { type: "config/device_registry/list" },
          ],
          options.timeoutMs,
          signal,
          wsFactory,
        );

        const areas = new Map<string, HaAreaInfo>();
        if (areasRes?.ok && Array.isArray(areasRes.result)) {
          for (const item of areasRes.result) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            if (typeof rec.area_id === "string" && typeof rec.name === "string")
              areas.set(rec.area_id, { areaId: rec.area_id, name: rec.name });
          }
        }

        const deviceAreas = new Map<
          string,
          { areaId: string | null; name: string | null }
        >();
        if (devicesRes?.ok && Array.isArray(devicesRes.result)) {
          for (const item of devicesRes.result) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            if (typeof rec.id !== "string") continue;
            const deviceName =
              typeof rec.name_by_user === "string" && rec.name_by_user.trim()
                ? rec.name_by_user.trim()
                : typeof rec.name === "string" && rec.name.trim()
                  ? rec.name.trim()
                  : null;
            deviceAreas.set(rec.id, {
              areaId: typeof rec.area_id === "string" ? rec.area_id : null,
              name: deviceName,
            });
          }
        }

        const entities = new Map<string, HaEntityMeta>();
        const displayObj =
          displayRes?.ok &&
          displayRes.result &&
          typeof displayRes.result === "object"
            ? (displayRes.result as { entities?: unknown })
            : null;
        if (displayObj && Array.isArray(displayObj.entities)) {
          for (const item of displayObj.entities) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            // list_for_display uses compact keys: ei (entity_id), ai (area_id), di (device_id), en (name)
            const rawId =
              typeof rec.ei === "string"
                ? rec.ei
                : typeof rec.entity_id === "string"
                  ? rec.entity_id
                  : null;
            if (!rawId) continue;
            const entityId = rawId.toLowerCase();
            const deviceId =
              typeof rec.di === "string"
                ? rec.di
                : typeof rec.device_id === "string"
                  ? rec.device_id
                  : null;
            const device = deviceId ? deviceAreas.get(deviceId) : undefined;
            const directAreaId =
              typeof rec.ai === "string"
                ? rec.ai
                : typeof rec.area_id === "string"
                  ? rec.area_id
                  : null;
            const areaId = directAreaId ?? device?.areaId ?? null;
            const areaName = areaId ? (areas.get(areaId)?.name ?? null) : null;
            const name =
              typeof rec.en === "string" && rec.en.trim()
                ? rec.en.trim()
                : typeof rec.name === "string" && rec.name.trim()
                  ? rec.name.trim()
                  : null;
            entities.set(entityId, {
              entityId,
              areaId,
              areaName,
              name,
              deviceName: device?.name ?? null,
            });
          }
        }

        const snapshot: HaRegistrySnapshot = {
          registryAvailable: areas.size > 0 || entities.size > 0,
          areas,
          entities,
        };
        cachedRegistry = {
          expiresAt: now + options.registryCacheMs,
          snapshot,
        };
        return snapshot;
      } catch (error) {
        if (
          error instanceof ToolError &&
          error.message === "upstream_auth_failed"
        )
          throw error;
        // Gracefully degrade when registry WS endpoints are unavailable/unauthorized.
        return emptyRegistry();
      }
    },

    async getStatistics({ statisticIds, startTime, endTime, period }, signal) {
      if (statisticIds.length === 0) return {};
      const [res] = await runWsCommands(
        wsUrl,
        options.accessToken,
        [
          {
            type: "recorder/statistics_during_period",
            start_time: startTime,
            end_time: endTime,
            statistic_ids: [...statisticIds],
            period,
            types: ["mean", "min", "max", "sum", "state", "change"],
          },
        ],
        options.timeoutMs,
        signal,
        wsFactory,
      );
      if (!res?.ok || !res.result || typeof res.result !== "object")
        throw new ToolError("statistics_unavailable");

      const raw = res.result as Record<string, unknown>;
      const output: Record<string, HaStatisticBucket[]> = {};
      for (const id of statisticIds) {
        const list = raw[id];
        if (!Array.isArray(list)) {
          output[id] = [];
          continue;
        }
        output[id] = list
          .filter(
            (item): item is Record<string, unknown> =>
              item !== null &&
              typeof item === "object" &&
              typeof (item as Record<string, unknown>).start === "number",
          )
          .map((item) => ({
            start: item.start as number,
            ...(typeof item.end === "number" ? { end: item.end } : {}),
            ...(typeof item.mean === "number" ? { mean: item.mean } : {}),
            ...(typeof item.min === "number" ? { min: item.min } : {}),
            ...(typeof item.max === "number" ? { max: item.max } : {}),
            ...(typeof item.sum === "number" ? { sum: item.sum } : {}),
            ...(typeof item.state === "number" ? { state: item.state } : {}),
            ...(typeof item.change === "number" ? { change: item.change } : {}),
          }));
      }
      return output;
    },
  };
}
