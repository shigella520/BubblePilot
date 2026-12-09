import type {
  AgentPluginCapability,
  AgentPluginSession,
} from "../ai/agent-capabilities.js";
import { pluginGuidance } from "./plugin-guidance.js";
import { PluginSession } from "./plugin-session.js";
import type { PluginService } from "./plugin-service.js";

export function createPluginAgentCapability(
  service: PluginService,
): AgentPluginCapability {
  return {
    async create(pluginIds: string[]): Promise<AgentPluginSession> {
      const session = await PluginSession.create(service, pluginIds);
      return {
        guidance: pluginGuidance,
        raw: session,
        snapshot: () => session.snapshot(),
        catalogue: () => session.catalogue(),
        register: (registry, visual, supportsImageTools) =>
          session.register(registry, visual, supportsImageTools),
        close: () => session.close(),
      };
    },
  };
}
