import { imageCommand, imageReply } from "./images.js";
import { ImageExports } from "./image-export-http.js";
import { fileExportProtocol, fileExportMaxBytes } from "./image-export.js";
import type { CommandTimeouts } from "./config.js";
import type { ServerResponse } from "node:http";
import { AttachmentTransfers } from "./attachment-http.js";
import { attachmentProtocol } from "./attachment-contract.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { createServer, type IncomingMessage } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  type SandboxPool,
  ToolError,
  type SandboxSession,
} from "./lifecycle.js";
import { fileCommand } from "./files.js";

const path = z
  .string()
  .max(4096)
  .describe(
    "Absolute Linux file path below /workspace, e.g. /workspace/data.txt; use the exact sandbox_path for imported attachments. No Windows or host paths.",
  )
  .refine(
    (value) =>
      value.startsWith("/workspace/") &&
      !value.includes("\0") &&
      !value
        .slice(11)
        .split("/")
        .some((part) => ["", ".", ".."].includes(part)),
    "An absolute file path below /workspace is required",
  );
function reply(data: Record<string, unknown>, isError = false) {
  return {
    isError,
    structuredContent: data,
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}
function register(
  server: McpServer,
  session: SandboxSession,
  commands: CommandTimeouts,
) {
  const safe = async (action: () => Promise<Record<string, unknown>>) => {
    try {
      const value = await action();
      return reply(
        {
          ...value,
          sessionUsable: !session.ended,
          ...(value.status === "command_failed"
            ? {
                guidance:
                  "The command exited with a nonzero status. Inspect stdout/stderr and correct the cause before a safe follow-up in this same sandbox. Earlier steps may have changed files; do not blindly replay side effects.",
              }
            : {}),
        },
        !["created", "reused", "completed", "read", "written"].includes(
          String(value.status),
        ),
      );
    } catch (error) {
      return reply(
        {
          status:
            error instanceof ToolError ? error.message : "operation_failed",
          sessionUsable: !session.ended,
        },
        true,
      );
    }
  };
  server.registerTool(
    "prepare_sandbox",
    {
      description:
        "Create this run's temporary Linux Python workspace at /workspace. Use absolute /workspace/... file paths, never Windows paths or host paths. Use imported files at the exact sandbox_path returned by import_chat_attachment. Call once before command/file tools; repeated calls reuse it. Busy means no capacity. Never assume files survive session expiry.",
      inputSchema: {},
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      _meta: { "bubblepilot/risk": "write" },
    },
    (_, extra) => safe(() => session.prepare(extra.signal)),
  );
  server.registerTool(
    "run_command",
    {
      description:
        "Run a foreground shell command in this run's Linux sandbox, working directory /workspace. Use absolute /workspace/... paths for files and script arguments: a program may reject relative paths even in this working directory. No Windows paths or host mounts. Confirmed nonzero exit is command_failed; inspect the cause before a safe correction. Unknown/cancelled results must not be replayed. Output cap 1 MiB; redirect large output into /workspace files and read portions.",
      inputSchema: {
        command: z.string().min(1).max(32768),
        timeout_seconds: z
          .number()
          .int()
          .min(1)
          .max(commands.maxSeconds)
          .default(commands.defaultSeconds),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
      _meta: { "bubblepilot/risk": "destructive" },
    },
    ({ command, timeout_seconds }, extra) =>
      safe(async () => ({
        ...(await session.run(
          `cd /workspace &&\n${command}`,
          timeout_seconds,
          extra.signal,
        )),
      })),
  );
  server.registerTool(
    "read_file",
    {
      description:
        "Read UTF-8 text below /workspace without following symlinks. offset and length are bytes; use returned nextOffset. Maximum 65536 bytes. Not a binary file tool.",
      inputSchema: {
        path,
        offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
        length: z.number().int().min(4).max(65536).default(16384),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      _meta: { "bubblepilot/risk": "read" },
    },
    (args, extra) =>
      safe(async () => {
        const result = await session.run(
          fileCommand({ op: "read", ...args }),
          10,
          extra.signal,
        );
        if (result.status !== "completed") return { ...result };
        return z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(result.stdout));
      }),
  );
  server.registerTool(
    "write_file",
    {
      description:
        "Overwrite a UTF-8 regular file below /workspace, without following symlinks. Parent directories must exist. At most 65536 UTF-8 bytes. Does not write host files.",
      inputSchema: {
        path,
        text: z
          .string()
          .max(65536)
          .refine((value) => Buffer.byteLength(value) <= 65536),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
      _meta: { "bubblepilot/risk": "destructive" },
    },
    (args, extra) =>
      safe(async () => {
        const result = await session.run(
          fileCommand({ op: "write", ...args }),
          10,
          extra.signal,
        );
        if (result.status !== "completed") return { ...result };
        return z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(result.stdout));
      }),
  );
  server.registerTool(
    "view_image",
    {
      description:
        "View a PNG/JPEG/WebP/GIF image in this run's /workspace. Returns a bounded static preview (first frame only), not a download or chat file delivery. Requires an existing sandbox. Crop detailed regions with run_command when a preview is insufficient.",
      inputSchema: { path },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      _meta: { "bubblepilot/risk": "read" },
    },
    async ({ path }, extra) => {
      try {
        const result = await session.run(
          imageCommand(path),
          commands.defaultSeconds,
          extra.signal,
        );
        if (result.status !== "completed")
          return reply(
            {
              ...result,
              sessionUsable: !session.ended,
              guidance:
                "The image was not supplied. Check sandbox state and remaining execution time.",
            },
            true,
          );
        extra.signal.throwIfAborted();
        const preview = imageReply(result.stdout);
        return {
          ...preview,
          structuredContent: {
            ...preview.structuredContent,
            sessionUsable: !session.ended,
          },
        };
      } catch (error) {
        return reply(
          {
            status:
              error instanceof ToolError
                ? error.message
                : "image_preview_failed",
            sessionUsable: !session.ended,
          },
          true,
        );
      }
    },
  );
}
async function body(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const value of req) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as string);
    size += chunk.length;
    if (size > 512 * 1024) throw new Error("Body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
export function createMcpHttp(
  pool: SandboxPool,
  token: string,
  maxSessions = 64,
) {
  const sessions = new Map<
    string,
    {
      server: McpServer;
      transport: StreamableHTTPServerTransport;
      sandbox: SandboxSession;
      attachments: AttachmentTransfers;
      files: ImageExports;
      responses: Set<ServerResponse>;
    }
  >();
  const expected = createHash("sha256").update(`Bearer ${token}`).digest();
  const http = createServer((req, res) => {
    void (async () => {
      const attachmentRoute = [
        "/mcp/attachments",
        "/mcp/attachments/tickets",
      ].includes(req.url ?? "");
      const fileRoute = [
        "/mcp/file-exports",
        "/mcp/file-exports/tickets",
      ].includes(req.url ?? "");
      if (req.url !== "/mcp" && !attachmentRoute && !fileRoute) {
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
      // This is a server-to-server endpoint, not a browser application.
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
      if (id && (!pair || pair.sandbox.ended)) {
        res.writeHead(404).end();
        return;
      }
      if (attachmentRoute || fileRoute) {
        if (!pair) {
          res.writeHead(403).end();
          return;
        }
        await (fileRoute ? pair.files : pair.attachments).handle(req, res);
        return;
      }
      const parsed = req.method === "POST" ? await body(req) : undefined;
      if (!pair) {
        if (req.method !== "POST" || !isInitializeRequest(parsed)) {
          res.writeHead(400).end();
          return;
        }
        if (pool.sessions.size >= maxSessions) {
          res.writeHead(503).end();
          return;
        }
        const sandbox = pool.newSession();
        const server = new McpServer(
          {
            name: "bubblepilot-opensandbox",
            version: "0.5.0",
          },
          {
            capabilities: {
              experimental: {
                [fileExportProtocol]: {
                  version: 1,
                  kind: "sandbox",
                  anchorTool: "prepare_sandbox",
                  workspacePrefix: "/workspace/",
                  requiredTools: ["prepare_sandbox", "run_command"],
                  fileBytes: fileExportMaxBytes,
                  fileTypes: [
                    "png",
                    "jpeg",
                    "gif",
                    "pdf",
                    "xlsx",
                    "csv",
                    "txt",
                    "md",
                    "zip",
                  ],
                },
                [attachmentProtocol]: {
                  version: 1,
                  kind: "sandbox",
                  anchorTool: "prepare_sandbox",
                  workspacePrefix: "/workspace/",
                  requiredTools: [
                    "prepare_sandbox",
                    "run_command",
                    "read_file",
                    "write_file",
                  ],
                  fileBytes: 20 * 1024 * 1024,
                  files: 5,
                  totalBytes: 50 * 1024 * 1024,
                },
              },
            },
          },
        );
        const attachments = new AttachmentTransfers(sandbox);
        const files = new ImageExports(sandbox, true);
        register(server, sandbox, pool.commandTimeouts);
        const responses = new Set<ServerResponse>();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: (sessionId) => {
            sessions.set(sessionId, {
              server,
              transport,
              sandbox,
              attachments,
              files,
              responses,
            });
          },
        });
        await server.connect(transport as Transport);
        pair = {
          server,
          transport,
          sandbox,
          attachments,
          files,
          responses,
        };
      }
      if (req.method === "DELETE") {
        pair.sandbox.invalidate();
        if (typeof id === "string") sessions.delete(id);
      }
      if (req.method === "POST") {
        // handleRequest can return before an async tools/call sends its response.
        // Invalidate sandbox access immediately, but do not close its MCP stream
        // until the accepted response has finished (or the client disconnects).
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
  // Node also limits receiving the request body. A cold start can pause upload
  // consumption, so this outer guard must cover the configured import window.
  http.requestTimeout = Math.max(45000, pool.timeouts.importSeconds * 1000);
  http.headersTimeout = 10000;
  const timer = setInterval(() => {
    for (const [id, pair] of sessions)
      if (pair.sandbox.ended || Date.now() >= pair.sandbox.expiresAt) {
        pair.sandbox.invalidate();
        if (pair.responses.size === 0) {
          sessions.delete(id);
          void pair.server.close().catch(() => undefined);
        }
      }
    void pool.sweep().catch(() => undefined);
  }, 1000);
  timer.unref();
  return {
    http,
    async close() {
      clearInterval(timer);
      for (const pair of sessions.values()) {
        pair.sandbox.invalidate();
        void pair.server.close().catch(() => undefined);
      }
      sessions.clear();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await pool.sweep();
    },
  };
}
