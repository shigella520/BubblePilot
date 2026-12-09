import type {
  AgentAttachmentCapability,
  AgentAttachmentSession,
  AgentPluginSession,
} from "../ai/agent-capabilities.js";
import type { PluginSession } from "../plugins/plugin-session.js";
import {
  attachmentCatalogueGuidance,
  initialAttachmentCatalogue,
} from "./attachment-catalogue.js";
import type { AttachmentService } from "./attachment-service.js";
import { attachmentGuidanceFor } from "./attachment-session.js";

export function createAttachmentAgentCapability(
  service?: Pick<AttachmentService, "create">,
): AgentAttachmentCapability {
  return {
    catalogueGuidance: attachmentCatalogueGuidance,
    canCreateSession: service !== undefined,
    initialCatalogue: (context, remainingBytes) =>
      initialAttachmentCatalogue(context, remainingBytes),
    async create(
      input,
      plugins: AgentPluginSession,
    ): Promise<AgentAttachmentSession> {
      if (!service) throw new Error("Attachments unavailable");
      const session = await service.create(input, plugins.raw as PluginSession);
      return {
        guidance: attachmentGuidanceFor(session.targetNames()),
        register: (registry) => session.register(registry),
        stageCatalogue: () => session.stageCatalogue(),
        initialCatalogue: (remainingBytes) =>
          session.initialCatalogue(remainingBytes),
        validate: () => session.validate(),
        close: () => session.close(),
      };
    },
  };
}
