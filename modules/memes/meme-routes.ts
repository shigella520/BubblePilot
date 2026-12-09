import multipart from "@fastify/multipart";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { ApplicationError } from "../shared/errors.js";
import type { HttpRouteKit } from "../shared/http-route.js";
import {
  collectionSchema,
  memeBatchSchema,
  memeFilterSchema,
} from "./meme-collection-types.js";
import type { MemeDeliveryService } from "./meme-delivery-service.js";
import type { MemeService } from "./meme-service.js";
import { memeEditSchema, memeLimits, memeSortSchema } from "./meme-types.js";

const uuidParamsSchema = z.object({ id: z.string().uuid() });
const expectedVersionBodySchema = z.object({
  expectedVersion: z.number().int().positive(),
});
const collectionEditBodySchema = collectionSchema.extend({
  expectedVersion: z.number().int().positive(),
});
const memeListQuerySchema = z.object({
  collection: memeFilterSchema.shape.collection,
  query: z.string().max(200).optional(),
  enabled: z.enum(["true", "false"]).optional(),
  status: z.enum(["pending", "processing", "succeeded", "failed"]).optional(),
  sort: memeSortSchema.default("newest"),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});
const memeSummaryGenerateBodySchema = z.object({
  expectedVersion: z.number().int().positive(),
  candidate: z.boolean().default(true),
});
const memeDeliveriesQuerySchema = z.object({
  executionId: z.string().uuid().optional(),
});

const uuidParam = (request: FastifyRequest) =>
  uuidParamsSchema.parse(request.params).id;

export function registerMemeRoutes(kit: HttpRouteKit, service: MemeService) {
  kit.app.register(multipart, {
    limits: { fileSize: memeLimits.fileBytes, files: 1, fields: 4, parts: 5 },
  });
  const conflict = () =>
    new ApplicationError(
      "MEME_CONFLICT",
      "素材已更新或不存在，请刷新后重试。",
      409,
    );
  const asset = async (request: FastifyRequest) => {
    const item = await service.repository.get(uuidParam(request));
    if (!item)
      throw new ApplicationError("MEME_NOT_FOUND", "素材不存在。", 404);
    return item;
  };
  const view = (item: Awaited<ReturnType<typeof asset>>) => {
    const { storageKey: _key, ...rest } = item;
    void _key;
    return rest;
  };

  kit.route({
    method: "get",
    url: "/api/v1/meme-collections",
    access: "admin",
    handler: async () => ({
      data: await service.repository.listCollections(),
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/meme-collections",
    access: "admin",
    audit: { action: "meme.collection.create", targetType: "meme-collection" },
    schema: { body: collectionSchema },
    handler: async (request) => ({
      data: await service.repository.createCollection(
        collectionSchema.parse(request.body),
      ),
    }),
  });
  kit.route({
    method: "put",
    url: "/api/v1/meme-collections/:id",
    access: "admin",
    audit: { action: "meme.collection.update", targetType: "meme-collection" },
    schema: { params: uuidParamsSchema, body: collectionEditBodySchema },
    handler: async (request) => {
      const updated = await service.repository.editCollection(
        uuidParam(request),
        collectionEditBodySchema.parse(request.body),
      );
      if (!updated) throw conflict();
      return { data: updated };
    },
  });
  kit.route({
    method: "delete",
    url: "/api/v1/meme-collections/:id",
    access: "admin",
    audit: { action: "meme.collection.delete", targetType: "meme-collection" },
    schema: { params: uuidParamsSchema, body: expectedVersionBodySchema },
    handler: async (request) => {
      const { expectedVersion } = expectedVersionBodySchema.parse(request.body);
      if (
        !(await service.repository.removeCollection(
          uuidParam(request),
          expectedVersion,
        ))
      )
        throw conflict();
      return { data: { deleted: true } };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/memes/selection",
    access: "admin",
    schema: { body: memeFilterSchema },
    handler: async (request) => ({
      data: {
        items: await service.repository.selection(
          memeFilterSchema.parse(request.body),
        ),
      },
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/memes/batch",
    access: "admin",
    audit: { action: "meme.batch", targetType: "meme" },
    schema: { body: memeBatchSchema },
    handler: async (request) => ({
      data: {
        items: await service.repository.batch(
          memeBatchSchema.parse(request.body),
        ),
      },
    }),
  });
  kit.route({
    method: "get",
    url: "/api/v1/memes",
    access: "admin",
    schema: { querystring: memeListQuerySchema },
    handler: async (request) => {
      const input = memeListQuerySchema.parse(request.query);
      const page = await service.repository.list({
        ...input,
        ...(input.enabled === undefined
          ? {}
          : { enabled: input.enabled === "true" }),
      } as Parameters<typeof service.repository.list>[0]);
      return { data: { ...page, items: page.items.map(view) } };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/memes",
    access: "admin",
    audit: { action: "meme.upload", targetType: "meme" },
    handler: async (request) => {
      const fields: Record<string, string> = {};
      let bytes: Buffer | undefined;
      for await (const part of request.parts()) {
        if (part.type === "file") bytes = await part.toBuffer();
        else fields[part.fieldname] = String(part.value);
      }
      if (!bytes)
        throw new ApplicationError("MEME_FILE_REQUIRED", "请选择图片。", 400);
      let tags: unknown = [];
      try {
        tags = JSON.parse(fields.tags ?? "[]");
      } catch {
        throw new ApplicationError("MEME_TAGS_INVALID", "标签格式无效。", 400);
      }
      const result = await service.upload(bytes, {
        collectionId: fields.collectionId ? fields.collectionId : null,
        name: fields.name,
        description: fields.description ?? "",
        tags,
      });
      return { data: { ...result, asset: view(result.asset) } };
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/memes/:id",
    access: "admin",
    schema: { params: uuidParamsSchema },
    handler: async (request) => ({
      data: view(await asset(request)),
    }),
  });
  kit.route({
    method: "put",
    url: "/api/v1/memes/:id",
    access: "admin",
    audit: { action: "meme.update", targetType: "meme" },
    schema: { params: uuidParamsSchema, body: memeEditSchema },
    handler: async (request) => {
      const updated = await service.repository.edit(
        uuidParam(request),
        memeEditSchema.parse(request.body),
      );
      if (!updated) throw conflict();
      return { data: view(updated) };
    },
  });
  kit.route({
    method: "delete",
    url: "/api/v1/memes/:id",
    access: "admin",
    audit: { action: "meme.delete", targetType: "meme" },
    schema: { params: uuidParamsSchema, body: expectedVersionBodySchema },
    handler: async (request) => {
      const input = expectedVersionBodySchema.parse(request.body);
      if (
        !(await service.repository.remove(
          uuidParam(request),
          input.expectedVersion,
        ))
      )
        throw conflict();
      return { data: { deleted: true } };
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/memes/:id/thumbnail",
    access: "admin",
    schema: { params: uuidParamsSchema },
    handler: async (request, reply) => {
      const item = await asset(request);
      return reply
        .header("Cache-Control", "private, no-store")
        .type("image/png")
        .send(await service.files.read(item.storageKey, true));
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/memes/:id/file",
    access: "admin",
    schema: { params: uuidParamsSchema },
    handler: async (request, reply) => {
      const item = await asset(request);
      return reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .type(item.mimeType)
        .send(await service.files.read(item.storageKey));
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/memes/:id/summary",
    access: "admin",
    audit: { action: "meme.summary.generate", targetType: "meme" },
    schema: { params: uuidParamsSchema, body: memeSummaryGenerateBodySchema },
    handler: async (request) => {
      const input = memeSummaryGenerateBodySchema.parse(request.body);
      if (
        !(await service.repository.enqueue(
          uuidParam(request),
          input.expectedVersion,
          input.candidate,
        ))
      )
        throw conflict();
      return { data: view(await asset(request)) };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/memes/:id/summary/adopt",
    access: "admin",
    audit: { action: "meme.summary.adopt", targetType: "meme" },
    schema: { params: uuidParamsSchema, body: expectedVersionBodySchema },
    handler: async (request) => {
      const input = expectedVersionBodySchema.parse(request.body);
      const updated = await service.repository.adopt(
        uuidParam(request),
        input.expectedVersion,
      );
      if (!updated) throw conflict();
      return { data: view(updated) };
    },
  });
}

export function registerMemeDeliveryRoutes(
  kit: HttpRouteKit,
  deliveries: MemeDeliveryService,
) {
  kit.route({
    method: "get",
    url: "/api/v1/meme-deliveries",
    access: "admin",
    schema: { querystring: memeDeliveriesQuerySchema },
    handler: async (request) => {
      const input = memeDeliveriesQuerySchema.parse(request.query);
      return { data: await deliveries.list(input.executionId) };
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/meme-deliveries/:id/thumbnail",
    access: "admin",
    schema: { params: uuidParamsSchema },
    handler: async (request, reply) => {
      const bytes = await deliveries.thumbnail(uuidParam(request));
      if (!bytes)
        throw new ApplicationError(
          "MEME_PREVIEW_UNAVAILABLE",
          "表情预览已不可用。",
          404,
        );
      return reply
        .header("Cache-Control", "private, no-store")
        .type("image/png")
        .send(bytes);
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/meme-deliveries/:id/retry",
    access: "sensitive",
    audit: { action: "meme.delivery.retry", targetType: "outbound-delivery" },
    schema: { params: uuidParamsSchema },
    handler: async (request) => {
      const result = await deliveries.retry(uuidParam(request), request.id);
      if (!result)
        throw new ApplicationError(
          "MEME_DELIVERY_CONFLICT",
          "图片不可重试，请刷新状态。",
          409,
        );
      return { data: result };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/meme-deliveries/:id/close",
    access: "sensitive",
    audit: { action: "meme.delivery.close", targetType: "outbound-delivery" },
    schema: { params: uuidParamsSchema },
    handler: async (request) => {
      if (!(await deliveries.close(uuidParam(request))))
        throw new ApplicationError(
          "MEME_DELIVERY_CONFLICT",
          "图片无需关闭，请刷新状态。",
          409,
        );
      return { data: { closed: true } };
    },
  });
}
