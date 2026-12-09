import type {
  AgentGeneratedImageCapability,
  AgentGeneratedImageSession,
  AgentPluginSession,
} from "../ai/agent-capabilities.js";
import type { PluginSession } from "../plugins/plugin-session.js";
import {
  GeneratedImageSession,
  replyAttachmentGuidance,
} from "./image-session.js";
import type { GeneratedImageStore } from "./image-store.js";

export function createGeneratedImageAgentCapability(
  store: GeneratedImageStore,
): AgentGeneratedImageCapability {
  return {
    create(input, plugins: AgentPluginSession): AgentGeneratedImageSession {
      const session = new GeneratedImageSession(
        input,
        plugins.raw as PluginSession,
        store,
      );
      return {
        guidance: replyAttachmentGuidance(session.boundTargets()),
        register: (registry) => session.register(registry),
        selection: () => session.selection(),
        validate: () => session.validate(),
        close: (success) => session.close(success),
      };
    },
  };
}
