import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultDeniedDomains,
  defaultDeniedPatterns,
  readConfig,
} from "../src/config.js";
import { selectListenAddress } from "../src/listen.js";
import { PrivacyPolicy, sanitizeAttributes } from "../src/privacy.js";
import { compressHistorySeries, formatTimestamp } from "../src/tools.js";

const validSecret = "fictional-secret-value-0123456789";

describe("home-assistant-mcp config", () => {
  it("reads inline secrets and defaults", () => {
    const { config, token, haAccessToken } = readConfig({
      HA_BASE_URL: "http://ha.example.local:8123",
      MCP_BEARER_TOKEN: validSecret,
      HA_ACCESS_TOKEN: validSecret,
    });
    expect(config.PORT).toBe(8080);
    expect(config.HA_TIMEZONE).toBe("Asia/Shanghai");
    expect(config.HA_HISTORY_MAX_DAYS).toBe(7);
    expect(config.HA_DENIED_DOMAINS).toContain("person");
    expect(config.HA_DENIED_ENTITY_PATTERNS).toContain("ikuai");
    expect(token).toBe(validSecret);
    expect(haAccessToken).toBe(validSecret);
  });

  it("reads *_FILE secrets and rejects missing or short secrets", () => {
    const dir = mkdtempSync(join(tmpdir(), "ha-mcp-cfg-"));
    try {
      const mcpFile = join(dir, "mcp_token");
      const haFile = join(dir, "ha_token");
      writeFileSync(mcpFile, `${validSecret}\n`, "utf8");
      writeFileSync(haFile, `${validSecret}-ha`, "utf8");
      const parsed = readConfig({
        HA_BASE_URL: "http://ha.example.local:8123",
        MCP_BEARER_TOKEN_FILE: mcpFile,
        HA_ACCESS_TOKEN_FILE: haFile,
      });
      expect(parsed.token).toBe(validSecret);
      expect(parsed.haAccessToken).toBe(`${validSecret}-ha`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(() =>
      readConfig({
        HA_BASE_URL: "http://ha.example.local:8123",
        MCP_BEARER_TOKEN: "too-short",
        HA_ACCESS_TOKEN: validSecret,
      }),
    ).toThrow(/Invalid secret/u);

    expect(() =>
      readConfig({
        HA_BASE_URL: "http://ha.example.local:8123?bad=1",
        MCP_BEARER_TOKEN: validSecret,
        HA_ACCESS_TOKEN: validSecret,
      }),
    ).toThrow(/Invalid configuration/u);
  });
});

describe("selectListenAddress", () => {
  const ifaces = {
    lo: [
      {
        address: "127.0.0.1",
        netmask: "255.0.0.0",
        family: "IPv4" as const,
        mac: "00:00:00:00:00:00",
        internal: true,
        cidr: "127.0.0.1/8",
      },
    ],
    eth0: [
      {
        address: "172.22.0.9",
        netmask: "255.255.0.0",
        family: "IPv4" as const,
        mac: "02:42:ac:16:00:09",
        internal: false,
        cidr: "172.22.0.9/16",
      },
    ],
    eth1: [
      {
        address: "192.168.31.78",
        netmask: "255.255.255.0",
        family: "IPv4" as const,
        mac: "02:42:c0:a8:1f:4e",
        internal: false,
        cidr: "192.168.31.78/24",
      },
    ],
  };

  it("defaults to 0.0.0.0 when no exclusion CIDR is set", () => {
    expect(selectListenAddress(ifaces, [])).toBe("0.0.0.0");
  });

  it("selects non-excluded IPv4 and fails closed on conflicts", () => {
    expect(selectListenAddress(ifaces, ["192.168.31.0/24"])).toBe("172.22.0.9");
    expect(() =>
      selectListenAddress(ifaces, ["192.168.31.0/24"], "0.0.0.0"),
    ).toThrow(/conflicts/u);
    expect(() =>
      selectListenAddress(ifaces, ["192.168.31.0/24", "172.22.0.0/16"]),
    ).toThrow(/No IPv4 address/u);
  });
});

describe("PrivacyPolicy and attribute sanitization", () => {
  const policy = new PrivacyPolicy({
    allowedDomains: [],
    deniedDomains: defaultDeniedDomains,
    deniedPatterns: defaultDeniedPatterns,
    allowedEntities: ["sensor.custom_override"],
    deniedEntities: ["sensor.blocked_explicit", "sensor.custom_override"],
  });

  it("blocks sensitive domains and patterns while permitting home sensors/appliances", () => {
    expect(policy.isAllowed("sensor.living_room_temperature", "客厅温度")).toBe(
      true,
    );
    expect(policy.isAllowed("climate.living_room_ac", "客厅空调")).toBe(true);
    expect(policy.isAllowed("light.study_lamp", "书房台灯")).toBe(true);
    expect(policy.isAllowed("person.alex", "Alex")).toBe(false);
    expect(policy.isAllowed("device_tracker.alex_phone", "手机定位")).toBe(
      false,
    );
    expect(policy.isAllowed("lock.front_door", "门锁")).toBe(false);
    expect(policy.isAllowed("camera.hallway", "走廊监控")).toBe(false);
    expect(policy.isAllowed("sensor.ikuai_wan_upload", "爱快上行")).toBe(false);
    expect(policy.isAllowed("sensor.router_status", "iKuai 路由器状态")).toBe(
      false,
    );
    expect(policy.isAllowed("sensor.home_wan_ip_address", "公网地址")).toBe(
      false,
    );
    expect(policy.isAllowed("sensor.bluebubbles_status", "消息服务")).toBe(
      false,
    );
    expect(policy.isAllowed("sensor.blocked_explicit")).toBe(false);
    // Explicit deny always overrides explicit allow.
    expect(policy.isAllowed("sensor.custom_override")).toBe(false);
    expect(policy.isAllowed("not-an-entity-id")).toBe(false);
  });

  it("strips sensitive keys and clips oversized attribute values", () => {
    const cleaned = sanitizeAttributes({
      friendly_name: "客厅空调",
      current_temperature: 25.5,
      hvac_modes: ["off", "cool", "heat"],
      latitude: 31.23,
      longitude: 121.47,
      ip_address: "198.51.100.10",
      mac_address: "00:11:22:33:44:55",
      access_token: "fictional-token",
      entity_picture: "/api/camera_proxy/secret",
      ssid: "HomeWiFi",
      notes: "x".repeat(250),
      nested: { deeply: { ignored: true } },
    });
    expect(cleaned).toEqual({
      friendly_name: "客厅空调",
      current_temperature: 25.5,
      hvac_modes: ["off", "cool", "heat"],
      notes: `${"x".repeat(197)}...`,
    });
  });
});

describe("history compression and timestamp formatting", () => {
  it("deduplicates consecutive states, computes numeric stats, and downsamples cleanly", () => {
    const points = Array.from({ length: 20 }, (_, i) => ({
      state: String(20 + (i % 5)),
      last_changed: new Date(Date.UTC(2026, 11, 16, 0, i * 5, 0)).toISOString(),
    }));
    const compressed = compressHistorySeries(points, 6, "Asia/Shanghai");
    expect(compressed.rawPointCount).toBe(20);
    expect(compressed.downsampled).toBe(true);
    expect(compressed.points).toHaveLength(6);
    expect(compressed.points[0]?.time).toBe("2026-12-16 08:00:00");
    expect(compressed.numericSummary).toEqual({ min: 20, max: 24, avg: 22 });
  });

  it("formats both epoch seconds and milliseconds in configured timezone", () => {
    const iso = "2026-12-16T00:30:00.000Z";
    const ms = Date.parse(iso);
    const sec = Math.floor(ms / 1000);
    expect(formatTimestamp(iso, "Asia/Shanghai")).toBe("2026-12-16 08:30:00");
    expect(formatTimestamp(ms, "Asia/Shanghai")).toBe("2026-12-16 08:30:00");
    expect(formatTimestamp(sec, "Asia/Shanghai")).toBe("2026-12-16 08:30:00");
  });
});
