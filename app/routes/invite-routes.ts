import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  createInviteBodySchema,
  inviteIdParamsSchema,
  inviteListQuerySchema,
  inviteSettingsUpdateSchema,
  publicInviteClaimBodySchema,
  publicInviteTokenParamsSchema,
} from "../../modules/invites/index.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import { FixedWindowRateLimiter } from "../../modules/reliability/rate-limiter.js";
import { firstHeader, type AppRouteContext } from "./context.js";
import {
  renderInviteLandingHtml,
  renderInviteUnavailableHtml,
} from "./invite-page-renderer.js";

// Fallback 1x1 transparent PNG if static public/invite-og-cover.png is absent (e.g. unit tests).
const FALLBACK_OG_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

function requestBaseUrl(request: {
  headers: Record<string, string | string[] | undefined>;
  protocol: string;
}): string | null {
  const host =
    firstHeader(request.headers["x-forwarded-host"])?.split(",")[0]?.trim() ||
    firstHeader(request.headers.host)?.trim();
  if (!host) return null;
  const proto =
    firstHeader(request.headers["x-forwarded-proto"])?.split(",")[0]?.trim() ||
    request.protocol;
  return `${proto}://${host}`;
}

async function readBrandAssetPng(
  webRoot: string | false | undefined,
  fileName: string,
): Promise<Buffer> {
  const candidates = [
    ...(webRoot && typeof webRoot === "string"
      ? [resolve(webRoot, fileName)]
      : []),
    resolve(process.cwd(), "public", fileName),
    resolve(process.cwd(), "assets/brand", fileName),
  ];
  for (const file of candidates) {
    if (existsSync(file)) {
      return readFile(file);
    }
  }
  return FALLBACK_OG_PNG;
}

export function registerInviteRoutes(ctx: AppRouteContext): void {
  const invites = ctx.options.invites;
  if (!invites) return;

  const publicRateLimiter = new FixedWindowRateLimiter(30, 60_000);

  const enforcePublicRateLimit = (
    request: Parameters<typeof ctx.fingerprint>[0],
  ) => {
    const decision = publicRateLimiter.consume(ctx.fingerprint(request));
    if (!decision.allowed) {
      throw new ApplicationError(
        "RATE_LIMITED",
        "请求过于频繁，请稍后再试。",
        429,
      );
    }
  };

  // ==================== PUBLIC ONBOARDING ROUTES ====================

  ctx.kit.route({
    method: "get",
    url: "/invite/og-cover.png",
    access: "public",
    handler: async (_request, reply) => {
      const bytes = await readBrandAssetPng(
        ctx.options.webRoot,
        "invite-og-cover.png",
      );
      return reply
        .header("content-type", "image/png")
        .header("cache-control", "public, max-age=3600")
        .send(bytes);
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/invite/brand-icon.png",
    access: "public",
    handler: async (_request, reply) => {
      const bytes = await readBrandAssetPng(
        ctx.options.webRoot,
        "bubblepilot-icon.png",
      );
      return reply
        .header("content-type", "image/png")
        .header("cache-control", "public, max-age=86400")
        .send(bytes);
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/invite/:token",
    access: "public",
    schema: { params: publicInviteTokenParamsSchema },
    handler: async (request, reply) => {
      enforcePublicRateLimit(request);
      const resolved = await invites.resolvePublicPage(
        request.params.token,
        requestBaseUrl(request),
      );
      const html = resolved.active
        ? renderInviteLandingHtml(resolved)
        : renderInviteUnavailableHtml(resolved);
      return reply
        .status(resolved.statusCode)
        .header("content-type", "text/html; charset=utf-8")
        .header("cache-control", "no-store")
        .header("x-robots-tag", "noindex, nofollow")
        .send(html);
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/invite/:token/contact.vcf",
    access: "public",
    schema: { params: publicInviteTokenParamsSchema },
    handler: async (request, reply) => {
      enforcePublicRateLimit(request);
      const card = await invites.renderPublicVCard(request.params.token);
      return reply
        .header("content-type", "text/vcard; charset=utf-8")
        .header(
          "content-disposition",
          `attachment; filename="${card.asciiFilename}"; filename*=UTF-8''${encodeURIComponent(card.filename)}`,
        )
        .header("cache-control", "no-store")
        .header("x-robots-tag", "noindex, nofollow")
        .send(card.vcard);
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/public/invites/:token/claim",
    access: "public",
    schema: {
      params: publicInviteTokenParamsSchema,
      body: publicInviteClaimBodySchema,
    },
    handler: async (request) => {
      enforcePublicRateLimit(request);
      return {
        data: await invites.claimPublicInvite(
          request.params.token,
          request.body.name,
        ),
      };
    },
  });

  // ==================== ADMIN MANAGEMENT ROUTES ====================

  ctx.kit.route({
    method: "get",
    url: "/api/v1/invites/settings",
    access: "admin",
    handler: async () => ({
      data: await invites.getSettings(),
    }),
  });

  ctx.kit.route({
    method: "put",
    url: "/api/v1/invites/settings",
    access: "sensitive",
    audit: { action: "invite.settings.update", targetType: "invite-settings" },
    schema: { body: inviteSettingsUpdateSchema },
    handler: async (request) => ({
      data: await invites.saveSettings(request.body),
    }),
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/invites",
    access: "admin",
    schema: { querystring: inviteListQuerySchema },
    handler: async (request) => ({
      data: await invites.listInvites({
        ...(request.query.status ? { status: request.query.status } : {}),
        limit: request.query.limit,
      }),
    }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/invites",
    access: "sensitive",
    audit: { action: "invite.create", targetType: "invite" },
    schema: { body: createInviteBodySchema },
    handler: async (request, reply) =>
      reply.status(201).send({
        data: await invites.createInvite(request.body),
      }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/invites/:inviteId/revoke",
    access: "sensitive",
    audit: { action: "invite.revoke", targetType: "invite" },
    schema: { params: inviteIdParamsSchema },
    handler: async (request) => ({
      data: await invites.revokeInvite(request.params.inviteId),
    }),
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/invites/:inviteId",
    access: "sensitive",
    audit: { action: "invite.delete", targetType: "invite" },
    schema: { params: inviteIdParamsSchema },
    handler: async (request) => ({
      data: await invites.deleteInvite(request.params.inviteId),
    }),
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/invites/:inviteId/retry-welcome",
    access: "sensitive",
    audit: { action: "invite.welcome.retry", targetType: "invite" },
    schema: { params: inviteIdParamsSchema },
    handler: async (request) => ({
      data: await invites.retryWelcomeDelivery(
        request.params.inviteId,
        request.id,
      ),
    }),
  });
}
