import { ApplicationError } from "../../shared/errors.js";
import type { HttpRouteKit } from "../../shared/http-route.js";
import type { BlueBubblesSettingsService } from "./settings-service.js";
import { blueBubblesSettingsUpdateSchema } from "./settings-types.js";

export function registerBlueBubblesSettingsRoutes(
  kit: HttpRouteKit,
  settings: BlueBubblesSettingsService,
) {
  kit.route({
    method: "get",
    url: "/api/v1/integrations/bluebubbles",
    access: "admin",
    handler: async () => ({ data: await settings.view() }),
  });
  kit.route({
    method: "put",
    url: "/api/v1/integrations/bluebubbles",
    access: "sensitive",
    audit: {
      action: "integration.bluebubbles.update",
      targetType: "integration-settings",
    },
    schema: { body: blueBubblesSettingsUpdateSchema },
    handler: async (request) => {
      const body = blueBubblesSettingsUpdateSchema.parse(request.body);
      const result = await settings.update(body);
      if (result.status === "conflict") {
        throw new ApplicationError(
          "BLUEBUBBLES_SETTINGS_CONFLICT",
          "BlueBubbles settings changed; refresh before retrying.",
          409,
        );
      }
      return { data: result.value };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/integrations/bluebubbles/test",
    access: "sensitive",
    audit: {
      action: "integration.bluebubbles.test",
      targetType: "integration-settings",
    },
    handler: async () => ({
      data: await settings.testConnection(),
    }),
  });
}
