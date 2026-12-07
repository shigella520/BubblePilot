import type { ToolMedia } from "./tool-image-session.js";
import { canonicalJson } from "../../app/canonical-json.js";
import type { AgentToolContext } from "./agent-budget.js";
import type { AiToolDefinition } from "./ai-types.js";
export interface MultimodalToolResult {
  text: string;
  media?: ToolMedia;
  diagnostics?: Record<string, unknown>;
  /** Non-media side effects; invoked only after the complete text fits. */
  validateCommit?: () => Promise<void>;
  commitResult?: () => void;
}
const readOnlyToolNames = new Set([
  "query_chat_messages",
  "count_chat_messages",
  "get_chat_message_extrema",
  "search_chat_history",
  "read_chat_excerpt",
  "web_search",
  "view_chat_image",
  "search_memes",
]);

export interface RegisteredAgentTool {
  definition: AiToolDefinition;
  metadata?: Record<string, unknown>;
  /**
   * Changes state a later request in the same chat may depend on: calls wait
   * for earlier requests of the chat lane to finish
   * (doc/迭代需求-聊天并行编排.md §2.4).
   */
  ordered?: boolean;
  /** Read-only retrieval tool subject to the read-only sub-budget when delivery tools are also present. */
  readOnly?: boolean;
  execute(
    argumentsJson: string,
    context: AgentToolContext,
  ): Promise<string | MultimodalToolResult>;
  diagnostics: "metadata-only" | "web-search" | "plugin";
}

export function isReadOnlyAgentTool(tool: RegisteredAgentTool): boolean {
  if (tool.readOnly !== undefined) return tool.readOnly;
  if (tool.diagnostics === "plugin") return false;
  return readOnlyToolNames.has(tool.definition.name);
}
/** Per-execution registry: capabilities are selected by trusted runtime scope. */
export class AgentToolRegistry {
  private readonly tools = new Map<string, RegisteredAgentTool>();
  register(tool: RegisteredAgentTool): void {
    if (this.tools.has(tool.definition.name))
      throw new Error("Duplicate agent tool");
    this.tools.set(tool.definition.name, tool);
  }
  get(name: string): RegisteredAgentTool | undefined {
    return this.tools.get(name);
  }
  hasReadOnlyTools(): boolean {
    return [...this.tools.values()].some((tool) => isReadOnlyAgentTool(tool));
  }
  hasDeliveryTools(): boolean {
    return [...this.tools.values()].some((tool) => !isReadOnlyAgentTool(tool));
  }
  definitions(): AiToolDefinition[] {
    return [...this.tools.values()]
      .map((t) => ({
        ...t.definition,
        parameters: JSON.parse(
          canonicalJson(t.definition.parameters),
        ) as AiToolDefinition["parameters"],
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
