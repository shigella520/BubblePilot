import { z } from "zod";
import type { HttpRouteKit } from "../shared/http-route.js";
import type { PluginService } from "./plugin-service.js";
import {
  pluginAuthorizationQuerySchema,
  pluginAuthorizationUpsertSchema,
} from "./plugin-authorization.js";
import {
  connectionSchema,
  importSchema,
  pluginError,
  pluginLimits,
  pluginRuntimeSettingsSchema,
  toolRiskTierSchema,
} from "./plugin-types.js";

const connections = z.record(z.string(), connectionSchema);
const pluginIdParamsSchema = z.object({ id: z.string().uuid() });
const pluginInspectBodySchema = z.object({ directory: z.string() });
const pluginConnectionTestBodySchema = z.object({
  connections,
  pluginId: z.string().uuid().optional(),
});
const pluginInstallBodySchema = z.object({
  directory: z.string(),
  connections,
  approved: z.array(z.string()),
  expectedVersion: z.number().int().positive().optional(),
});
const pluginContentQuerySchema = z.object({ file: z.string() });
const pluginUpdateBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    enabled: z.boolean().optional(),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
const pluginConfigureBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    connections,
    approved: z.array(z.string()),
    disabledSkills: z.array(z.string()),
    disabledTools: z.array(z.string()),
    autoSyncTools: z.boolean().optional(),
    // `server/tool` -> "chat" (wait for earlier requests) or "none".
    toolOrdering: z.record(z.string(), z.enum(["chat", "none"])).optional(),
    // `server/tool` -> administrator override of tool risk tier.
    toolRiskOverrides: z.record(z.string(), toolRiskTierSchema).optional(),
  })
  .strict();
const pluginUninstallBodySchema = z.object({
  expectedVersion: z.number().int().positive(),
});

export function registerPluginRoutes(
  kit: HttpRouteKit,
  service: PluginService,
) {
  kit.route({
    method: "get",
    url: "/api/v1/settings/plugins",
    access: "admin",
    handler: async () => ({
      data: {
        ...(await service.runtimeSettings()),
        usage: await service.runtimeUsage(),
      },
    }),
  });
  kit.route({
    method: "put",
    url: "/api/v1/settings/plugins",
    access: "sensitive",
    audit: { action: "plugin.settings.update", targetType: "plugin-settings" },
    schema: { body: pluginRuntimeSettingsSchema },
    handler: async (r) => ({
      data: await service.updateRuntimeSettings(r.body),
    }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins",
    access: "admin",
    handler: async () => ({
      data: await service.list(),
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/plugins/imports",
    access: "sensitive",
    audit: { action: "plugin.import", targetType: "plugin" },
    bodyLimit: pluginLimits.archiveBytes,
    handler: async (r) => {
      if (r.isMultipart()) {
        const file = await r.file({
          limits: { fileSize: pluginLimits.archiveBytes, files: 1, fields: 0 },
        });
        if (!file) pluginError("FILE_REQUIRED");
        return {
          data: await service.stage({ type: "zip" }, await file.toBuffer()),
        };
      }
      const body = importSchema.parse(r.body);
      return { data: await service.stage({ type: "git", ...body }) };
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins/imports/:id",
    access: "admin",
    schema: { params: pluginIdParamsSchema },
    handler: async (r) => ({
      data: await service.importView(r.params.id),
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/plugins/imports/:id/inspect",
    access: "admin",
    schema: { params: pluginIdParamsSchema, body: pluginInspectBodySchema },
    handler: async (r) => {
      const pkg = await service.inspect(r.params.id, r.body.directory);
      return {
        data: {
          ...pkg,
          files: undefined,
          skills: pkg.skills.map((s) => ({ ...s, body: pkg.files[s.file] })),
        },
      };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/plugins/connections/test",
    access: "sensitive",
    audit: { action: "plugin.connection.test", targetType: "plugin" },
    schema: { body: pluginConnectionTestBodySchema },
    handler: async (r) => {
      const b = r.body;
      if (b.pluginId) {
        const p = await service.get(b.pluginId);
        for (const [name, c] of Object.entries(b.connections)) {
          const old = p.config.connections[name];
          if (
            c.secret === undefined &&
            old?.url === c.url &&
            old.auth === c.auth &&
            old.header === c.header
          )
            c.secret = old.secret;
        }
      }
      return { data: await service.discover(b.connections) };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/plugins/imports/:id/install",
    access: "sensitive",
    audit: { action: "plugin.install", targetType: "plugin" },
    schema: { params: pluginIdParamsSchema, body: pluginInstallBodySchema },
    handler: async (r) => ({
      data: await service.install(
        r.params.id,
        r.body.directory,
        r.body.connections,
        r.body.approved,
        r.body.expectedVersion,
      ),
    }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins/attachment-targets",
    access: "admin",
    handler: async () => ({ data: await service.attachmentTargets() }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins/image-export-targets",
    access: "admin",
    handler: async () => ({ data: await service.imageExportTargets() }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins/:id",
    access: "admin",
    schema: { params: pluginIdParamsSchema },
    handler: async (r) => ({
      data: await service.detail(r.params.id),
    }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins/:id/content",
    access: "admin",
    schema: {
      params: pluginIdParamsSchema,
      querystring: pluginContentQuerySchema,
    },
    handler: async (r) => {
      const p = await service.get(r.params.id);
      if (
        !p.package.skills.some(
          (s) => s.file === r.query.file || s.references.includes(r.query.file),
        )
      )
        pluginError("REFERENCE_UNAVAILABLE", 404);
      return { data: { text: p.package.files[r.query.file] } };
    },
  });
  kit.route({
    method: "put",
    url: "/api/v1/plugins/:id",
    access: "sensitive",
    audit: { action: "plugin.update", targetType: "plugin" },
    schema: { params: pluginIdParamsSchema, body: pluginUpdateBodySchema },
    handler: async (r) => ({
      data: await service.mutate(r.params.id, r.body.expectedVersion, {
        ...(r.body.enabled !== undefined ? { enabled: r.body.enabled } : {}),
        ...(r.body.revision ? { revision: r.body.revision } : {}),
      }),
    }),
  });
  kit.route({
    method: "put",
    url: "/api/v1/plugins/:id/config",
    access: "sensitive",
    audit: { action: "plugin.configure", targetType: "plugin" },
    schema: { params: pluginIdParamsSchema, body: pluginConfigureBodySchema },
    handler: async (r) => ({
      data: await service.configure(
        r.params.id,
        r.body.expectedVersion,
        r.body.connections,
        r.body.approved,
        r.body.disabledSkills,
        r.body.disabledTools,
        r.body.autoSyncTools,
        r.body.toolOrdering,
        r.body.toolRiskOverrides,
      ),
    }),
  });
  kit.route({
    method: "delete",
    url: "/api/v1/plugins/:id",
    access: "sensitive",
    audit: { action: "plugin.uninstall", targetType: "plugin" },
    schema: { params: pluginIdParamsSchema, body: pluginUninstallBodySchema },
    handler: async (r) => {
      await service.remove(r.params.id, r.body.expectedVersion);
      return { data: { deleted: true } };
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugin-authorizations",
    access: "admin",
    schema: { querystring: pluginAuthorizationQuerySchema },
    handler: async (r) => ({
      data: await service.listAuthorizations(r.query),
    }),
  });
  kit.route({
    method: "put",
    url: "/api/v1/plugin-authorizations",
    access: "sensitive",
    audit: {
      action: "plugin.authorization.upsert",
      targetType: "plugin-authorization",
    },
    schema: { body: pluginAuthorizationUpsertSchema },
    handler: async (r) => ({
      data: await service.upsertAuthorization(r.body),
    }),
  });
  kit.route({
    method: "delete",
    url: "/api/v1/plugin-authorizations/:id",
    access: "sensitive",
    audit: {
      action: "plugin.authorization.delete",
      targetType: "plugin-authorization",
    },
    schema: { params: pluginIdParamsSchema },
    handler: async (r) => {
      await service.deleteAuthorization(r.params.id);
      return { data: { deleted: true } };
    },
  });
}
