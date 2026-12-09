import { beforeAll, describe, expect, it } from "vitest";

import { buildApplication } from "../app/application.js";
import type { AppConfig } from "../app/config.js";
import { AuthService } from "../modules/auth/auth-service.js";
import type {
  BlueBubblesSettingsRecord,
  BlueBubblesSettingsRepository,
} from "../modules/integrations/bluebubbles/settings-repository.js";
import { BlueBubblesSettingsService } from "../modules/integrations/bluebubbles/settings-service.js";
import { hashPassword } from "../modules/shared/security.js";
import { SettingsCipher } from "../modules/shared/settings-cipher.js";
import { InMemoryArchiveRepository } from "./support/in-memory-archive-repository.js";
import { InMemoryAuthRepository } from "./support/in-memory-auth-repository.js";

const loginPassword = "fictional-login-password";
const sensitivePassword = "fictional-sensitive-password";
let loginPasswordHash: string;
let sensitiveOperationPasswordHash: string;

beforeAll(async () => {
  loginPasswordHash = await hashPassword(
    loginPassword,
    Buffer.from("zod-pipeline-salt-1"),
  );
  sensitiveOperationPasswordHash = await hashPassword(
    sensitivePassword,
    Buffer.from("zod-pipeline-salt-2"),
  );
});

function createConfig(): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    databaseUrl: "postgres://fictional:fictional@127.0.0.1:5432/fictional",
    databaseQueryTimeoutMs: 5_000,
    apiAccessToken: "fictional-api-token",
    settingsEncryptionKey: "fictional-settings-encryption-key-32-chars",
    loginPasswordHash,
    sensitiveOperationPasswordHash,
    sessionCookieSecure: "false",
    adminSessionTtlSeconds: 3_600,
    sensitiveOperationTtlSeconds: 300,
    blueBubblesWebhookSecret: "fictional-webhook-secret",
    blueBubblesServerUrl: "https://bluebubbles.example.test",
    blueBubblesAccessToken: "fictional-bb-token",
    blueBubblesSendMethod: "private-api",
    blueBubblesRequestTimeoutMs: 5_000,
    blueBubblesReconcileMode: "off",
    enableWebSearch: false,
    searxngBaseUrl: "http://127.0.0.1:8080",
    searxngEngines: [],
    searxngLanguage: "zh-CN",
    monitoredChatIds: new Set(),
    messageRetentionDays: 90,
    webhookBodyLimitBytes: 1_048_576,
    rateLimitWindowSeconds: 60,
    adminRateLimitMax: 600,
    webhookRateLimitMax: 300,
    workflowMaxConcurrency: 4,
    workflowQueueCapacity: 16,
    workflowQueueWaitMs: 5_000,
    staleRetrySeconds: 300,
    logLevel: "silent",
  };
}

function createBlueBubblesSettings(): BlueBubblesSettingsService {
  const repository: BlueBubblesSettingsRepository = {
    find: () => Promise.resolve<BlueBubblesSettingsRecord | null>(null),
    save: () => Promise.resolve({ status: "conflict" as const }),
    isReady: () => Promise.resolve(true),
    close: () => Promise.resolve(),
  };
  return new BlueBubblesSettingsService(
    repository,
    new SettingsCipher("fictional-settings-key-32-characters"),
    {
      serverUrl: "https://bluebubbles.example.test",
      accessToken: "fictional-token",
      webhookSecret: "f".repeat(32),
      sendMethod: "private-api",
      requestTimeoutMs: 5_000,
      linkPreviewEnabled: true,
      openGraphFallbackEnabled: true,
      openGraphTimeoutMs: 5_000,
    },
  );
}

describe("OpenAPI + Zod schema pipeline (INV-06 / INV-07)", () => {
  it("exposes live OpenAPI 3.1 metadata via @fastify/swagger and transforms Zod schemas", async () => {
    const app = buildApplication(
      createConfig(),
      new InMemoryArchiveRepository(),
      {
        logger: false,
        webRoot: false,
        blueBubbles: { settings: createBlueBubblesSettings() },
      },
    );
    await app.ready();
    try {
      const spec = app.swagger() as {
        openapi?: string;
        paths?: Record<string, { put?: { requestBody?: unknown } }>;
      };
      expect(spec.openapi).toBe("3.1.0");
      expect(spec.paths?.["/health/live"]).toBeDefined();
      expect(spec.paths?.["/api/v1/webhooks/bluebubbles"]).toBeDefined();
      expect(
        spec.paths?.["/api/v1/integrations/bluebubbles"]?.put?.requestBody,
      ).toBeDefined();
    } finally {
      await app.close();
    }
  });

  it("enforces authentication, sensitive grant, and audit before Zod schema validation", async () => {
    const authRepository = new InMemoryAuthRepository();
    const authService = new AuthService(authRepository, {
      loginPasswordHash,
      sensitiveOperationPasswordHash,
      sessionTtlSeconds: 3_600,
      sensitiveOperationTtlSeconds: 300,
    });
    const app = buildApplication(
      createConfig(),
      new InMemoryArchiveRepository(),
      {
        logger: false,
        webRoot: false,
        auth: authService,
        blueBubbles: { settings: createBlueBubblesSettings() },
      },
    );
    await app.ready();
    try {
      // 1. Unauthenticated caller with invalid Zod payload must receive 401 (never 400).
      const unauth = await app.inject({
        method: "PUT",
        url: "/api/v1/integrations/bluebubbles",
        payload: { invalid: true },
      });
      expect(unauth.statusCode).toBe(401);

      // 2. Session without sensitive grant sending invalid Zod payload must receive 403 + denied audit.
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/session",
        payload: { password: loginPassword },
      });
      expect(login.statusCode).toBe(201);
      const cookie = login.headers["set-cookie"];
      const cookieHeader = Array.isArray(cookie) ? cookie[0] : cookie;
      expect(cookieHeader).toBeDefined();

      const noGrant = await app.inject({
        method: "PUT",
        url: "/api/v1/integrations/bluebubbles",
        headers: { cookie: cookieHeader },
        payload: { invalid: true },
      });
      expect(noGrant.statusCode).toBe(403);
      const auditsAfterDeny = await authRepository.listAuditEvents({
        limit: 10,
        cursor: null,
      });
      expect(
        auditsAfterDeny.some(
          (item) =>
            item.action === "integration.bluebubbles.update" &&
            item.outcome === "denied",
        ),
      ).toBe(true);

      // 3. Session with sensitive grant sending invalid Zod payload receives 400 + failed audit.
      const grant = await app.inject({
        method: "POST",
        url: "/api/v1/auth/sensitive",
        headers: { cookie: cookieHeader },
        payload: { password: sensitivePassword },
      });
      expect(grant.statusCode).toBe(200);

      const invalidWithGrant = await app.inject({
        method: "PUT",
        url: "/api/v1/integrations/bluebubbles",
        headers: { cookie: cookieHeader },
        payload: { invalid: true },
      });
      expect(invalidWithGrant.statusCode).toBe(400);
      expect(
        invalidWithGrant.json<{ error?: { code?: string } }>().error?.code,
      ).toBe("INVALID_REQUEST");
      const auditsAfterFail = await authRepository.listAuditEvents({
        limit: 10,
        cursor: null,
      });
      expect(
        auditsAfterFail.some(
          (item) =>
            item.action === "integration.bluebubbles.update" &&
            item.outcome === "failed" &&
            item.metadata?.statusCode === 400,
        ),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });
});
