import { z } from "zod";
import { ApplicationError } from "../shared/errors.js";
import type { HttpRouteKit } from "../shared/http-route.js";
import type { GeneratedImageStore } from "./image-store.js";

const executionParamSchema = z.object({ executionId: z.string().uuid() });
const artifactParamSchema = z.object({
  executionId: z.string().uuid(),
  artifactId: z.string().uuid(),
});

export function registerGeneratedImageRoutes(
  kit: HttpRouteKit,
  images: GeneratedImageStore,
) {
  kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId/generated-images",
    access: "admin",
    schema: { params: executionParamSchema },
    handler: async (request) => {
      const { executionId } = executionParamSchema.parse(request.params);
      return { data: await images.list(executionId) };
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/executions/:executionId/generated-images/:artifactId/content",
    access: "sensitive",
    audit: { action: "generated-image.read", targetType: "execution" },
    schema: { params: artifactParamSchema },
    handler: async (request, reply) => {
      const { executionId, artifactId } = artifactParamSchema.parse(
        request.params,
      );
      const result = await images
        .read(artifactId, executionId)
        .catch(() => null);
      if (!result)
        throw new ApplicationError(
          "GENERATED_IMAGE_UNAVAILABLE",
          "附件已过期或不可用。",
          404,
        );
      return reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header(
          "Content-Disposition",
          `attachment; filename="download.${result.row.file_type === "jpeg" ? "jpg" : result.row.file_type}"; filename*=UTF-8''${encodeURIComponent(result.row.filename)}`,
        )
        .type(result.row.mime_type)
        .send(result.bytes);
    },
  });
}
