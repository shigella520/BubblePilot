import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import {
  fileExportProtocol,
  generatedFileLimits,
  GeneratedImageError,
} from "../generated-images/index.js";
import { attachmentProtocol } from "../attachments/index.js";
import { boundedClose } from "./bounded-close.js";
import {
  parseTransportCapability,
  sandboxWorkspacePrefix,
} from "./plugin-transport.js";
import type { TrustedHostsProvider } from "../shared/network-settings.js";
import {
  McpError,
  CallToolResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  pluginResultFailureGuidance,
  pluginResultErrorCode,
} from "./plugin-guidance.js";
import {
  StreamableHTTPError,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { ApplicationError } from "../shared/errors.js";
import {
  compileMcpSchema,
  mcpSchemaValidator,
  validateMcpArguments,
} from "./plugin-schema.js";
import { safeFetch } from "./plugin-network.js";
import { toolContractHash } from "./plugin-tool-sync.js";
import {
  orderingMetaKey,
  pluginError,
  pluginLimits,
  riskMetaKey,
  toolRiskTierSchema,
  type Connection,
  type ApprovedTool,
  type ToolRiskTier,
} from "./plugin-types.js";

function deriveToolRisk(tool: {
  _meta?: Record<string, unknown> | undefined;
  annotations?:
    | {
        readOnlyHint?: boolean | undefined;
        destructiveHint?: boolean | undefined;
      }
    | undefined;
}): { riskTier: ToolRiskTier; riskSource: "meta" | "annotations" | "default" } {
  const metaRisk = toolRiskTierSchema.safeParse(tool._meta?.[riskMetaKey]);
  if (metaRisk.success) {
    return { riskTier: metaRisk.data, riskSource: "meta" };
  }
  if (tool.annotations?.readOnlyHint === true) {
    return { riskTier: "read", riskSource: "annotations" };
  }
  if (tool.annotations?.destructiveHint === true) {
    return { riskTier: "destructive", riskSource: "annotations" };
  }
  if (
    tool.annotations?.readOnlyHint === false &&
    tool.annotations?.destructiveHint === false
  ) {
    return { riskTier: "write", riskSource: "annotations" };
  }
  return { riskTier: "write", riskSource: "default" };
}
function mcpFailure(error: unknown, signal?: AbortSignal): never {
  if (signal?.aborted) pluginError("MCP_CANCELLED");
  if (error instanceof ApplicationError) throw error;
  if (error instanceof UnauthorizedError)
    pluginError("REMOTE_AUTH_DENIED", 502);
  if (error instanceof Error && error.name === "TimeoutError")
    pluginError("MCP_TIMEOUT", 504);
  if (error instanceof StreamableHTTPError) {
    if (error.code === 401 || error.code === 403)
      pluginError("REMOTE_AUTH_DENIED", 502);
    if (error.code === 402) pluginError("BILLING_REQUIRED", 502);
    if (error.code === 429) pluginError("RATE_LIMITED", 502);
  }
  if (error instanceof McpError) {
    if (error.code === -32001) pluginError("MCP_TIMEOUT", 504);
    pluginError("MCP_PROTOCOL_ERROR", 502);
  }
  pluginError("MCP_TRANSPORT_ERROR", 502);
}
async function attachmentFailure(
  response: Response,
  fallback: string,
): Promise<never> {
  const payload = (await response.json().catch(() => null)) as {
    error?: unknown;
  } | null;
  const code = typeof payload?.error === "string" ? payload.error : "";
  const allowed = new Set([
    "attachment_quota_exceeded",
    "archive_quota_exceeded",
    "import_id_conflict",
    "import_limits_changed",
    "session_expired_or_invalidated",
    "sandbox_busy",
    "capacity_busy",
    "prepare_failed_session_invalidated",
    "attachment_hash_mismatch_session_invalidated",
    "attachment_archive_path_denied_session_invalidated",
    "attachment_archive_type_denied_session_invalidated",
    "attachment_archive_file_limit_session_invalidated",
    "attachment_archive_byte_limit_session_invalidated",
    "attachment_xlsx_invalid_or_macros_session_invalidated",
    "attachment_staging_changed_session_invalidated",
    "attachment_directory_changed_session_invalidated",
    "attachment_failed_session_invalidated_do_not_replay",
    // Generators verify image bytes; the session stays usable.
    "attachment_type_unsupported",
  ]);
  pluginError(allowed.has(code) ? code.toUpperCase() : fallback);
}
export class PluginMcp {
  constructor(
    private readonly trustedHosts: TrustedHostsProvider = () =>
      Promise.resolve([]),
  ) {}
  private readonly client = new Client(
    { name: "bubblepilot", version: "1.0.0" },
    { capabilities: {}, jsonSchemaValidator: mcpSchemaValidator },
  );
  private transport?: StreamableHTTPClientTransport;
  private binaryFetch?: typeof fetch;
  private connectionUrl?: string;
  private authHeaders: Record<string, string> = {};
  private capability(protocol: string) {
    return parseTransportCapability(
      this.client.getServerCapabilities()?.experimental?.[protocol],
      {
        mimeTypes: protocol === attachmentProtocol,
        fileTypes: protocol === fileExportProtocol,
      },
    );
  }
  fileExportCapability() {
    return this.capability(fileExportProtocol);
  }
  fileExportVersion() {
    return this.fileExportCapability() ? 1 : null;
  }
  async exportImage(path: string, signal: AbortSignal): Promise<Buffer> {
    if (
      this.fileExportVersion() !== 1 ||
      !this.transport?.sessionId ||
      !this.binaryFetch ||
      !this.connectionUrl
    )
      throw new GeneratedImageError("IMAGE_EXPORT_UNSUPPORTED");
    const url = this.connectionUrl.replace(/\/$/u, "") + "/file-exports";
    const headers = {
      ...this.authHeaders,
      "mcp-session-id": this.transport.sessionId,
    };
    const failure = async (response: Response) => {
      const data = (await response.json().catch(() => null)) as {
        error?: unknown;
      } | null;
      const codes = new Set([
        "image_path_denied",
        "image_not_found",
        "image_not_regular",
        "image_too_large",
        "image_invalid",
        "image_animated",
        "image_pixels_exceeded",
        "image_changed",
        "prepare_sandbox_required",
        "sandbox_busy",
      ]);
      throw new GeneratedImageError(
        typeof data?.error === "string" && codes.has(data.error)
          ? data.error.toUpperCase()
          : "IMAGE_EXPORT_FAILED",
      );
    };
    const ticketResponse = await this.binaryFetch(url + "/tickets", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ path }),
      signal,
    });
    if (!ticketResponse.ok) await failure(ticketResponse);
    const ticket = (await ticketResponse.json()) as { token?: unknown };
    if (
      typeof ticket.token !== "string" ||
      !/^[a-f0-9]{64}$/.test(ticket.token)
    )
      throw new GeneratedImageError("IMAGE_EXPORT_FAILED");
    const response = await this.binaryFetch(url, {
      method: "POST",
      headers: { ...headers, "x-bp-transfer-token": ticket.token },
      signal,
    });
    if (!response.ok) await failure(response);
    const length = Number(response.headers.get("content-length"));
    const expected = response.headers.get("x-content-sha256");
    if (
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > generatedFileLimits.bytes ||
      !expected ||
      !/^[a-f0-9]{64}$/.test(expected)
    ) {
      await response.body?.cancel();
      throw new GeneratedImageError("IMAGE_EXPORT_FAILED");
    }
    const reader = (
      response.body as ReadableStream<Uint8Array> | null
    )?.getReader();
    if (!reader) throw new GeneratedImageError("IMAGE_EXPORT_FAILED");
    const chunks: Uint8Array[] = [];
    let count = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        count += part.value.length;
        if (count > length) throw new GeneratedImageError("IMAGE_TOO_LARGE");
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const bytes = Buffer.concat(chunks);
    if (
      count !== length ||
      createHash("sha256").update(bytes).digest("hex") !== expected
    )
      throw new GeneratedImageError("IMAGE_HASH_MISMATCH");
    signal.throwIfAborted();
    return bytes;
  }
  attachmentVersion() {
    return this.capability(attachmentProtocol) ? 1 : null;
  }
  async transferAttachment(
    input: Record<string, unknown>,
    file: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (
      this.attachmentVersion() !== 1 ||
      !this.transport?.sessionId ||
      !this.binaryFetch ||
      !this.connectionUrl
    )
      pluginError("ATTACHMENT_TRANSFER_UNSUPPORTED");
    const url = this.connectionUrl.replace(/\/$/u, "") + "/attachments";
    const headers = {
      ...this.authHeaders,
      "mcp-session-id": this.transport.sessionId,
    };
    const requestTicket = async () => {
      const response = await this.binaryFetch!(url + "/tickets", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(input),
        signal,
      });
      if (!response.ok)
        await attachmentFailure(response, "ATTACHMENT_TICKET_FAILED");
      return (await response.json()) as {
        token?: string;
        result?: Record<string, unknown>;
      };
    };
    const validate = (result: Record<string, unknown> | undefined) => {
      signal.throwIfAborted();
      if (
        !result ||
        result.status !== "imported" ||
        result.sha256 !== input.sha256 ||
        result.size !== input.size
      )
        pluginError("ATTACHMENT_RESULT_INVALID");
      return result;
    };
    const ticket = await requestTicket();
    if (ticket.result) return validate(ticket.result);
    if (!ticket.token || !/^[a-f0-9]{64}$/u.test(ticket.token))
      pluginError("ATTACHMENT_TICKET_INVALID");
    const source = createReadStream(file, { signal });
    try {
      let response: Response;
      try {
        response = await this.binaryFetch(url, {
          method: "POST",
          headers: {
            ...headers,
            "x-bp-transfer-token": ticket.token,
            "content-length": String(input.size),
            "content-type": "application/octet-stream",
          },
          body: source as unknown as NonNullable<RequestInit["body"]>,
          signal,
        });
      } catch (error) {
        source.destroy();
        signal.throwIfAborted();
        // The upload may have committed before the response was lost. Query
        // the same id once within the original deadline; never replay bytes.
        const status = await requestTicket();
        if (status.result) return validate(status.result);
        throw error;
      }
      if (!response.ok)
        await attachmentFailure(response, "ATTACHMENT_TRANSFER_FAILED");
      const result = (await response.json()) as {
        result?: Record<string, unknown>;
      };
      return validate(result.result);
    } finally {
      source.destroy();
    }
  }
  private callMetrics:
    { responseBytes: number; tooLarge: boolean; abort: () => void } | undefined;
  async connect(connection: Connection, signal?: AbortSignal) {
    const headers: Record<string, string> = {};
    if (connection.auth !== "none") {
      if (!connection.secret) pluginError("SECRET_REQUIRED");
      if (/[\r\n]/.test(connection.secret)) pluginError("INVALID_SECRET");
      if (
        connection.auth === "header" &&
        /^(host|cookie|content-length|connection|origin|mcp-.*)$/i.test(
          connection.header,
        )
      )
        pluginError("INVALID_HEADER");
      headers[
        connection.auth === "bearer" ? "Authorization" : connection.header
      ] =
        connection.auth === "bearer"
          ? `Bearer ${connection.secret}`
          : connection.secret;
    }
    this.authHeaders = headers;
    this.connectionUrl = connection.url;
    this.binaryFetch = safeFetch(
      connection.url,
      connection.allowPrivate,
      this.trustedHosts,
    );
    this.transport = new StreamableHTTPClientTransport(
      new URL(connection.url),
      {
        requestInit: { headers },
        fetch: safeFetch(
          connection.url,
          connection.allowPrivate,
          this.trustedHosts,
          (init) => {
            if (typeof init?.body !== "string") return;
            let method: unknown;
            try {
              method = (JSON.parse(init.body) as { method?: unknown }).method;
            } catch {
              return;
            }
            const metrics = this.callMetrics;
            if (method !== "tools/call" || !metrics) return;
            return (bytes, tooLarge) => {
              metrics.responseBytes = bytes;
              metrics.tooLarge = tooLarge;
              if (tooLarge) metrics.abort();
            };
          },
        ),
      },
    );
    try {
      await this.client.connect(this.transport as Transport, {
        timeout: pluginLimits.timeoutMs,
        signal: signal ?? AbortSignal.timeout(pluginLimits.timeoutMs),
      });
    } catch (error) {
      await this.close();
      mcpFailure(error, signal);
    }
  }
  async discover(
    server: string,
    signal?: AbortSignal,
  ): Promise<ApprovedTool[]> {
    const tools: ApprovedTool[] = [];
    const deadline = Date.now() + pluginLimits.timeoutMs;
    let pages = 0;
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      if (signal?.aborted) pluginError("MCP_CANCELLED");
      if (++pages > pluginLimits.tools || Date.now() >= deadline)
        pluginError("MCP_TIMEOUT", 504);
      const result = await this.client
        .listTools(cursor ? { cursor } : {}, {
          timeout: Math.max(1, deadline - Date.now()),
          ...(signal ? { signal } : {}),
        })
        .catch((error: unknown) => mcpFailure(error, signal));
      if (signal?.aborted) pluginError("MCP_CANCELLED");
      for (const tool of result.tools) {
        if (tool.execution?.taskSupport === "required")
          pluginError("MCP_TASK_REQUIRED");
        if (
          tool.name.length > 256 ||
          (tool.description?.length ?? 0) > 4096 ||
          JSON.stringify(tool).length > pluginLimits.textBytes
        )
          pluginError("TOOL_DEFINITION_TOO_LARGE");
        const definition = {
          name: tool.name,
          description: tool.description ?? tool.name,
          parameters: tool.inputSchema,
        };
        compileMcpSchema(tool.inputSchema);
        if (tool.outputSchema) compileMcpSchema(tool.outputSchema);
        const file = this.capability(fileExportProtocol);
        const attachment = this.capability(attachmentProtocol);
        // Each capability binds only to its declared anchor tool.
        const anchored = [file, attachment].filter(
          (c) => c?.anchorTool === tool.name,
        );
        const prefixes = new Set(anchored.map((c) => c!.workspacePrefix));
        const kinds = new Set(anchored.map((c) => c!.kind));
        if (prefixes.size > 1 || kinds.size > 1)
          pluginError("TRANSPORT_CAPABILITY_INVALID");
        const workspacePrefix = [...prefixes][0];
        const declaredKind = [...kinds][0];
        const baseTool: ApprovedTool = {
          ...(file?.anchorTool === tool.name
            ? {
                fileExportVersion: 1 as const,
                transportExportRequiredTools: [...file.requiredTools],
                ...(file.fileTypes
                  ? { exportFileTypes: [...file.fileTypes] }
                  : {}),
              }
            : {}),
          ...(attachment?.anchorTool === tool.name
            ? {
                attachmentTransferVersion: 1 as const,
                transportAttachmentRequiredTools: [...attachment.requiredTools],
                ...(attachment.mimeTypes
                  ? { attachmentMimeTypes: [...attachment.mimeTypes] }
                  : {}),
              }
            : {}),
          ...(declaredKind ? { transportKind: declaredKind } : {}),
          ...(workspacePrefix && workspacePrefix !== sandboxWorkspacePrefix
            ? { transportWorkspacePrefix: workspacePrefix }
            : {}),
          // Read-only tools never need ordering, whatever they declare.
          ...(tool._meta?.[orderingMetaKey] === "chat" &&
          tool.annotations?.readOnlyHint !== true
            ? { ordering: "chat" as const }
            : {}),
          ...deriveToolRisk(tool),
          server,
          definition,
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
          hash: "",
        };
        // Transport version extensions are approved separately by workflow binding;
        // toolContractHash pins server, canonical definition/outputSchema, ordering,
        // workspacePrefix, and attachmentMimeTypes while excluding transport version flags.
        baseTool.hash = toolContractHash(baseTool);
        tools.push(baseTool);
        if (tools.length > pluginLimits.tools) pluginError("TOO_MANY_TOOLS");
      }
      cursor = result.nextCursor;
      if (cursor) {
        if (seen.has(cursor)) pluginError("INVALID_PAGINATION");
        seen.add(cursor);
      }
    } while (cursor);
    if (new Set(tools.map((t) => t.definition.name)).size !== tools.length)
      pluginError("DUPLICATE_TOOL");
    return tools;
  }
  async call(
    tool: ApprovedTool,
    args: unknown,
    signal: AbortSignal,
    timeout: number,
  ) {
    if (signal.aborted) pluginError("MCP_CANCELLED");
    validateMcpArguments(tool.definition.parameters, args);
    // Validate against the pinned contract below, not the SDK's last-page cache.
    // Error results need not satisfy a successful outputSchema.
    const controller = new AbortController();
    const metrics = {
      responseBytes: 0,
      tooLarge: false,
      abort: () => controller.abort(),
    };
    this.callMetrics = metrics;
    const result = await this.client
      .request(
        {
          method: "tools/call",
          params: {
            name: tool.definition.name,
            arguments: args as Record<string, unknown>,
          },
        },
        CallToolResultSchema,
        {
          signal: AbortSignal.any([signal, controller.signal]),
          timeout: Math.max(1, timeout),
        },
      )
      .catch((error: unknown) => {
        if (metrics.tooLarge) pluginError("RESPONSE_TOO_LARGE", 502);
        mcpFailure(error, signal);
      });
    if (signal.aborted) pluginError("MCP_CANCELLED");
    if (
      !result.isError &&
      tool.outputSchema &&
      (result.structuredContent === undefined ||
        !compileMcpSchema(tool.outputSchema)(result.structuredContent))
    )
      pluginError("MCP_OUTPUT_INVALID", 502);
    const content = result.content;
    return {
      responseBytes: metrics.responseBytes,
      status: result.isError ? "error" : "success",
      content,
      ...(result.isError
        ? {
            errorCode: pluginResultErrorCode(result.structuredContent),
            ...pluginResultFailureGuidance(result.structuredContent),
          }
        : {}),
      ...(result.structuredContent
        ? { structuredContent: result.structuredContent }
        : {}),
    };
  }
  async close() {
    await boundedClose(async () => this.transport?.terminateSession());
    await boundedClose(() => this.client.close());
  }
}
