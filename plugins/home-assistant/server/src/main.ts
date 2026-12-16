import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { readConfig } from "./config.js";
import { createHaReadOnlyClient } from "./ha-client.js";
import { createMcpHttp } from "./http.js";
import { selectListenAddress } from "./listen.js";
import { PrivacyPolicy, privacyConfigFromEnv } from "./privacy.js";
import { jsonLogger } from "./tools.js";

function main() {
  const { config, token, haAccessToken } = readConfig();
  const host = selectListenAddress(
    networkInterfaces(),
    config.LISTEN_EXCLUDE_CIDR,
    config.LISTEN_HOST,
  );
  const client = createHaReadOnlyClient({
    baseUrl: config.HA_BASE_URL,
    accessToken: haAccessToken,
    timeoutMs: config.HA_TIMEOUT_SECONDS * 1000,
    registryCacheMs: config.HA_REGISTRY_CACHE_SECONDS * 1000,
  });
  const policy = new PrivacyPolicy(privacyConfigFromEnv(config));
  const service = createMcpHttp(
    {
      client,
      policy,
      config,
      log: jsonLogger,
    },
    token,
    {
      ttlMs: config.SESSION_TTL_SECONDS * 1000,
      maxSessions: config.MAX_MCP_SESSIONS,
      requestTimeoutMs: Math.max(
        45_000,
        (config.HA_TIMEOUT_SECONDS + 15) * 1000,
      ),
    },
  );

  // Health is served on loopback only so container checks never expose an
  // unauthenticated endpoint on any external or Docker network.
  const health = createServer((req, res) => {
    res
      .writeHead(req.url === "/healthz" ? 200 : 404, {
        "content-type": "text/plain",
      })
      .end(req.url === "/healthz" ? "ok" : "");
  });
  service.http.once("error", () => {
    console.error("Home Assistant read-only MCP listener failed to start");
    process.exit(1);
  });
  service.http.listen(config.PORT, host);
  health.listen(config.PORT + 1, "127.0.0.1");
  jsonLogger({ event: "listening", host, port: config.PORT });

  const stop = () => {
    const deadline = setTimeout(() => process.exit(0), 15_000);
    deadline.unref();
    health.close();
    void service.close().finally(() => process.exit(0));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

try {
  main();
} catch (error: unknown) {
  console.error(
    `Home Assistant read-only MCP startup failed: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  process.exitCode = 1;
}
