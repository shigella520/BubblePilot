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
export interface RegisteredAgentTool {
  definition: AiToolDefinition;
  metadata?: Record<string, unknown>;
  /**
   * Changes state a later request in the same chat may depend on: calls wait
   * for earlier requests of the chat lane to finish
   * (doc/迭代需求-聊天并行编排.md §2.4).
   */
  ordered?: boolean;
  execute(
    argumentsJson: string,
    context: AgentToolContext,
  ): Promise<string | MultimodalToolResult>;
  diagnostics: "metadata-only" | "web-search" | "plugin";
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
