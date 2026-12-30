import { describe, expect, it } from "vitest";

import {
  policyIndex,
  type ChatScope,
  type ChatSummary,
} from "../apps/web/src/utils/authorization.js";

function chat(id: string, type: string): ChatSummary {
  return {
    id,
    type,
    displayName: null,
    providerChatId: id,
    enabled: true,
    messageCount: 1,
  };
}
const chats = new Map([
  ["club", chat("club", "group")],
  ["friend", chat("friend", "direct")],
  ["other", chat("other", "unknown")],
]);

function rule(
  chatScope: ChatScope,
  enabled: boolean,
  chatId: string | null = null,
) {
  return { key: "fictional", chatScope, chatId, enabled };
}

describe("authorization view inheritance", () => {
  it("keeps an explicit denial distinct from a missing default, including after removing a chat override", () => {
    const global = rule("all", true);
    const group = rule("group", false);
    const override = rule("chat", true, "club");
    const view = policyIndex([override, global, group], (r) => r.key, chats);
    expect(view.overriddenIds).toEqual(new Set(["club"]));
    expect(view.resolve("fictional", "chat", "club")).toMatchObject({
      own: override,
      effective: override,
      fallback: group,
      fallbackSource: "群聊默认",
    });
    expect(view.resolve("fictional", "group")).toMatchObject({
      own: group,
      effective: group,
      fallback: global,
    });
    expect(view.resolve("fictional", "chat", "friend")).toMatchObject({
      own: null,
      effective: global,
      source: "私聊默认 → 全局兜底",
    });
    expect(
      policyIndex([global, group], (r) => r.key, chats).resolve(
        "fictional",
        "chat",
        "club",
      ).effective,
    ).toBe(group);
  });

  it("inherits the exact type-specific tool exceptions without merging other plugins or the global rule", () => {
    const direct = {
      ...rule("direct", true),
      excludedTools: ["fictional/write"],
    };
    const view = policyIndex(
      [
        { ...rule("all", true), excludedTools: [] },
        direct,
        { ...direct, key: "another", enabled: false },
      ],
      (r) => r.key,
      chats,
    );
    expect(view.resolve("fictional", "chat", "friend").effective).toBe(direct);
    expect(view.resolve("another", "chat", "friend").effective?.enabled).toBe(
      false,
    );
    expect(view.resolve("another", "group").effective).toBeNull();
    expect(view.overriddenIds.size).toBe(0);
  });

  it("uses all for unknown chat types and exposes the fallback chain for a revoked chat", () => {
    const global = rule("all", false);
    const view = policyIndex(
      [global, rule("direct", true), rule("chat", false, "club")],
      (r) => r.key,
      chats,
    );
    expect(view.resolve("fictional", "chat", "other").effective).toBe(global);
    expect(view.resolve("fictional", "chat", "club").fallbackSource).toBe(
      "群聊默认 → 全局兜底",
    );
    expect(view.resolve("fictional", "chat", "club").effective?.chatScope).toBe(
      "chat",
    );
  });
});
