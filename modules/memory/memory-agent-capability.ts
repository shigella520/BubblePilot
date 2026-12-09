import type {
  AgentMemoryCapability,
  AgentMemorySession,
} from "../ai/agent-capabilities.js";
import type { AgentToolRegistry } from "../ai/agent-tool-registry.js";
import { chatCountDiagnostics } from "./chat-count-diagnostics.js";
import {
  memoryTools,
  memoryToolsSharedProtocol,
  stripHistoricalCitationMarkers,
  type MemoryService,
} from "./memory-service.js";

const memoryToolNames: ReadonlySet<string> = new Set(
  memoryTools.map((tool) => tool.name),
);

export function createMemoryAgentCapability(
  service: MemoryService,
): AgentMemoryCapability {
  return {
    sharedProtocol: memoryToolsSharedProtocol,
    toolNames: memoryToolNames,
    async createSession(
      event,
      executionId,
    ): Promise<AgentMemorySession | null> {
      const scope = event.idleExecutionId
        ? await service.repository.scopeForIdle(
            event.idleExecutionId,
            event.timeZone,
          )
        : await service.repository.scopeForEvent(
            event.provider,
            event.messageId,
            executionId,
            event.timeZone,
          );
      if (!scope) return null;
      const session = await service.session(scope);
      return {
        id: session.id,
        get imagesEnabled() {
          return session.imagesEnabled;
        },
        set imagesEnabled(value: boolean) {
          session.imagesEnabled = value;
        },
        get stageAttachmentCatalogue() {
          return session.stageAttachmentCatalogue;
        },
        set stageAttachmentCatalogue(fn) {
          if (fn === undefined) {
            delete session.stageAttachmentCatalogue;
          } else {
            session.stageAttachmentCatalogue = fn;
          }
        },
        register(registry: AgentToolRegistry) {
          for (const definition of memoryTools) {
            registry.register({
              definition,
              execute: async (args, context) => {
                let diagnostics: Record<string, unknown> | undefined;
                const text = await session.execute(
                  definition.name,
                  args,
                  context,
                  (value) => {
                    diagnostics = { ...value };
                  },
                );
                return diagnostics ? { text, diagnostics } : text;
              },
              diagnostics: "metadata-only",
              readOnly: true,
            });
          }
        },
        validate: () => session.validate(),
        render: (text, outputFormat) => session.render(text, outputFormat),
        references: () => session.references?.() ?? [],
        imageCandidates: () => session.imageCandidates?.() ?? [],
      };
    },
    stripCitationMarkers: (text, outputFormat) =>
      stripHistoricalCitationMarkers(text, outputFormat),
    chatCountDiagnostics: (rawArgs, content) =>
      chatCountDiagnostics(rawArgs, content),
  };
}
