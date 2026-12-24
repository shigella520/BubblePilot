import { describe, expect, it, vi } from "vitest";

import { BlueBubblesRestReplyGateway } from "../modules/integrations/bluebubbles/rest-reply-gateway.js";
import { ManagedBlueBubblesReplyGateway } from "../modules/integrations/bluebubbles/managed-reply-gateway.js";

const command = {
  providerChatId: "iMessage;-;fictional-chat",
  text: "Fictional reply",
  replyToProviderMessageId: "fictional-source-message",
  idempotencyKey: "fictional-execution:reply",
  providerTempGuid: "ca3858f6-971f-40db-999f-a647f2ec9922",
  correlationId: "8e54799b-96cb-40cf-9df4-9331c8903728",
};

describe("BlueBubblesRestReplyGateway", () => {
  it("sends the BlueBubbles text contract and confirms the provider id", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ data: { guid: "fictional-outbound-guid" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    const gateway = new BlueBubblesRestReplyGateway({
      serverUrl: "https://bluebubbles.example.test",
      accessToken: "fictional-token",
      method: "private-api",
      timeoutMs: 5_000,
      fetchImplementation,
    });

    await expect(gateway.sendReply(command)).resolves.toEqual({
      status: "confirmed",
      providerMessageId: "fictional-outbound-guid",
    });
    const [url, options] = fetchImplementation.mock.calls[0] ?? [];
    const urlText =
      url instanceof URL
        ? url.toString()
        : typeof url === "string"
          ? url
          : url?.url;
    expect(urlText).toBe(
      "https://bluebubbles.example.test/api/v1/message/text?password=fictional-token",
    );
    expect(typeof options?.body).toBe("string");
    const requestBody: unknown =
      typeof options?.body === "string" ? JSON.parse(options.body) : null;
    expect(requestBody).toMatchObject({
      chatGuid: command.providerChatId,
      message: command.text,
      method: "private-api",
      tempGuid: command.providerTempGuid,
      selectedMessageGuid: command.replyToProviderMessageId,
      partIndex: 0,
    });
  });

  it("normalizes Markdown before sending text to BlueBubbles", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const gateway = new BlueBubblesRestReplyGateway({
      serverUrl: "https://bluebubbles.example.test",
      accessToken: "fictional-token",
      method: "private-api",
      timeoutMs: 5_000,
      fetchImplementation,
    });

    await gateway.sendReply({
      ...command,
      text: "1. **虚构成员**：查看[来源](https://example.test/source)",
    });

    const requestOptions = fetchImplementation.mock.calls[0]?.[1];
    const requestBody: unknown =
      typeof requestOptions?.body === "string"
        ? JSON.parse(requestOptions.body)
        : null;
    expect(requestBody).toMatchObject({
      message: "1. 虚构成员：查看来源：https://example.test/source",
    });
  });

  it("classifies rate limits as retryable and network ambiguity as unknown", async () => {
    const rateLimited = new BlueBubblesRestReplyGateway({
      serverUrl: "https://bluebubbles.example.test",
      accessToken: "fictional-token",
      method: "private-api",
      timeoutMs: 5_000,
      fetchImplementation: vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 429 })),
    });
    await expect(rateLimited.sendReply(command)).resolves.toMatchObject({
      status: "failed",
      code: "BLUEBUBBLES_RATE_LIMITED",
      retryable: true,
    });

    const unknown = new BlueBubblesRestReplyGateway({
      serverUrl: "https://bluebubbles.example.test",
      accessToken: "fictional-token",
      method: "private-api",
      timeoutMs: 5_000,
      fetchImplementation: vi
        .fn<typeof fetch>()
        .mockRejectedValue(new TypeError("fictional network failure")),
    });
    await expect(unknown.sendReply(command)).resolves.toMatchObject({
      status: "unknown",
      code: "BLUEBUBBLES_REPLY_RESULT_UNKNOWN",
    });
  });
});

describe("ManagedBlueBubblesReplyGateway", () => {
  const settings = {
    resolve: () =>
      Promise.resolve({
        serverUrl: "https://bluebubbles.example.test",
        accessToken: "fictional-token",
        webhookSecret: "fictional-webhook-secret",
        sendMethod: "private-api" as const,
        requestTimeoutMs: 5_000,
        linkPreviewEnabled: false,
        openGraphFallbackEnabled: false,
        openGraphTimeoutMs: 2_000,
      }),
  };

  it("serializes same-chat sends with cooldown after apple-script attachments while keeping different chats concurrent", async () => {
    const events: Array<{ label: string; kind: "start" | "end"; at: number }> =
      [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const fetchImplementation = vi.fn<typeof fetch>(async (url, init) => {
      const urlText =
        url instanceof URL
          ? url.toString()
          : typeof url === "string"
            ? url
            : url.url;
      const isAttachment = urlText.includes("/api/v1/message/attachment");
      const label = isAttachment
        ? "chatA-attachment"
        : typeof init?.body === "string" && init.body.includes("chat-b")
          ? "chatB-text"
          : "chatA-text";
      events.push({ label, kind: "start", at: performance.now() });
      if (label === "chatA-attachment") {
        await firstGate;
      }
      events.push({ label, kind: "end", at: performance.now() });
      return new Response(JSON.stringify({ data: { guid: `guid-${label}` } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const gateway = new ManagedBlueBubblesReplyGateway(settings, undefined, {
      appleScriptCooldownMs: 40,
      fetchImplementation,
    });

    const first = gateway.sendAttachment({
      providerChatId: "iMessage;-;chat-a",
      filename: "sticker.png",
      mimeType: "image/png",
      bytes: Buffer.from([137, 80, 78, 71]),
      idempotencyKey: "exec-1:meme",
      providerTempGuid: "ca3858f6-971f-40db-999f-a647f2ec9921",
      correlationId: "8e54799b-96cb-40cf-9df4-9331c8903721",
    });

    // Wait until chatA attachment has started.
    await vi.waitFor(() => {
      expect(events.some((e) => e.label === "chatA-attachment")).toBe(true);
    });

    const secondSameChat = gateway.sendReply({
      ...command,
      providerChatId: "iMessage;-;chat-a",
    });
    const otherChat = gateway.sendReply({
      ...command,
      providerChatId: "iMessage;-;chat-b",
    });

    // Different chat completes immediately even while chat-a attachment is in flight.
    await expect(otherChat).resolves.toMatchObject({
      status: "confirmed",
      providerMessageId: "guid-chatB-text",
    });
    expect(events.some((e) => e.label === "chatA-text")).toBe(false);

    releaseFirst();
    await expect(first).resolves.toMatchObject({
      status: "confirmed",
      providerMessageId: "guid-chatA-attachment",
    });
    await expect(secondSameChat).resolves.toMatchObject({
      status: "confirmed",
      providerMessageId: "guid-chatA-text",
    });

    const firstEnd = events.find(
      (e) => e.label === "chatA-attachment" && e.kind === "end",
    )!;
    const secondStart = events.find(
      (e) => e.label === "chatA-text" && e.kind === "start",
    )!;
    expect(secondStart.at - firstEnd.at).toBeGreaterThanOrEqual(30);
  });

  it("releases the per-chat queue when a send fails so later sends still execute", async () => {
    let calls = 0;
    const fetchImplementation = vi.fn<typeof fetch>(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.reject(new TypeError("fictional socket error"));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ data: { guid: "guid-ok" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const gateway = new ManagedBlueBubblesReplyGateway(settings, undefined, {
      appleScriptCooldownMs: 0,
      fetchImplementation,
    });

    await expect(gateway.sendReply(command)).resolves.toMatchObject({
      status: "unknown",
    });
    await expect(gateway.sendReply(command)).resolves.toEqual({
      status: "confirmed",
      providerMessageId: "guid-ok",
    });
  });
});
