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
  it("treats group and direct defaults as deny-by-default roots overridden by chat rules", () => {
    const group = rule("group", false);
    const override = rule("chat", true, "club");
    const view = policyIndex([override, group], (r) => r.key, chats);
    expect(view.overriddenIds).toEqual(new Set(["club"]));
    expect(view.resolve("fictional", "chat", "club")).toMatchObject({
      own: override,
      effective: override,
      fallback: group,
      fallbackSource: "群聊默认",
      source: "指定聊天覆盖",
    });
    expect(view.resolve("fictional", "group")).toMatchObject({
      own: group,
      effective: group,
      fallback: null,
      source: "群聊默认",
    });
    // Missing direct root defaults to null (deny-by-default), never falls back to a global layer.
    expect(view.resolve("fictional", "chat", "friend")).toMatchObject({
      own: null,
      effective: null,
      fallback: null,
      source: "私聊默认",
    });
    expect(
      policyIndex([group], (r) => r.key, chats).resolve(
        "fictional",
        "chat",
        "club",
      ).effective,
    ).toBe(group);
  });

  it("inherits the exact type-specific tool exceptions without merging other plugins", () => {
    const direct = {
      ...rule("direct", true),
      excludedTools: ["fictional/write"],
    };
    const view = policyIndex(
      [direct, { ...direct, key: "another", enabled: false }],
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

  it("denies unknown chat types by default and preserves chat override fallback source", () => {
    const view = policyIndex(
      [rule("direct", true), rule("chat", false, "club")],
      (r) => r.key,
      chats,
    );
    expect(view.resolve("fictional", "chat", "other")).toMatchObject({
      own: null,
      effective: null,
      source: "默认禁止",
    });
    expect(view.resolve("fictional", "chat", "club")).toMatchObject({
      fallbackSource: "群聊默认",
      source: "指定聊天覆盖",
    });
    expect(view.resolve("fictional", "chat", "club").effective?.chatScope).toBe(
      "chat",
    );
  });
});
