import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { HttpRouteKit } from "../shared/http-route.js";
import type { PluginService } from "./plugin-service.js";
import {
  connectionSchema,
  importSchema,
  pluginError,
  pluginLimits,
  pluginRuntimeSettingsSchema,
} from "./plugin-types.js";

const connections = z.record(z.string(), connectionSchema);

export function registerPluginRoutes(
  kit: HttpRouteKit,
  service: PluginService,
) {
  const id = (r: FastifyRequest) =>
    z.object({ id: z.string().uuid() }).parse(r.params).id;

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
    handler: async (r) => ({
      data: await service.updateRuntimeSettings(
        pluginRuntimeSettingsSchema.parse(r.body),
      ),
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
    handler: async (r) => ({
      data: await service.importView(id(r)),
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/plugins/imports/:id/inspect",
    access: "admin",
    handler: async (r) => {
      const { directory } = z.object({ directory: z.string() }).parse(r.body);
      const pkg = await service.inspect(id(r), directory);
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
    handler: async (r) => {
      const b = z
        .object({ connections, pluginId: z.string().uuid().optional() })
        .parse(r.body);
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
    handler: async (r) => {
      const b = z
        .object({
          directory: z.string(),
          connections,
          approved: z.array(z.string()),
          expectedVersion: z.number().int().positive().optional(),
        })
        .parse(r.body);
      return {
        data: await service.install(
          id(r),
          b.directory,
          b.connections,
          b.approved,
          b.expectedVersion,
        ),
      };
    },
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
    handler: async (r) => ({
      data: await service.detail(id(r)),
    }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/plugins/:id/content",
    access: "admin",
    handler: async (r) => {
      const q = z.object({ file: z.string() }).parse(r.query);
      const p = await service.get(id(r));
      if (
        !p.package.skills.some(
          (s) => s.file === q.file || s.references.includes(q.file),
        )
      )
        pluginError("REFERENCE_UNAVAILABLE", 404);
      return { data: { text: p.package.files[q.file] } };
    },
  });
  kit.route({
    method: "put",
    url: "/api/v1/plugins/:id",
    access: "sensitive",
    audit: { action: "plugin.update", targetType: "plugin" },
    handler: async (r) => {
      const b = z
        .object({
          expectedVersion: z.number().int().positive(),
          enabled: z.boolean().optional(),
          revision: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
        })
        .strict()
        .parse(r.body);
      return {
        data: await service.mutate(id(r), b.expectedVersion, {
          ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
          ...(b.revision ? { revision: b.revision } : {}),
        }),
      };
    },
  });
  kit.route({
    method: "put",
    url: "/api/v1/plugins/:id/config",
    access: "sensitive",
    audit: { action: "plugin.configure", targetType: "plugin" },
    handler: async (r) => {
      const b = z
        .object({
          expectedVersion: z.number().int().positive(),
          connections,
          approved: z.array(z.string()),
          disabledSkills: z.array(z.string()),
          disabledTools: z.array(z.string()),
          autoSyncTools: z.boolean().optional(),
          // `server/tool` -> "chat" (wait for earlier requests) or "none".
          toolOrdering: z
            .record(z.string(), z.enum(["chat", "none"]))
            .optional(),
        })
        .strict()
        .parse(r.body);
      return {
        data: await service.configure(
          id(r),
          b.expectedVersion,
          b.connections,
          b.approved,
          b.disabledSkills,
          b.disabledTools,
          b.autoSyncTools,
          b.toolOrdering,
        ),
      };
    },
  });
  kit.route({
    method: "delete",
    url: "/api/v1/plugins/:id",
    access: "sensitive",
    audit: { action: "plugin.uninstall", targetType: "plugin" },
    handler: async (r) => {
      await service.remove(
        id(r),
        z.object({ expectedVersion: z.number().int().positive() }).parse(r.body)
          .expectedVersion,
      );
      return { data: { deleted: true } };
    },
  });
}
