import type { ApiPaths } from "../services/api.js";

export type ChatScope =
  ApiPaths["/api/v1/interaction-policies"]["put"]["body"]["chatScope"];
export const chatTypes = ["group", "direct"] as const;
export type ChatType = (typeof chatTypes)[number];
export const scopeNames = {
  all: "全局兜底",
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

// Absence inherits the whole parent rule, including its tool exceptions. A disabled rule still wins.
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
    const own = find(id, scope, chatId);
    const type = chatType(chatId ? chats.get(chatId)?.type : null);
    const parent = scope === "chat" && type !== "unknown" ? type : null;
    const typed = parent && find(id, parent);
    const fallback = scope === "all" ? null : (typed ?? find(id, "all"));
    const globalSource = find(id, "all")
      ? scopeNames.all
      : "全局兜底（未设置）";
    const fallbackSource = parent
      ? scopeNames[parent] + (typed ? "" : " → " + globalSource)
      : globalSource;
    return {
      scope,
      viaGlobal: Boolean(parent && !own && !typed),
      own,
      effective: own ?? fallback,
      fallback,
      fallbackSource,
      source: own ? scopeNames[scope] : fallbackSource,
    };
  }
  return { find, resolve, overriddenIds };
}

export interface MatrixValue {
  label: string;
  tone: "allow" | "deny" | "off" | "write" | "destructive";
  source: string;
  independent: boolean;
  viaGlobal: boolean;
  detail?: string;
  custom?: boolean;
}
