import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { CleanupCandidateCache } from "./cleanup-candidates.js";
import { CleanupJobManager } from "./cleanup-jobs.js";
import { readConfig } from "./config.js";
import { createMcpHttp } from "./http.js";
import { createJellyfinClient } from "./jellyfin-client.js";
import { selectListenAddress } from "./listen.js";
import { createMpClient } from "./mp-client.js";
import { jsonLogger } from "./tools.js";

function main() {
  const { config, token, mpApiToken, jellyfinApiKey } = readConfig();
  const host = selectListenAddress(
    networkInterfaces(),
    config.LISTEN_EXCLUDE_CIDR,
    config.LISTEN_HOST,
  );
  const client = createMpClient({
    baseUrl: config.MP_BASE_URL,
    apiToken: mpApiToken,
    timeoutMs: config.MP_TIMEOUT_SECONDS * 1000,
    deleteTimeoutMs: config.MP_DELETE_TIMEOUT_SECONDS * 1000,
  });
  const jellyfin =
    config.JELLYFIN_BASE_URL && jellyfinApiKey
      ? createJellyfinClient({
          baseUrl: config.JELLYFIN_BASE_URL,
          apiKey: jellyfinApiKey,
          ...(config.JELLYFIN_USER ? { user: config.JELLYFIN_USER } : {}),
          timeoutMs: config.JELLYFIN_TIMEOUT_SECONDS * 1000,
        })
      : undefined;
  const candidateCache = new CleanupCandidateCache();
  const cleanupJobs = new CleanupJobManager({
    ttlMs: config.MP_CLEANUP_JOB_TTL_SECONDS * 1000,
    maxConcurrency: config.MP_CLEANUP_MAX_CONCURRENCY,
    maxRetries: 1,
    timeoutRetryDelayMs: 4_000,
    retryDelayMs: 1_500,
    interItemDelayMs: 250,
    onJobFinished: () => {
      candidateCache.invalidate();
    },
  });
  const service = createMcpHttp(
    {
      client,
      ...(jellyfin ? { jellyfin } : {}),
      cleanupJobs,
      candidateCache,
      config,
      log: jsonLogger,
    },
    token,
    {
      ttlMs: config.SESSION_TTL_SECONDS * 1000,
      maxSessions: config.MAX_MCP_SESSIONS,
      requestTimeoutMs: Math.max(
        60_000,
        (config.MP_DELETE_TIMEOUT_SECONDS + 15) * 1000,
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
    console.error("MoviePilot MCP adapter listener failed to start");
    process.exit(1);
  });
  service.http.listen(config.PORT, host);
  health.listen(config.PORT + 1, "127.0.0.1");
  jsonLogger({
    event: "listening",
    host,
    port: config.PORT,
    jellyfinEnabled: Boolean(jellyfin),
    ...(jellyfin && config.JELLYFIN_USER
      ? { jellyfinUser: config.JELLYFIN_USER }
      : {}),
  });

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
    `MoviePilot MCP adapter startup failed: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  process.exitCode = 1;
}
