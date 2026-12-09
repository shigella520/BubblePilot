import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { ArchiveRepository } from "../../modules/archive/archive-repository.js";
import type {
  AdminPrincipal,
  AdminSessionView,
  AuditOutcome,
} from "../../modules/auth/auth-types.js";
import type { MessageReconciler } from "../../modules/integrations/bluebubbles/message-reconciler.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import type { HttpRouteKit } from "../../modules/shared/http-route.js";
import type { ApplicationOptions } from "../application.js";
import type { AppConfig } from "../config.js";

export const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).optional(),
});

export const chatParametersSchema = z.object({
  chatId: z.string().uuid(),
});

export const workflowParametersSchema = z.object({
  workflowId: z.string().uuid(),
});

export const workflowVersionParametersSchema = workflowParametersSchema.extend({
  version: z.coerce.number().int().positive(),
});

export const executionParametersSchema = z.object({
  executionId: z.string().uuid(),
});

export const expectedVersionQuerySchema = z.object({
  expectedVersion: z.coerce.number().int().positive(),
});

export const adminSessionCookieName = "bubblepilot_session";

export function firstHeader(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (cookieHeader === undefined) {
    return undefined;
  }
  for (const item of cookieHeader.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0 || item.slice(0, separator).trim() !== name) {
      continue;
    }
    const value = item.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function secureSessionCookie(
  config: AppConfig,
  request: FastifyRequest,
): boolean {
  if (config.sessionCookieSecure !== "auto") {
    return config.sessionCookieSecure === "true";
  }
  const forwardedProtocol = firstHeader(request.headers["x-forwarded-proto"])
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  return forwardedProtocol === "https" || request.protocol === "https";
}

export function sessionCookie(
  config: AppConfig,
  request: FastifyRequest,
  token: string,
): string {
  const secure = secureSessionCookie(config, request) ? "; Secure" : "";
  return `${adminSessionCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${config.adminSessionTtlSeconds}${secure}`;
}

export function expiredSessionCookie(
  config: AppConfig,
  request: FastifyRequest,
): string {
  const secure = secureSessionCookie(config, request) ? "; Secure" : "";
  return `${adminSessionCookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

export interface AppRouteContext {
  readonly kit: HttpRouteKit;
  readonly config: AppConfig;
  readonly repository: ArchiveRepository;
  readonly options: ApplicationOptions;
  readonly principals: WeakMap<FastifyRequest, AdminPrincipal>;
  readonly sessionViews: WeakMap<FastifyRequest, AdminSessionView>;
  readonly messageReconciler: MessageReconciler | undefined;
  audit(
    request: FastifyRequest,
    action: string,
    targetType: string,
    targetId: string | null,
    outcome: AuditOutcome,
    principal?: AdminPrincipal | null,
    metadata?: Readonly<Record<string, string | number | boolean | null>>,
  ): Promise<void>;
  recheckSensitive(
    request: FastifyRequest,
    action: string,
    targetType: string,
  ): Promise<void>;
  enforceAdminRateLimit(request: FastifyRequest): void;
  fingerprint(request: FastifyRequest): string;
}

export function requireExportOwner(
  principals: WeakMap<FastifyRequest, AdminPrincipal>,
  request: FastifyRequest,
) {
  const principal = principals.get(request);
  if (principal?.kind === "session") {
    return {
      actorType: "session" as const,
      actorSessionId: principal.sessionId,
    };
  }
  if (principal?.kind === "api-token") {
    return { actorType: "api-token" as const, actorSessionId: null };
  }
  throw new ApplicationError(
    "UNAUTHORIZED",
    "An authenticated admin session is required.",
    401,
  );
}
