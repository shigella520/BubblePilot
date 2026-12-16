import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultDeniedDomains, defaultDeniedPatterns } from "../src/config.js";
import {
  createHaReadOnlyClient,
  type HaReadOnlyClient,
  type WebSocketLike,
} from "../src/ha-client.js";
import { createMcpHttp } from "../src/http.js";
import { PrivacyPolicy } from "../src/privacy.js";

const mcpToken = "fictional-ha-mcp-token-0123456789";

function createMockHaClient(): HaReadOnlyClient {
  const states = [
    {
      entity_id: "sensor.living_room_temp",
      state: "23.6",
      attributes: {
        friendly_name: "客厅温度",
        unit_of_measurement: "°C",
        device_class: "temperature",
        latitude: 31.23,
        ip_address: "198.51.100.2",
      },
      last_changed: "2026-12-16T08:00:00.000Z",
      last_updated: "2026-12-16T08:05:00.000Z",
    },
    {
      entity_id: "climate.living_room_ac",
      state: "heat",
      attributes: {
        friendly_name: "客厅空调",
        temperature: 24,
        current_temperature: 23.6,
      },
      last_changed: "2026-12-16T07:00:00.000Z",
      last_updated: "2026-12-16T08:00:00.000Z",
    },
    {
      entity_id: "sensor.daily_energy",
      state: "12.4",
      attributes: {
        friendly_name: "全屋日用电量",
        unit_of_measurement: "kWh",
        device_class: "energy",
      },
      last_changed: "2026-12-16T08:00:00.000Z",
      last_updated: "2026-12-16T08:00:00.000Z",
    },
    {
      entity_id: "person.alex",
      state: "home",
      attributes: {
        friendly_name: "Alex",
        latitude: 31.23,
        longitude: 121.47,
      },
      last_changed: "2026-12-16T06:00:00.000Z",
      last_updated: "2026-12-16T06:00:00.000Z",
    },
    {
      entity_id: "sensor.ikuai_wan_ip",
      state: "203.0.113.5",
      attributes: { friendly_name: "爱快公网IP" },
      last_changed: "2026-12-16T06:00:00.000Z",
      last_updated: "2026-12-16T06:00:00.000Z",
    },
  ];
  const registry = {
    registryAvailable: true,
    areas: new Map([
      ["living_room", { areaId: "living_room", name: "客厅" }],
      ["study", { areaId: "study", name: "书房" }],
    ]),
    entities: new Map([
      [
        "sensor.living_room_temp",
        {
          entityId: "sensor.living_room_temp",
          areaId: "living_room",
          areaName: "客厅",
          name: "客厅温度",
          deviceName: "温湿度计",
        },
      ],
      [
        "climate.living_room_ac",
        {
          entityId: "climate.living_room_ac",
          areaId: "living_room",
          areaName: "客厅",
          name: "客厅空调",
          deviceName: "客厅空调",
        },
      ],
      [
        "sensor.ikuai_wan_ip",
        {
          entityId: "sensor.ikuai_wan_ip",
          areaId: "study",
          areaName: "书房",
          name: "爱快公网IP",
          deviceName: "iKuai 路由器",
        },
      ],
    ]),
  };

  return {
    getStates: vi.fn().mockResolvedValue(states),
    getState: vi.fn((id: string) =>
      Promise.resolve(states.find((s) => s.entity_id === id) ?? null),
    ),
    getHistory: vi.fn().mockResolvedValue({
      "sensor.living_room_temp": [
        { state: "22.0", last_changed: "2026-12-16T00:00:00.000Z" },
        { state: "22.0", last_changed: "2026-12-16T02:00:00.000Z" },
        { state: "23.6", last_changed: "2026-12-16T08:00:00.000Z" },
      ],
    }),
    getRegistry: vi.fn().mockResolvedValue(registry),
    getStatistics: vi.fn().mockResolvedValue({
      "sensor.daily_energy": [
        {
          start: Date.parse("2026-12-14T16:00:00.000Z"),
          change: 10.5,
          sum: 100.5,
        },
        {
          start: Date.parse("2026-12-15T16:00:00.000Z"),
          change: 12.4,
          sum: 112.9,
        },
      ],
    }),
  };
}

describe("home-assistant-mcp Streamable HTTP server", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it("enforces bearer auth, origin rejection, read-only tools, and privacy filters", async () => {
    const haClient = createMockHaClient();
    const policy = new PrivacyPolicy({
      allowedDomains: [],
      deniedDomains: defaultDeniedDomains,
      deniedPatterns: defaultDeniedPatterns,
      allowedEntities: [],
      deniedEntities: [],
    });
    const service = createMcpHttp(
      {
        client: haClient,
        policy,
        config: {
          HA_TIMEZONE: "Asia/Shanghai",
          HA_HISTORY_MAX_DAYS: 7,
          HA_HISTORY_MAX_POINTS_PER_ENTITY: 60,
        },
        log: () => undefined,
        now: () => new Date("2026-12-16T10:00:00.000Z"),
      },
      mcpToken,
      { ttlMs: 60_000, maxSessions: 4 },
    );
    await new Promise<void>((resolve) =>
      service.http.listen(0, "127.0.0.1", resolve),
    );
    closers.push(() => service.close());
    const port = (service.http.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/mcp`;

    expect((await fetch(url, { method: "POST" })).status).toBe(401);
    expect(
      (
        await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${mcpToken}`,
            origin: "https://evil.example",
          },
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);

    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${mcpToken}` } },
    });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(transport as Transport);
    closers.push(async () => {
      await transport.terminateSession().catch(() => undefined);
      await client.close();
    });

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "ha_get_history",
      "ha_get_states",
      "ha_get_statistics",
      "ha_list_areas",
      "ha_search_entities",
    ]);
    for (const tool of listed.tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }

    const areasRes = await client.callTool({
      name: "ha_list_areas",
      arguments: {},
    });
    const areas = areasRes.structuredContent as Record<string, unknown>;
    expect(areas.totalVisibleEntities).toBe(3);
    expect(areas.areas).toEqual([
      {
        areaId: "living_room",
        name: "客厅",
        entityCount: 2,
        domains: ["climate", "sensor"],
      },
      { areaId: "study", name: "书房", entityCount: 0, domains: [] },
    ]);

    const searchRes = await client.callTool({
      name: "ha_search_entities",
      arguments: { query: "客厅 温度" },
    });
    const search = searchRes.structuredContent as {
      entities: Array<{ entityId: string }>;
    };
    expect(search.entities[0]?.entityId).toBe("sensor.living_room_temp");
    expect(JSON.stringify(search)).not.toContain("person.alex");
    expect(JSON.stringify(search)).not.toContain("ikuai");

    const statesRes = await client.callTool({
      name: "ha_get_states",
      arguments: {
        entity_ids: [
          "sensor.living_room_temp",
          "person.alex",
          "sensor.ikuai_wan_ip",
          "sensor.does_not_exist",
        ],
      },
    });
    const statesData = statesRes.structuredContent as {
      entities: Array<Record<string, unknown>>;
    };
    expect(statesData.entities[0]).toMatchObject({
      entityId: "sensor.living_room_temp",
      status: "ok",
      state: "23.6",
      area: "客厅",
    });
    expect(
      statesData.entities[0]?.attributes as Record<string, unknown>,
    ).not.toHaveProperty("latitude");
    expect(
      statesData.entities[0]?.attributes as Record<string, unknown>,
    ).not.toHaveProperty("ip_address");
    expect(statesData.entities[1]).toEqual({
      entityId: "person.alex",
      status: "denied",
    });
    expect(statesData.entities[2]).toEqual({
      entityId: "sensor.ikuai_wan_ip",
      status: "denied",
    });
    expect(statesData.entities[3]).toEqual({
      entityId: "sensor.does_not_exist",
      status: "not_found",
    });

    const deniedHistory = await client.callTool({
      name: "ha_get_history",
      arguments: { entity_ids: ["person.alex"] },
    });
    expect(deniedHistory.isError).toBe(true);
    expect(deniedHistory.structuredContent).toMatchObject({
      status: "entity_not_allowed",
    });

    const tooLongHistory = await client.callTool({
      name: "ha_get_history",
      arguments: {
        entity_ids: ["sensor.living_room_temp"],
        start_time: "2026-11-01T00:00:00Z",
        end_time: "2026-12-16T00:00:00Z",
      },
    });
    expect(tooLongHistory.isError).toBe(true);
    expect(tooLongHistory.structuredContent).toMatchObject({
      status: "invalid_time_range",
    });

    const okHistory = await client.callTool({
      name: "ha_get_history",
      arguments: {
        entity_ids: ["sensor.living_room_temp", "person.alex"],
        hours: 24,
      },
    });
    expect(okHistory.isError).toBe(false);
    expect(okHistory.structuredContent).toMatchObject({
      status: "ok",
      deniedEntities: ["person.alex"],
      series: [
        {
          entityId: "sensor.living_room_temp",
          rawPointCount: 3,
          changeCount: 2,
          numericSummary: { min: 22, max: 23.6 },
        },
      ],
    });

    const statsRes = await client.callTool({
      name: "ha_get_statistics",
      arguments: {
        entity_ids: ["sensor.daily_energy"],
        period: "day",
        days: 7,
      },
    });
    expect(statsRes.isError).toBe(false);
    expect(statsRes.structuredContent).toMatchObject({
      status: "ok",
      period: "day",
      series: [
        {
          entityId: "sensor.daily_energy",
          bucketCount: 2,
          totalChange: 22.9,
        },
      ],
    });
  });

  it("reads REST + WebSocket via createHaReadOnlyClient and degrades gracefully when registry is unauthorized", async () => {
    const restServer = createServer((req, res) => {
      if (req.headers.authorization !== "Bearer fictional-ha-token") {
        res.writeHead(401).end();
        return;
      }
      if (req.url === "/api/states") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify([
            {
              entity_id: "sensor.study_temp",
              state: "21.5",
              attributes: { friendly_name: "书房温度" },
              last_changed: "2026-12-16T08:00:00Z",
              last_updated: "2026-12-16T08:00:00Z",
            },
          ]),
        );
        return;
      }
      if (req.url?.startsWith("/api/history/period/")) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify([
            [
              {
                entity_id: "sensor.study_temp",
                state: "21.5",
                last_changed: "2026-12-16T08:00:00Z",
              },
            ],
          ]),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) =>
      restServer.listen(0, "127.0.0.1", resolve),
    );
    closers.push(
      () => new Promise<void>((resolve) => restServer.close(() => resolve())),
    );
    const port = (restServer.address() as AddressInfo).port;

    // Fake WebSocket that denies config/*_registry/list (non-admin) but allows recorder/statistics_during_period
    const fakeWsFactory = (): WebSocketLike => {
      const listeners = new Map<
        string,
        Array<(event: { data?: unknown }) => void>
      >();
      const emit = (type: string, data?: unknown) => {
        for (const fn of listeners.get(type) ?? []) fn({ data });
      };
      queueMicrotask(() =>
        emit("message", JSON.stringify({ type: "auth_required" })),
      );
      return {
        readyState: 1,
        addEventListener(type, listener) {
          const list = listeners.get(type) ?? [];
          list.push(listener);
          listeners.set(type, list);
        },
        send(raw) {
          const msg = JSON.parse(raw) as { id?: number; type: string };
          if (msg.type === "auth") {
            queueMicrotask(() =>
              emit("message", JSON.stringify({ type: "auth_ok" })),
            );
            return;
          }
          if (msg.type.startsWith("config/")) {
            queueMicrotask(() =>
              emit(
                "message",
                JSON.stringify({
                  id: msg.id,
                  type: "result",
                  success: false,
                  error: { code: "unauthorized" },
                }),
              ),
            );
            return;
          }
          if (msg.type === "recorder/statistics_during_period") {
            queueMicrotask(() =>
              emit(
                "message",
                JSON.stringify({
                  id: msg.id,
                  type: "result",
                  success: true,
                  result: {
                    "sensor.study_temp": [
                      {
                        start: Date.parse("2026-12-16T00:00:00Z"),
                        mean: 21.5,
                        min: 20.8,
                        max: 22.1,
                      },
                    ],
                  },
                }),
              ),
            );
          }
        },
        close() {
          // no-op
        },
      };
    };

    const client = createHaReadOnlyClient({
      baseUrl: `http://127.0.0.1:${port}`,
      accessToken: "fictional-ha-token",
      timeoutMs: 5000,
      registryCacheMs: 60_000,
      webSocketFactory: fakeWsFactory,
    });

    const controller = new AbortController();
    const states = await client.getStates(controller.signal);
    expect(states).toHaveLength(1);
    expect(states[0]?.entity_id).toBe("sensor.study_temp");

    const registry = await client.getRegistry(controller.signal);
    expect(registry.registryAvailable).toBe(false);
    expect(registry.areas.size).toBe(0);

    const stats = await client.getStatistics(
      {
        statisticIds: ["sensor.study_temp"],
        startTime: "2026-12-15T00:00:00Z",
        endTime: "2026-12-16T00:00:00Z",
        period: "day",
      },
      controller.signal,
    );
    expect(stats["sensor.study_temp"]).toHaveLength(1);
    expect(stats["sensor.study_temp"]?.[0]?.mean).toBe(21.5);
  });
});
