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
  pluginDisplayNameSchema,
  pluginError,
  pluginInstanceNameSchema,
  pluginInstanceNoteSchema,
  pluginLimits,
  pluginRuntimeSettingsSchema,
  toolRiskTierSchema,
} from "./plugin-types.js";

const connections = z.record(z.string(), connectionSchema);
const pluginIdParamsSchema = z.object({ id: z.string().uuid() });
const pluginPackageNameParamsSchema = z.object({
  packageName: pluginInstanceNameSchema,
});
const pluginInspectBodySchema = z.object({ directory: z.string() });
const pluginInstallPackageBodySchema = z
  .object({
    directory: z.string(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();
const pluginPackageRollbackBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const pluginPackageUninstallBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
  })
  .strict();
const pluginCreateInstanceBodySchema = z
  .object({
    instanceName: pluginInstanceNameSchema,
    displayName: pluginDisplayNameSchema.optional(),
    instanceNote: pluginInstanceNoteSchema.optional(),
    connections,
    approved: z.array(z.string()),
  })
  .strict();
const pluginConnectionTestBodySchema = z.object({
  connections,
  pluginId: z.string().uuid().optional(),
});
const pluginInstallBodySchema = z
  .object({
    directory: z.string(),
    connections,
    approved: z.array(z.string()),
    expectedVersion: z.number().int().positive().optional(),
    installMode: z.enum(["create", "upgrade"]).optional(),
    targetPluginId: z.string().uuid().optional(),
    instanceName: pluginInstanceNameSchema.optional(),
    displayName: pluginDisplayNameSchema.optional(),
    instanceNote: pluginInstanceNoteSchema.optional(),
  })
  .strict();
const pluginContentQuerySchema = z.object({ file: z.string() });
const pluginUpdateBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    enabled: z.boolean().optional(),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    name: pluginInstanceNameSchema.optional(),
    displayName: pluginDisplayNameSchema.optional(),
    instanceNote: pluginInstanceNoteSchema.optional(),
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
    adoptPackageRevision: z.boolean().optional(),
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
    method: "get",
    url: "/api/v1/plugins/packages",
    access: "admin",
    handler: async () => ({
      data: await service.listPackages(),
    }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins/packages/:packageName",
    access: "admin",
    schema: { params: pluginPackageNameParamsSchema },
    handler: async (r) => ({
      data: await service.packageDetail(r.params.packageName),
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/plugins/packages/:packageName/instances",
    access: "sensitive",
    audit: { action: "plugin.install", targetType: "plugin" },
    schema: {
      params: pluginPackageNameParamsSchema,
      body: pluginCreateInstanceBodySchema,
    },
    handler: async (r) => ({
      data: await service.createInstanceFromPackage(r.params.packageName, {
        instanceName: r.body.instanceName,
        ...(r.body.displayName !== undefined
          ? { displayName: r.body.displayName }
          : {}),
        ...(r.body.instanceNote !== undefined
          ? { instanceNote: r.body.instanceNote }
          : {}),
        connections: r.body.connections,
        approved: r.body.approved,
      }),
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/plugins/packages/:packageName/rollback",
    access: "sensitive",
    audit: { action: "plugin.package.rollback", targetType: "plugin-package" },
    schema: {
      params: pluginPackageNameParamsSchema,
      body: pluginPackageRollbackBodySchema,
    },
    handler: async (r) => ({
      data: await service.rollbackPackage(
        r.params.packageName,
        r.body.expectedVersion,
        r.body.hash,
      ),
    }),
  });
  kit.route({
    method: "delete",
    url: "/api/v1/plugins/packages/:packageName",
    access: "sensitive",
    audit: { action: "plugin.package.uninstall", targetType: "plugin-package" },
    schema: {
      params: pluginPackageNameParamsSchema,
      body: pluginPackageUninstallBodySchema,
    },
    handler: async (r) => {
      await service.removePackage(r.params.packageName, r.body.expectedVersion);
      return { data: { deleted: true } };
    },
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
      const [existingPackage, matchingInstances] = await Promise.all([
        service.existingPackageSummary(pkg.name),
        service.listByPackageName(pkg.name),
      ]);
      return {
        data: {
          ...pkg,
          files: undefined,
          skills: pkg.skills.map((s) => ({ ...s, body: pkg.files[s.file] })),
          existingPackage,
          matchingInstances,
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
    url: "/api/v1/plugins/imports/:id/install-package",
    access: "sensitive",
    audit: { action: "plugin.package.install", targetType: "plugin-package" },
    schema: {
      params: pluginIdParamsSchema,
      body: pluginInstallPackageBodySchema,
    },
    handler: async (r) => ({
      data: await service.installPackage(
        r.params.id,
        r.body.directory,
        r.body.expectedVersion,
      ),
    }),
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
        {
          ...(r.body.installMode !== undefined
            ? { installMode: r.body.installMode }
            : {}),
          ...(r.body.targetPluginId !== undefined
            ? { targetPluginId: r.body.targetPluginId }
            : {}),
          ...(r.body.instanceName !== undefined
            ? { instanceName: r.body.instanceName }
            : {}),
          ...(r.body.displayName !== undefined
            ? { displayName: r.body.displayName }
            : {}),
          ...(r.body.instanceNote !== undefined
            ? { instanceNote: r.body.instanceNote }
            : {}),
        },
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
        ...(r.body.name !== undefined ? { name: r.body.name } : {}),
        ...(r.body.displayName !== undefined
          ? { displayName: r.body.displayName }
          : {}),
        ...(r.body.instanceNote !== undefined
          ? { instanceNote: r.body.instanceNote }
          : {}),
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
        r.body.adoptPackageRevision,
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
