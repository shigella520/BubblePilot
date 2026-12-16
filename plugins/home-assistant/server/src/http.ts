import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { registerTools, type ToolDeps } from "./tools.js";

export const serverVersion = "0.1.0";

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const value of req) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as string);
    size += chunk.length;
    if (size > 256 * 1024) throw new Error("Body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

interface SessionPair {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  expiresAt: number;
  ended: boolean;
  responses: Set<ServerResponse>;
}

export function createMcpHttp(
  deps: ToolDeps,
  token: string,
  options: { ttlMs: number; maxSessions: number; requestTimeoutMs?: number },
) {
  const sessions = new Map<string, SessionPair>();
  const expected = createHash("sha256").update(`Bearer ${token}`).digest();

  const http = createServer((req, res) => {
    void (async () => {
      if (req.url !== "/mcp") {
        res.writeHead(404).end();
        return;
      }
      const auth = createHash("sha256")
        .update(req.headers.authorization ?? "")
        .digest();
      if (!timingSafeEqual(expected, auth)) {
        res.writeHead(401).end();
        return;
      }
      // Server-to-server endpoint, not a browser application.
      if (req.headers.origin) {
        res.writeHead(403).end();
        return;
      }
      if (!["POST", "GET", "DELETE"].includes(req.method ?? "")) {
        res.writeHead(405).end();
        return;
      }

      const id = req.headers["mcp-session-id"];
      let pair = typeof id === "string" ? sessions.get(id) : undefined;
      if (id && (!pair || pair.ended)) {
        res.writeHead(404).end();
        return;
      }

      const parsed =
        req.method === "POST" ? await readJsonBody(req) : undefined;
      if (!pair) {
        if (req.method !== "POST" || !isInitializeRequest(parsed)) {
          res.writeHead(400).end();
          return;
        }
        if (sessions.size >= options.maxSessions) {
          res.writeHead(503).end();
          return;
        }
        const server = new McpServer({
          name: "bubblepilot-home-assistant",
          version: serverVersion,
        });
        registerTools(server, deps);
        const responses = new Set<ServerResponse>();
        const created: SessionPair = {
          server,
          transport: undefined as unknown as StreamableHTTPServerTransport,
          expiresAt: Date.now() + options.ttlMs,
          ended: false,
          responses,
        };
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: (sessionId) => {
            sessions.set(sessionId, created);
          },
        });
        created.transport = transport;
        await server.connect(transport as Transport);
        pair = created;
      } else {
        pair.expiresAt = Date.now() + options.ttlMs;
      }

      if (req.method === "DELETE") {
        pair.ended = true;
        if (typeof id === "string") sessions.delete(id);
      }
      if (req.method === "POST") {
        const responses = pair.responses;
        responses.add(res);
        const finished = () => {
          responses.delete(res);
        };
        res.once("finish", finished);
        res.once("close", finished);
      }

      await pair.transport.handleRequest(req, res, parsed);
      if (req.method === "DELETE")
        void pair.server.close().catch(() => undefined);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    });
  });

  http.requestTimeout = Math.max(45_000, options.requestTimeoutMs ?? 45_000);
  http.headersTimeout = 10_000;

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [id, pair] of sessions) {
      if (pair.ended || now >= pair.expiresAt) {
        pair.ended = true;
        if (pair.responses.size === 0) {
          sessions.delete(id);
          void pair.server.close().catch(() => undefined);
        }
      }
    }
  }, 1000);
  timer.unref();

  return {
    http,
    sessions,
    async close() {
      clearInterval(timer);
      for (const pair of sessions.values()) {
        pair.ended = true;
        void pair.server.close().catch(() => undefined);
      }
      sessions.clear();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
