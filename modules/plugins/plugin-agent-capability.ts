import type { AgentPluginCapability, AgentPluginSession } from "../ai/index.js";
import { pluginGuidance } from "./plugin-guidance.js";
import { PluginSession } from "./plugin-session.js";
import type { PluginService } from "./plugin-service.js";

function wrapSession(session: PluginSession): AgentPluginSession {
  return {
    guidance: pluginGuidance,
    raw: session,
    snapshot: () => session.snapshot(),
    catalogue: () => session.catalogue(),
    deriveTransportBindings: () => session.deriveTransportBindings(),
    register: (registry, visual, supportsImageTools) =>
      session.register(registry, visual, supportsImageTools),
    close: () => session.close(),
  };
}

export function createPluginAgentCapability(
  service: PluginService,
): AgentPluginCapability {
  return {
    async create(pluginIds: string[]): Promise<AgentPluginSession> {
      const session = await PluginSession.create(service, pluginIds);
      return wrapSession(session);
    },
    ...(typeof service.resolveAuthorizedPluginsForScope === "function"
      ? {
          async createForScope(scope: {
            workflowId: string;
            providerChatId: string;
          }): Promise<AgentPluginSession | null> {
            const session = await PluginSession.createForScope(
              service,
              scope.workflowId,
              scope.providerChatId,
            );
            return session ? wrapSession(session) : null;
          },
        }
      : {}),
  };
}
