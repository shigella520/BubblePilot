import type { ApiPaths } from "../services/api.js";

export type ChatScope =
  ApiPaths["/api/v1/interaction-policies"]["put"]["body"]["chatScope"];
export const chatTypes = ["group", "direct"] as const;
export type ChatType = (typeof chatTypes)[number];
export const scopeNames = {
  all: "默认策略",
  group: "群聊默认",
  direct: "私聊默认",
  chat: "指定聊天覆盖",
};
export const typeNames = { group: "群聊", direct: "私聊", unknown: "其他聊天" };

export interface ChatSummary {
  id: string;
  displayName: string | null;
  providerChatId: string;
  type: string;
  enabled: boolean;
  messageCount: number;
}

export function chatType(type?: string | null): ChatType | "unknown" {
  return type === "direct" || type === "group" ? type : "unknown";
}

export function chatLabel(chat: ChatSummary) {
  return (
    (chat.displayName?.trim() || chat.providerChatId) +
    "（" +
    typeNames[chatType(chat.type)] +
    "）"
  );
}

interface ScopedRule {
  chatScope: ChatScope;
  chatId: string | null;
}

// Group and direct defaults are the deny-by-default roots; chat rules override their type root.
export function policyIndex<R extends ScopedRule>(
  rules: R[],
  key: (rule: R) => string,
  chats: Map<string, ChatSummary>,
) {
  const index = new Map<string, R>();
  const overriddenIds = new Set<string>();
  for (const rule of rules) {
    index.set([key(rule), rule.chatScope, rule.chatId].join(":"), rule);
    if (rule.chatScope === "chat" && rule.chatId)
      overriddenIds.add(rule.chatId);
  }
  function find(id: string, scope: ChatScope, chatId: string | null = null) {
    return index.get([id, scope, chatId].join(":")) ?? null;
  }
  function resolve(id: string, scope: ChatScope, chatId: string | null = null) {
    if (scope !== "chat") {
      const own = find(id, scope, null);
      return {
        scope,
        own,
        effective: own,
        fallback: null,
        fallbackSource: "",
        source: scopeNames[scope],
      };
    }
    const own = find(id, "chat", chatId);
    const type = chatType(chatId ? chats.get(chatId)?.type : null);
    const parent = type !== "unknown" ? type : null;
    const rootRule = parent ? find(id, parent, null) : null;
    const fallbackSource = parent ? scopeNames[parent] : "默认禁止";
    return {
      scope,
      own,
      effective: own ?? rootRule,
      fallback: rootRule,
      fallbackSource,
      source: own ? scopeNames.chat : fallbackSource,
    };
  }
  return { find, resolve, overriddenIds };
}

export interface MatrixValue {
  label: string;
  tone: "allow" | "deny" | "off" | "write" | "destructive";
  source: string;
  independent: boolean;
  detail?: string;
  custom?: boolean;
}
