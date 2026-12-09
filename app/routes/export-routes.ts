import { z } from "zod";

import {
  dataExportConfirmSchema,
  dataExportScopeSchema,
  type DataExportMutationResult,
  type DataExportReadResult,
} from "../../modules/export/export-types.js";
import { ApplicationError } from "../../modules/shared/errors.js";
import { cursorPage, decodeCursor } from "../../modules/shared/pagination.js";
import {
  pageQuerySchema,
  requireExportOwner,
  type AppRouteContext,
} from "./context.js";

const dataExportParametersSchema = z.object({ exportId: z.string().uuid() });

function dataExportMutationValue(
  result: DataExportMutationResult,
): DataExportMutationResult & { status: "ok" } {
  if (result.status === "ok") return result;
  if (result.status === "not-found") {
    throw new ApplicationError(
      "DATA_EXPORT_NOT_FOUND",
      "The data export does not exist or is unavailable.",
      404,
    );
  }
  if (result.status === "expired") {
    throw new ApplicationError(
      "DATA_EXPORT_EXPIRED",
      "The data export has expired; create a new preview.",
      410,
    );
  }
  throw new ApplicationError("DATA_EXPORT_CONFLICT", result.reason, 409);
}

function dataExportReadValue(
  result: DataExportReadResult,
): Extract<DataExportReadResult, { status: "ok" }> {
  if (result.status === "ok") return result;
  if (result.status === "expired") {
    throw new ApplicationError(
      "DATA_EXPORT_EXPIRED",
      "The data export has expired; create a new preview.",
      410,
    );
  }
  if (result.status === "not-ready") {
    throw new ApplicationError(
      "DATA_EXPORT_NOT_READY",
      "The data export must be confirmed before download.",
      409,
    );
  }
  if (result.status === "conflict") {
    throw new ApplicationError(
      "DATA_EXPORT_SNAPSHOT_CONFLICT",
      "The export snapshot changed; create a new preview.",
      409,
    );
  }
  throw new ApplicationError(
    "DATA_EXPORT_NOT_FOUND",
    "The data export does not exist or is unavailable.",
    404,
  );
}

export function registerExportRoutes(ctx: AppRouteContext): void {
  if (ctx.options.dataExport === undefined) return;
  const dataExport = ctx.options.dataExport.service;

  ctx.kit.route({
    method: "get",
    url: "/api/v1/exports",
    access: "admin",
    schema: { querystring: pageQuerySchema },
    handler: async (request) => {
      const query = pageQuerySchema.parse(request.query);
      const jobs = await dataExport.list(
        requireExportOwner(ctx.principals, request),
        {
          limit: query.limit + 1,
          cursor: decodeCursor(query.cursor),
        },
      );
      return cursorPage(jobs, query.limit, (job) => ({
        timestamp: job.createdAt,
        id: job.id,
      }));
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/exports/preview",
    access: "admin",
    audit: { action: "data.export.preview", targetType: "data-export" },
    schema: { body: dataExportScopeSchema },
    handler: async (request, reply) => {
      const scope = dataExportScopeSchema.parse(request.body);
      const result = await dataExport.preview(
        requireExportOwner(ctx.principals, request),
        scope,
      );
      if (result.status === "scope-unavailable") {
        throw new ApplicationError(
          "DATA_EXPORT_SCOPE_UNAVAILABLE",
          "The selected chat does not exist or is unavailable.",
          404,
        );
      }
      if (result.status === "too-large") {
        throw new ApplicationError(
          "DATA_EXPORT_SCOPE_TOO_LARGE",
          "Narrow the export range before retrying.",
          422,
        );
      }
      return reply.status(201).send({ data: result.value });
    },
  });

  ctx.kit.route({
    method: "post",
    url: "/api/v1/exports/:exportId/confirm",
    access: "sensitive",
    audit: { action: "data.export.create", targetType: "data-export" },
    schema: {
      params: dataExportParametersSchema,
      body: dataExportConfirmSchema,
    },
    handler: async (request) => {
      const parameters = dataExportParametersSchema.parse(request.params);
      const body = dataExportConfirmSchema.parse(request.body);
      const result = dataExportMutationValue(
        await dataExport.confirm(
          parameters.exportId,
          requireExportOwner(ctx.principals, request),
          body.expectedRecordCount,
          new Date(body.expectedSnapshotAt),
        ),
      );
      return { data: result.value };
    },
  });

  ctx.kit.route({
    method: "get",
    url: "/api/v1/exports/:exportId/download",
    access: "sensitive",
    audit: { action: "data.export.download", targetType: "data-export" },
    schema: { params: dataExportParametersSchema },
    handler: async (request, reply) => {
      const parameters = dataExportParametersSchema.parse(request.params);
      const result = dataExportReadValue(
        await dataExport.read(
          parameters.exportId,
          requireExportOwner(ctx.principals, request),
        ),
      );
      return reply
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header(
          "content-disposition",
          `attachment; filename="bubblepilot-export-${parameters.exportId}.jsonl"`,
        )
        .type("application/x-ndjson; charset=utf-8")
        .send(dataExport.render(result));
    },
  });

  ctx.kit.route({
    method: "delete",
    url: "/api/v1/exports/:exportId",
    access: "sensitive",
    audit: { action: "data.export.cancel", targetType: "data-export" },
    schema: { params: dataExportParametersSchema },
    handler: async (request) => {
      const parameters = dataExportParametersSchema.parse(request.params);
      const result = dataExportMutationValue(
        await dataExport.revoke(
          parameters.exportId,
          requireExportOwner(ctx.principals, request),
        ),
      );
      return { data: result.value };
    },
  });
}
