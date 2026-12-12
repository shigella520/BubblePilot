import { z } from "zod";

import { ApplicationError } from "../shared/errors.js";
import type { HttpRouteKit } from "../shared/http-route.js";
import {
  asrProviderCreateSchema,
  asrProviderDefaults,
  asrProviderUpdateSchema,
  type AsrProviderMutation,
  type AsrProviderService,
} from "./asr-providers.js";

const parametersSchema = z.object({ providerId: z.string().uuid() });

function mutationResult(result: AsrProviderMutation) {
  switch (result.status) {
    case "ok":
      return { data: result.value };
    case "not-found":
      throw new ApplicationError(
        "ASR_PROVIDER_NOT_FOUND",
        "Speech recognition provider not found.",
        404,
      );
    case "conflict":
      throw new ApplicationError(
        "ASR_PROVIDER_CONFLICT",
        "Speech recognition provider changed; refresh before retrying.",
        409,
      );
    case "duplicate-name":
      throw new ApplicationError(
        "ASR_PROVIDER_NAME_TAKEN",
        "A speech recognition provider with this name already exists.",
        409,
      );
    case "in-use":
      throw new ApplicationError(
        "ASR_PROVIDER_IN_USE",
        "The speech recognition provider is selected by a workflow.",
        409,
      );
  }
}

export function registerAsrProviderRoutes(
  kit: HttpRouteKit,
  providers: AsrProviderService,
) {
  kit.route({
    method: "get",
    url: "/api/v1/asr/providers",
    access: "admin",
    handler: async () => ({
      data: await providers.list(),
      defaults: asrProviderDefaults,
    }),
  });
  kit.route({
    method: "post",
    url: "/api/v1/asr/providers",
    access: "sensitive",
    audit: { action: "asr.provider.create", targetType: "asr-provider" },
    schema: { body: asrProviderCreateSchema },
    handler: async (request) =>
      mutationResult(
        await providers.create(asrProviderCreateSchema.parse(request.body)),
      ),
  });
  kit.route({
    method: "put",
    url: "/api/v1/asr/providers/:providerId",
    access: "sensitive",
    audit: { action: "asr.provider.update", targetType: "asr-provider" },
    schema: { params: parametersSchema, body: asrProviderUpdateSchema },
    handler: async (request) => {
      const { providerId } = parametersSchema.parse(request.params);
      return mutationResult(
        await providers.update(
          providerId,
          asrProviderUpdateSchema.parse(request.body),
        ),
      );
    },
  });
  kit.route({
    method: "delete",
    url: "/api/v1/asr/providers/:providerId",
    access: "sensitive",
    audit: { action: "asr.provider.delete", targetType: "asr-provider" },
    schema: { params: parametersSchema },
    handler: async (request) => {
      const { providerId } = parametersSchema.parse(request.params);
      const result = await providers.remove(providerId);
      if (result.status === "not-found")
        mutationResult({ status: "not-found" });
      if (result.status === "in-use") mutationResult({ status: "in-use" });
      return { data: { deleted: true } };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/asr/providers/:providerId/test",
    access: "sensitive",
    audit: { action: "asr.provider.test", targetType: "asr-provider" },
    schema: { params: parametersSchema },
    handler: async (request) => {
      const { providerId } = parametersSchema.parse(request.params);
      const result = await providers.test(providerId);
      if (result === null) mutationResult({ status: "not-found" });
      return { data: result };
    },
  });
}
