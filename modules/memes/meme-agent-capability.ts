import type {
  AgentMemeCapability,
  AgentMemeSession,
} from "../ai/agent-capabilities.js";
import { memeDiagnostics } from "./meme-diagnostics.js";
import { memeProtocol } from "./meme-protocol.js";
import { MemeToolSession } from "./meme-tools.js";
import type { MemeRepository } from "./meme-types.js";

export function createMemeAgentCapability(
  repository: MemeRepository,
): AgentMemeCapability {
  return {
    protocol: memeProtocol,
    create(): AgentMemeSession {
      const session = new MemeToolSession(repository);
      return {
        register: (registry) => session.register(registry),
        selection: () => session.selection(),
      };
    },
    diagnostics: (toolName, rawArgs, content, errorCode, skipped) =>
      memeDiagnostics(toolName, rawArgs, content, errorCode, skipped),
  };
}
