import type { AiChatMessage } from "./ai-types.js";

interface AiPromptZones {
  system: readonly AiChatMessage[];
  executionSystem: readonly AiChatMessage[];
  staticTask: AiChatMessage | null;
  botMemory?: AiChatMessage | null;
  participants: AiChatMessage | null;
  chatMemory?: AiChatMessage | null;
  history: readonly AiChatMessage[];
  templateData?: AiChatMessage | null;
  currentMessage: AiChatMessage | null;
  dynamicTask: readonly AiChatMessage[];
  currentResources: AiChatMessage | null;
  diagnostics: AiChatMessage | null;
}

function joinedSystem(messages: readonly AiChatMessage[]): AiChatMessage[] {
  const content = messages
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n"),
    )
    .filter((text) => text.length > 0)
    .join("\n");
  return content ? [{ role: "system", content }] : [];
}

/** Keep data in its original role; ordering must not promote reference material. */
export function assemblePromptZones(zones: AiPromptZones): {
  messages: AiChatMessage[];
  configurationMessageCount: number;
} {
  const messages = joinedSystem(zones.system);
  if (zones.staticTask) messages.push(zones.staticTask);
  if (zones.botMemory) messages.push(zones.botMemory);
  if (zones.participants)
    messages.push({ ...zones.participants, promptRegion: "participants" });
  if (zones.chatMemory) messages.push(zones.chatMemory);
  const configurationMessageCount = messages.length;
  messages.push(...zones.history);
  messages.push(...joinedSystem(zones.executionSystem));
  if (zones.templateData) messages.push(zones.templateData);
  if (zones.currentMessage) messages.push(zones.currentMessage);
  messages.push(...zones.dynamicTask);
  if (zones.currentResources)
    messages.push({ ...zones.currentResources, promptRegion: "attachments" });
  if (zones.diagnostics)
    messages.push({ ...zones.diagnostics, promptRegion: "diagnostics" });
  return { messages, configurationMessageCount };
}
