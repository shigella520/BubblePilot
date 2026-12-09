import { z } from "zod";

import type { AdminPrincipal } from "../../modules/auth/auth-types.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import { cursorPage, decodeCursor } from "../../modules/shared/pagination.js";
import {
  expiredSessionCookie,
  pageQuerySchema,
  sessionCookie,
  type AppRouteContext,
} from "./context.js";

const passwordBodySchema = z.object({
  password: z.string().min(1).max(1_024),
});

export function registerAuthRoutes(ctx: AppRouteContext): void {
  const auth = ctx.options.auth;
  if (auth === undefined) return;

  ctx.kit.route({
    method: "post",
    url: "/api/v1/auth/session",
    access: "public",
    handler: async (request, reply) => {
      ctx.enforceAdminRateLimit(request);
      const body = passwordBodySchema.parse(request.body);
      const result = await auth.login(body.password);
      if (result.status === "invalid-credentials") {
        await ctx.audit(
          request,
          "auth.login",
          "admin-session",
          null,
          "failed",
          null,
          { clientFingerprint: ctx.fingerprint(request) },
        );
        throw new ApplicationError(
          "INVALID_CREDENTIALS",
          "The supplied credentials are invalid.",
          401,
        );
      }
      const principal: AdminPrincipal = {
        kind: "session",
        sessionId: result.sessionId,
      };
      ctx.principals.set(request, principal);
      await ctx.audit(
        request,
        "auth.login",
        "admin-session",
        result.sessionId,
        "succeeded",
        principal,
        { clientFingerprint: ctx.fingerprint(request) },
      );
      return reply
        .header("set-cookie", sessionCookie(ctx.config, request, result.token))
        .status(201)
        .send({ data: result.session });
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/auth/session",
    access: "session",
    handler: (request) => ({ data: ctx.sessionViews.get(request) }),
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/auth/session",
    access: "session",
    handler: async (request, reply) => {
      const principal = ctx.principals.get(request);
      if (principal?.kind === "session") {
        await auth.logout(principal.sessionId);
        await ctx.audit(
          request,
          "auth.logout",
          "admin-session",
          principal.sessionId,
          "succeeded",
          principal,
        );
      }
      return reply
        .header("set-cookie", expiredSessionCookie(ctx.config, request))
        .status(204)
        .send();
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/auth/sensitive",
    access: "session",
    schema: { body: passwordBodySchema },
    handler: async (request) => {
      const body = passwordBodySchema.parse(request.body);
      const principal = ctx.principals.get(request);
      if (principal?.kind !== "session") {
        throw new ApplicationError(
          "UNAUTHORIZED",
          "An authenticated admin session is required.",
          401,
        );
      }
      const result = await auth.verifySensitiveOperation(
        principal.sessionId,
        body.password,
      );
      if (result.status === "invalid-credentials") {
        await ctx.audit(
          request,
          "auth.sensitive.verify",
          "admin-session",
          principal.sessionId,
          "failed",
          principal,
        );
        throw new ApplicationError(
          "INVALID_CREDENTIALS",
          "The supplied credentials are invalid.",
          401,
        );
      }
      await ctx.audit(
        request,
        "auth.sensitive.verify",
        "admin-session",
        principal.sessionId,
        "succeeded",
        principal,
      );
      return { data: result.session };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/audit-events",
    access: "sensitive",
    audit: { action: "audit.events.view", targetType: "audit" },
    schema: { querystring: pageQuerySchema },
    handler: async (request) => {
      const query = pageQuerySchema.parse(request.query);
      const events = await auth.listAuditEvents({
        limit: query.limit + 1,
        cursor: decodeCursor(query.cursor),
      });
      return cursorPage(events, query.limit, (event) => ({
        timestamp: event.occurredAt,
        id: event.id,
      }));
    },
  });
}
