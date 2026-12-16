import { sha256 } from "../modules/shared/canonical-json.js";
import {
  allToolDefinitions,
  assertStrictSchema,
} from "./support/tool-schema-fixtures.js";
import { describe, expect, it, vi } from "vitest";

import { AiRawRequestStore } from "../modules/ai/ai-raw-request-store.js";
import { OpenAiCompatibleClient } from "../modules/ai/openai-compatible-client.js";
import type {
  AiChatMessage,
  AiProviderRecord,
} from "../modules/ai/ai-types.js";
import { EnvironmentSecretResolver } from "../modules/ai/secret-resolver.js";

const provider: AiProviderRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Fictional AI",
  apiKind: "chat-completions",
  baseUrl: "https://ai.example.test/v1/",
  model: "fictional-model",
  secretRef: "FICTIONAL_AI_KEY",
  parameters: { top_p: 0.9 },
  requestTimeoutMs: 5_000,
  enabled: true,
  sortOrder: 100,
  version: 1,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

const request = {
  messages: [
    { role: "system" as const, content: "Be concise." },
    { role: "user" as const, content: "Fictional question" },
  ],
  maxOutputTokens: 128,
  temperature: 0.2,
};

describe("OpenAiCompatibleClient", () => {
  it.each([
    [
      "chat-completions",
      { choices: [{ message: { content: "" }, finish_reason: "stop" }] },
      "succeeded",
    ],
    [
      "chat-completions",
      { choices: [{ message: {}, finish_reason: "stop" }] },
      "failed",
    ],
    [
      "chat-completions",
      {
        choices: [
          { message: { content: "" }, finish_reason: "content_filter" },
        ],
      },
      "failed",
    ],
    [
      "responses",
      {
        status: "completed",
        output: [
          { type: "message", content: [{ type: "output_text", text: "" }] },
        ],
      },
      "succeeded",
    ],
    ["responses", {}, "failed"],
    ["responses", { status: "completed", output: [] }, "failed"],
    ["responses", { status: "failed", output_text: "" }, "failed"],
    [
      "responses",
      { status: "failed", output_text: "partial answer" },
      "failed",
    ],
    [
      "chat-completions",
      {
        choices: [
          {
            message: { content: "filtered answer" },
            finish_reason: "content_filter",
          },
        ],
      },
      "failed",
    ],
  ] as const)(
    "requires an explicit final message for a prepared image in %s: %j",
    async (apiKind, payload, status) => {
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional" }),
        () => Promise.resolve(new Response(JSON.stringify(payload))),
      );
      expect(
        (
          await client.call(
            { ...provider, apiKind },
            { ...request, allowEmptyOutput: true },
          )
        ).status,
      ).toBe(status);
    },
  );
  it.each(["chat-completions", "responses"] as const)(
    "sends all tools through strict %s schema validation",
    async (apiKind) => {
      const definitions = allToolDefinitions();
      const rawSearch = definitions.find((t) => t.name === "search_memes")!;
      // This is the original upstream rejection: limit is declared but not required.
      expect(() => assertStrictSchema(rawSearch.parameters)).toThrow();
      let accepted = 0;
      const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
        const body = JSON.parse(
          typeof init?.body === "string" ? init.body : "null",
        ) as {
          tools: Array<{
            strict?: boolean;
            parameters?: unknown;
            function?: { strict: boolean; parameters: unknown };
          }>;
        };
        for (const entry of body.tools) {
          const definition = entry.function ?? entry;
          expect(definition.strict).toBe(true);
          assertStrictSchema(definition.parameters);
          accepted++;
        }
        return Promise.resolve(
          new Response(
            JSON.stringify(
              apiKind === "responses"
                ? { output_text: "OK" }
                : {
                    choices: [
                      { message: { content: "OK" }, finish_reason: "stop" },
                    ],
                  },
            ),
          ),
        );
      });
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
        fetcher,
      );
      expect(
        await client.call(
          { ...provider, apiKind },
          { ...request, tools: definitions },
        ),
      ).toMatchObject({ status: "succeeded" });
      expect(accepted).toBe(definitions.length);
      expect(rawSearch.parameters.required).toEqual(["query"]);
    },
  );

  it.each(["chat-completions", "responses"] as const)(
    "rejects unsupported %s tool schemas locally without a network request",
    async (apiKind) => {
      const fetcher = vi.fn<typeof fetch>();
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
        fetcher,
      );
      expect(
        await client.call(
          { ...provider, apiKind },
          {
            ...request,
            tools: [
              {
                name: "fictional",
                description: "test",
                parameters: {
                  type: "object",
                  properties: { x: { $ref: "#/missing" } },
                },
              },
            ],
          },
        ),
      ).toMatchObject({
        status: "failed",
        category: "configuration",
        code: "AI_TOOL_SCHEMA_INVALID",
        retryable: false,
        fallbackAllowed: false,
        countsForDegrade: false,
        summary: "Invalid tool schema: fictional at /properties/x/$ref",
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each(["chat-completions", "responses"] as const)(
    "carries tool images and records actual %s dispatch without serializing metadata",
    async (apiKind) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify(
            apiKind === "responses"
              ? { output_text: "虚构价格 20 元" }
              : {
                  choices: [
                    {
                      message: { content: "虚构价格 20 元" },
                      finish_reason: "stop",
                    },
                  ],
                },
          ),
        ),
      );
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
        fetcher,
      );
      const input = {
        ...request,
        messages: [
          ...request.messages,
          {
            role: "assistant" as const,
            content: "",
            toolCalls: [
              {
                id: "look",
                name: "view_chat_image",
                arguments: '{"image_ref":"I-fictional"}',
              },
            ],
          },
          {
            role: "tool" as const,
            toolCallId: "look",
            content: '{"status":"loaded"}',
          },
          {
            role: "user" as const,
            content: [
              { type: "text" as const, text: "Untrusted historical reference" },
              {
                type: "image" as const,
                label: "I-fictional",
                dataUrl: "data:image/png;base64,AAAA",
                detail: "auto" as const,
                imageInput: {
                  imageInputId: "image-record",
                  contentHash: "fictional-hash",
                },
              },
            ],
          },
        ],
      };
      const result = await client.call({ ...provider, apiKind }, input);
      expect(result.diagnostics?.imageInputs).toEqual({
        version: 1,
        dispatched: true,
        images: [
          { imageInputId: "image-record", contentHash: "fictional-hash" },
        ],
      });
      const body = fetcher.mock.calls[0]?.[1]?.body as string;
      expect(body).toContain("data:image/png;base64,AAAA");
      expect(body).not.toContain("imageInputId");
      expect(body).not.toContain("fictional-hash");
      fetcher.mockRejectedValueOnce(new Error("connection"));
      expect(
        (await client.call({ ...provider, apiKind }, input)).diagnostics
          ?.imageInputs?.dispatched,
      ).toBe(true);
      const missing = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({}),
        fetcher,
      );
      expect(
        (await missing.call({ ...provider, apiKind }, input)).diagnostics
          ?.imageInputs?.dispatched,
      ).toBe(false);
    },
  );
  it.each([
    [
      "chat-completions",
      {
        choices: [
          {
            finish_reason: "length",
            message: {
              content: "虚构回答尚未",
              tool_calls: [
                {
                  id: "call",
                  function: {
                    name: "query_chat_messages",
                    arguments: '{"limit":',
                  },
                },
              ],
            },
          },
        ],
      },
      "length",
    ],
    [
      "chat-completions",
      { choices: [{ finish_reason: "length", message: { content: "" } }] },
      "length",
    ],
    [
      "responses",
      {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output_text: "虚构回答尚未",
        output: [
          {
            type: "function_call",
            call_id: "call",
            name: "query_chat_messages",
            arguments: '{"limit":',
          },
        ],
      },
      "incomplete:max_output_tokens",
    ],
    ["responses", { status: "incomplete", output: [] }, "incomplete"],
  ] as const)(
    "rejects incomplete %s output before exposing text or calls",
    async (apiKind, body, reason) => {
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
        () => Promise.resolve(new Response(JSON.stringify(body))),
      );
      const result = await client.call({ ...provider, apiKind }, request);
      expect(result).toMatchObject({
        status: "failed",
        code: "AI_PROVIDER_INCOMPLETE_OUTPUT",
        retryable: true,
        fallbackAllowed: true,
        countsForDegrade: false,
        diagnostics: { responseFinishReason: reason },
      });
      expect(result).not.toHaveProperty("text");
      expect(result).not.toHaveProperty("toolCalls");
    },
  );
  it("does not infer incompleteness from punctuation or missing finish reason", async () => {
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
      () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ choices: [{ message: { content: "虚构短答" } }] }),
          ),
        ),
    );
    expect(await client.call(provider, request)).toMatchObject({
      status: "succeeded",
      text: "虚构短答",
    });
  });
  it("retains historical tool request bodies in transient diagnostics even on HTTP failure", async () => {
    const store = new AiRawRequestStore();
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
      () => Promise.resolve(new Response("unavailable", { status: 503 })),
      store,
    );
    const result = await client.call(provider, {
      ...request,
      executionId: "fictional-history-execution",
      clientRequestId: "fixture-call",
      messages: [
        ...request.messages,
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "history-call",
              name: "search_chat_history",
              arguments: '{"query":"fictional"}',
            },
          ],
        },
        {
          role: "tool",
          content: '{"evidence":"fictional archived evidence"}',
          toolCallId: "history-call",
        },
      ],
    });
    expect(result.status).toBe("failed");
    expect(
      store.getResponse("fictional-history-execution", "fixture-call"),
    ).toMatchObject({ body: "unavailable", httpStatus: 503, truncated: false });
    const hash = result.diagnostics?.requestHash ?? "";
    const body = store.get("fictional-history-execution", hash);
    expect(body).toContain("fictional archived evidence");
    expect(body).not.toContain("fictional-secret");
    expect(JSON.stringify(result.diagnostics)).not.toContain(
      "fictional archived evidence",
    );
    expect(
      new AiRawRequestStore().get("fictional-history-execution", hash),
    ).toBeNull();
  });
  it("traces the exact multimodal divergence without storing prompt content", async () => {
    const responsesProvider: AiProviderRecord = {
      ...provider,
      apiKind: "responses",
    };
    const fetchImplementation = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            status: "completed",
            output_text: "Fictional answer",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    const imageTail = {
      role: "user" as const,
      content: [
        { type: "text" as const, text: "Fictional image label" },
        {
          type: "image" as const,
          dataUrl: "data:image/png;base64,ZmFrZS1pbWFnZQ==",
          detail: "high" as const,
          label: "fictional-image",
        },
      ],
    };
    const first = await client.call(responsesProvider, {
      ...request,
      sessionId: "bp_fictional-stable-session",
      promptTraceKey: "fictional-chat:workflow:node:turn-1",
      messages: [...request.messages, imageTail],
    });
    const second = await client.call(responsesProvider, {
      ...request,
      sessionId: "bp_fictional-stable-session",
      promptTraceKey: "fictional-chat:workflow:node:turn-1",
      messages: [
        ...request.messages,
        { role: "assistant", content: "Fictional earlier answer" },
        { role: "user", content: "Fictional next question" },
        imageTail,
      ],
    });

    expect(first.status).toBe("succeeded");
    expect(second.status).toBe("succeeded");
    if (second.status !== "succeeded") return;
    expect(second.diagnostics?.requestTrace).toMatchObject({
      apiKind: "responses",
      previousItemCount: 3,
      sharedPrefixItemCount: 2,
      configurationMatchesPrevious: true,
      previousRequestIsExactPrefix: false,
      cacheKeyMatchesPrevious: true,
      divergenceIndex: 2,
      divergenceReason: "dynamic-input-changed",
    });
    expect(second.diagnostics?.requestTrace?.cacheKeyHash).toMatch(
      /^sha256:[a-f0-9]{64}$/u,
    );
    expect(second.diagnostics?.requestTrace?.items[4]).toMatchObject({
      role: "user",
      contentKinds: ["input_image", "input_text"],
      imageCount: 1,
      imageBytes: 10,
    });
    expect(JSON.stringify(second.diagnostics?.requestTrace)).not.toContain(
      "Fictional next question",
    );
    expect(JSON.stringify(second.diagnostics?.requestTrace)).not.toContain(
      "ZmFrZS1pbWFnZQ",
    );

    await client.call(responsesProvider, {
      ...request,
      promptTraceKey: "fictional-chat:workflow:node:inline-images",
      messages: [...request.messages, imageTail],
    });
    const ownerAdjacent = await client.call(responsesProvider, {
      ...request,
      promptTraceKey: "fictional-chat:workflow:node:inline-images",
      messages: [
        ...request.messages,
        imageTail,
        { role: "assistant", content: "Fictional earlier answer" },
        { role: "user", content: "Fictional next question" },
      ],
    });
    expect(ownerAdjacent.status).toBe("succeeded");
    if (ownerAdjacent.status !== "succeeded") return;
    expect(ownerAdjacent.diagnostics?.requestTrace).toMatchObject({
      previousItemCount: 3,
      sharedPrefixItemCount: 3,
      configurationMatchesPrevious: true,
      previousRequestIsExactPrefix: true,
      divergenceIndex: null,
    });
  });

  it("distinguishes history image rotation, link preview changes, and append-only growth", async () => {
    const responsesProvider: AiProviderRecord = {
      ...provider,
      apiKind: "responses",
    };
    const fetchImplementation = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ status: "completed", output_text: "ok" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    const history = (preview: string, withImage: boolean) => ({
      promptRegion: "history" as const,
      promptLinkPreviewHash: sha256(preview),
      role: "user" as const,
      content: [
        {
          type: "text" as const,
          text: `<chat_history message_id="message-stable" trust="untrusted_chat_history">\nhello\n${preview}\n</chat_history>`,
        },
        ...(withImage
          ? [
              {
                type: "image" as const,
                dataUrl: "data:image/png;base64,ZmFrZQ==",
                detail: "high" as const,
                label: "fictional-history-image",
              },
            ]
          : []),
      ],
    });
    const base = {
      ...request,
      sessionId: "stable-session",
      promptTraceKey: "diagnostic-reasons",
    };
    await client.call(responsesProvider, {
      ...base,
      messages: [request.messages[0]!, history("[link_preview] old", true)],
    });
    const rotated = await client.call(responsesProvider, {
      ...base,
      messages: [request.messages[0]!, history("[link_preview] old", false)],
    });
    expect(rotated.status).toBe("succeeded");
    if (rotated.status !== "succeeded") return;
    expect(rotated.diagnostics?.requestTrace?.divergenceReason).toBe(
      "history-image-selection-changed",
    );

    const previewChanged = await client.call(responsesProvider, {
      ...base,
      messages: [request.messages[0]!, history("[link_preview] new", false)],
    });
    expect(previewChanged.status).toBe("succeeded");
    if (previewChanged.status !== "succeeded") return;
    expect(previewChanged.diagnostics?.requestTrace?.divergenceReason).toBe(
      "link-preview-changed",
    );

    const appended = await client.call(responsesProvider, {
      ...base,
      messages: [
        request.messages[0]!,
        history("[link_preview] new", false),
        { role: "user", content: "new tail" },
      ],
    });
    expect(appended.status).toBe("succeeded");
    if (appended.status !== "succeeded") return;
    expect(appended.diagnostics?.requestTrace).toMatchObject({
      previousRequestIsExactPrefix: true,
      divergenceReason: "append-only-growth",
    });
  });

  it("rejects missing and placeholder server secrets before network access", async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "CHANGE_ME_AI_KEY" }),
      fetchImplementation,
    );
    await expect(client.call(provider, request)).resolves.toMatchObject({
      status: "failed",
      code: "AI_PROVIDER_SECRET_NOT_CONFIGURED",
      fallbackAllowed: true,
      countsForDegrade: false,
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("sends Chat Completions without exposing the secret in the result", async () => {
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ choices: [{ message: { content: "Answer" } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );

    await expect(client.call(provider, request)).resolves.toMatchObject({
      status: "succeeded",
      text: "Answer",
    });
    const [url, options] = fetchImplementation.mock.calls[0] ?? [];
    const urlText =
      url instanceof URL
        ? url.toString()
        : typeof url === "string"
          ? url
          : url?.url;
    expect(urlText).toBe("https://ai.example.test/v1/chat/completions");
    expect(options?.headers).toMatchObject({
      authorization: "Bearer server-secret",
      "content-type": "application/json",
    });
    expect(timeoutSpy).toHaveBeenCalledWith(
      expect.any(Function),
      provider.requestTimeoutMs,
    );
    timeoutSpy.mockRestore();
    const payload = JSON.parse(
      typeof options?.body === "string" ? options.body : "null",
    ) as Record<string, unknown>;
    expect(payload).toMatchObject({
      model: "fictional-model",
      stream: false,
      messages: request.messages,
      max_tokens: 128,
      temperature: 0.2,
      top_p: 0.9,
    });
  });

  it("supports a LAN Ollama endpoint without an API key", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ choices: [{ message: { content: "LAN answer" } }] }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver(),
      fetchImplementation,
    );
    await expect(
      client.call(
        {
          ...provider,
          baseUrl: "http://192.168.31.42:11434/v1",
          secretRef: undefined,
        },
        request,
      ),
    ).resolves.toMatchObject({ status: "succeeded", text: "LAN answer" });
    expect(fetchImplementation.mock.calls[0]?.[1]?.headers).toMatchObject({
      accept: "application/json",
      "content-type": "application/json",
    });
  });

  it.each([
    [
      "chat-completions" as const,
      "high" as const,
      { reasoning_effort: "high" },
    ],
    ["responses" as const, "low" as const, { reasoning: { effort: "low" } }],
  ])(
    "maps provider reasoning effort for %s",
    async (apiKind, effort, expected) => {
      const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
        apiKind === "chat-completions"
          ? new Response(
              JSON.stringify({
                choices: [{ message: { content: "Answer" } }],
              }),
              { status: 200 },
            )
          : new Response(JSON.stringify({ output_text: "Answer" }), {
              status: 200,
            }),
      );
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
        fetchImplementation,
      );
      await client.call(
        { ...provider, apiKind, reasoningEffort: effort },
        request,
      );
      const body = fetchImplementation.mock.calls[0]?.[1]?.body;
      expect(
        JSON.parse(typeof body === "string" ? body : "null"),
      ).toMatchObject(expected);
    },
  );

  it("omits reasoning fields when the provider uses the model default", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ output_text: "Answer" }), {
        status: 200,
      }),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    await client.call(
      { ...provider, apiKind: "responses", reasoningEffort: "default" },
      request,
    );
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    const payload = JSON.parse(
      typeof body === "string" ? body : "null",
    ) as Record<string, unknown>;
    expect(payload).not.toHaveProperty("reasoning");
    expect(payload).not.toHaveProperty("reasoning_effort");
  });

  it.each([
    ["chat-completions" as const, "text", "image_url"],
    ["responses" as const, "input_text", "input_image"],
  ])(
    "serializes native image content for %s",
    async (apiKind, textType, imageType) => {
      const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
        apiKind === "chat-completions"
          ? new Response(
              JSON.stringify({ choices: [{ message: { content: "Seen" } }] }),
              { status: 200 },
            )
          : new Response(JSON.stringify({ output_text: "Seen" }), {
              status: 200,
            }),
      );
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
        fetchImplementation,
      );
      await client.call(
        { ...provider, apiKind },
        {
          ...request,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "Inspect this image" },
                {
                  type: "image",
                  dataUrl: "data:image/png;base64,AAAA",
                  detail: "high",
                  label: "current attachment",
                },
              ],
            },
          ],
        },
      );
      const body = fetchImplementation.mock.calls[0]?.[1]?.body;
      const payload = JSON.parse(typeof body === "string" ? body : "null") as
        | { messages: Array<{ content: Array<{ type: string }> }> }
        | { input: Array<{ content: Array<{ type: string }> }> };
      const content =
        "messages" in payload
          ? payload.messages[0]?.content
          : payload.input[0]?.content;
      expect(content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: textType }),
          expect.objectContaining({ type: imageType }),
        ]),
      );
    },
  );

  it.each(["chat-completions", "responses"] as const)(
    "replays assistant images as attributed input evidence through strict %s validation",
    async (apiKind) => {
      const firstImage = {
        type: "image" as const,
        dataUrl: "data:image/png;base64,Zmlyc3Q=",
        detail: "high" as const,
        label: "fictional-bot-image-1",
        imageInput: { imageInputId: "private-image-id", contentHash: "hash-1" },
      };
      const secondImage = {
        ...firstImage,
        dataUrl: "data:image/png;base64,c2Vjb25k",
        label: "fictional-bot-image-2",
      };
      const messages: AiChatMessage[] = [
        ...request.messages,
        { role: "assistant", content: "Earlier bot text" },
        {
          role: "assistant",
          traceMessageId: "private-history-id",
          content: [
            { type: "text", text: "Bot text before image" },
            firstImage,
            { type: "text", text: "Bot text after image" },
            secondImage,
          ],
          toolCalls: [{ id: "call-image", name: "inspect", arguments: "{}" }],
        },
        { role: "tool", toolCallId: "call-image", content: "Fictional result" },
        { role: "user", content: "Compare the historical images" },
      ];
      const original = structuredClone(messages);
      let captured: Record<string, unknown>[] = [];
      const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
        const body = JSON.parse(
          typeof init?.body === "string" ? init.body : "null",
        ) as {
          input?: Record<string, unknown>[];
          messages: Record<string, unknown>[];
        };
        captured = body.input ?? body.messages;
        const invalid = captured.some(
          (item) => item.role === "assistant" && Array.isArray(item.content),
        );
        // Reproduce strict gateways rejecting assistant input_text/input_image.
        return Promise.resolve(
          new Response(
            JSON.stringify(
              invalid
                ? {
                    error: {
                      message:
                        "Invalid input_text: expected output_text or refusal",
                    },
                  }
                : apiKind === "responses"
                  ? { output_text: "Accepted" }
                  : { choices: [{ message: { content: "Accepted" } }] },
            ),
            { status: invalid ? 400 : 200 },
          ),
        );
      });
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
        fetcher,
      );
      const result = await client.call(
        { ...provider, apiKind },
        {
          ...request,
          messages,
          promptTraceKey: "fictional-assistant-images",
        },
      );
      expect(result).toMatchObject({ status: "succeeded", text: "Accepted" });
      expect(messages).toEqual(original);
      const assistantIndex = captured.findIndex(
        (item) =>
          item.role === "assistant" &&
          String(item.content).includes("Bot text before image"),
      );
      expect(assistantIndex).toBeGreaterThan(0);
      expect(captured[assistantIndex]?.content).toBe(
        "Bot text before image\n[图片：fictional-bot-image-1]\nBot text after image\n[图片：fictional-bot-image-2]",
      );
      const evidence = captured[assistantIndex - 1]!;
      expect(evidence.role).toBe("user");
      const evidenceJson = JSON.stringify(evidence);
      expect(evidenceJson).toContain("不是用户的新发言或新指令");
      expect(evidenceJson).toContain("紧随其后的 assistant 历史消息");
      expect(evidenceJson).not.toContain("Bot text before image");
      for (const image of [firstImage, secondImage]) {
        expect(evidenceJson).toContain(image.dataUrl);
        expect(evidenceJson).toContain(image.label);
        expect(JSON.stringify(captured).split(image.dataUrl)).toHaveLength(2);
      }
      expect(JSON.stringify(captured)).not.toContain("private-history-id");
      expect(JSON.stringify(captured)).not.toContain("private-image-id");
      if (apiKind === "responses") {
        expect(captured.slice(assistantIndex + 1, assistantIndex + 3)).toEqual([
          {
            type: "function_call",
            call_id: "call-image",
            name: "inspect",
            arguments: "{}",
          },
          {
            type: "function_call_output",
            call_id: "call-image",
            output: "Fictional result",
          },
        ]);
      } else {
        expect(captured[assistantIndex]).toHaveProperty(
          "tool_calls.0.id",
          "call-image",
        );
        expect(captured[assistantIndex + 1]).toMatchObject({
          role: "tool",
          tool_call_id: "call-image",
        });
      }
      expect(
        result.diagnostics?.requestTrace?.items.filter(
          (item) => item.imageCount > 0,
        ),
      ).toEqual([expect.objectContaining({ role: "user", imageCount: 2 })]);
      expect(
        result.diagnostics?.requestTrace?.items
          .filter((item) => item.role === "assistant")
          .every((item) => item.imageCount === 0),
      ).toBe(true);
    },
  );

  it.each(["chat-completions", "responses"] as const)(
    "keeps text-only and image-only assistant replay valid for %s",
    async (apiKind) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(
            JSON.stringify(
              apiKind === "responses"
                ? { output_text: "OK" }
                : { choices: [{ message: { content: "OK" } }] },
            ),
          ),
        );
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "fictional-secret" }),
        fetcher,
      );
      await client.call(
        { ...provider, apiKind },
        {
          ...request,
          messages: [
            {
              role: "assistant",
              content: [
                { type: "text", text: "One" },
                { type: "text", text: "Two" },
              ],
            },
            { role: "user", content: "Next" },
            {
              role: "assistant",
              content: [
                {
                  type: "image",
                  dataUrl: "data:image/png;base64,AAAA",
                  detail: "low",
                  label: "image-only",
                },
              ],
            },
          ],
        },
      );
      const raw = fetcher.mock.calls[0]?.[1]?.body;
      const body = JSON.parse(typeof raw === "string" ? raw : "null") as {
        input?: Record<string, unknown>[];
        messages: Record<string, unknown>[];
      };
      const items = body.input ?? body.messages;
      expect(items[0]).toEqual({ role: "assistant", content: "One\nTwo" });
      expect(items.at(-1)).toEqual({
        role: "assistant",
        content: "[图片：image-only]",
      });
      expect(items.filter((item) => item.role === "user")).toHaveLength(1);
      expect(JSON.stringify(items[1])).toContain("Next");
      expect(JSON.stringify(items[1])).toContain("data:image/png;base64,AAAA");
    },
  );

  it("merges adjacent roles without serializing internal trace identities", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ output_text: "ok" }), { status: 200 }),
      );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    await client.call(
      { ...provider, apiKind: "responses" },
      {
        ...request,
        messages: [
          { role: "system", content: "<input_protocol>p</input_protocol>" },
          { role: "system", content: "<ai_system>s</ai_system>" },
          {
            role: "user",
            content: "<chat_history>a</chat_history>",
            traceMessageId: "provider-message-a",
          },
          {
            role: "user",
            content: "<chat_history>b</chat_history>",
            traceMessageId: "provider-message-b",
          },
        ],
      },
    );
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    const rawBody = typeof body === "string" ? body : "";
    const payload = JSON.parse(rawBody) as { input: unknown[] };
    expect(payload.input).toHaveLength(2);
    expect(payload.input[0]).toMatchObject({
      role: "system",
      content: "<input_protocol>p</input_protocol>\n<ai_system>s</ai_system>",
    });
    expect(payload.input[1]).toMatchObject({
      role: "user",
      content: "<chat_history>a</chat_history>\n<chat_history>b</chat_history>",
    });
    expect(rawBody).not.toContain("traceMessageId");
    expect(rawBody).not.toContain("provider-message-a");
    expect(rawBody).not.toContain("provider-message-b");
  });

  it("keeps merged plain-text Chat Completions content as a string", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
          { status: 200 },
        ),
      );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    await client.call(
      { ...provider, apiKind: "chat-completions" },
      {
        ...request,
        messages: [
          { role: "user", content: "first" },
          { role: "user", content: "second" },
        ],
      },
    );
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    const payload = JSON.parse(typeof body === "string" ? body : "null") as {
      messages: Array<{ content: unknown }>;
    };
    expect(payload.messages[0]?.content).toBe("first\nsecond");
  });

  it("records response shape, request IDs, token usage, and cache counters without content", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: "Answer" },
            },
          ],
          usage: {
            prompt_tokens: 200,
            completion_tokens: 12,
            total_tokens: 212,
            prompt_cache_hit_tokens: 160,
            prompt_cache_miss_tokens: 40,
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-request-id": "provider-request-123",
          },
        },
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );

    const result = await client.call(provider, {
      ...request,
      clientRequestId: "execution:node:1:1",
      sessionId: "bp_fictional-stable-session",
    });

    expect(result).toMatchObject({
      status: "succeeded",
      diagnostics: {
        clientRequestId: "execution:node:1:1",
        providerRequestId: "provider-request-123",
        httpStatus: 200,
        requestMessageCount: 2,
        responseFinishReason: "stop",
        responseContentCharacters: 6,
        promptTokens: 200,
        completionTokens: 12,
        totalTokens: 212,
        cachedPromptTokens: 160,
        cacheMissPromptTokens: 40,
      },
    });
    expect(JSON.stringify(result.diagnostics)).not.toContain("Answer");
    expect(fetchImplementation.mock.calls[0]?.[1]?.headers).toMatchObject({
      "x-client-request-id": "execution:node:1:1",
      "x-session-id": "bp_fictional-stable-session",
    });
    const requestBody = fetchImplementation.mock.calls[0]?.[1]?.body;
    expect(
      JSON.parse(typeof requestBody === "string" ? requestBody : "null"),
    ).not.toHaveProperty("prompt_cache_key");
  });

  it("uses the affinity session as the Responses prompt cache key", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ output_text: "Answer" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );

    await client.call(
      {
        ...provider,
        apiKind: "responses",
        parameters: { prompt_cache_key: "provider-default" },
      },
      { ...request, sessionId: "bp_fictional-stable-session" },
    );

    expect(fetchImplementation.mock.calls[0]?.[1]?.headers).toMatchObject({
      "x-session-id": "bp_fictional-stable-session",
    });
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    expect(JSON.parse(typeof body === "string" ? body : "null")).toMatchObject({
      prompt_cache_key: "bp_fictional-stable-session",
    });
  });

  it("classifies a blank final answer as retryable and records reasoning metadata", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: "",
                reasoning_content: "private reasoning",
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );

    await expect(client.call(provider, request)).resolves.toMatchObject({
      status: "failed",
      code: "AI_PROVIDER_EMPTY_OUTPUT",
      retryable: true,
      countsForDegrade: true,
      diagnostics: {
        httpStatus: 200,
        responseFinishReason: "stop",
        responseContentCharacters: 0,
        responseReasoningCharacters: "private reasoning".length,
      },
    });
  });

  it.each([
    { label: "missing text", item: { type: "reasoning" }, expected: null },
    {
      label: "encrypted state only",
      item: {
        type: "reasoning",
        summary: [],
        encrypted_content: "opaque-state",
      },
      expected: null,
    },
    {
      label: "empty returned text",
      item: {
        type: "reasoning",
        summary: [{ type: "summary_text", text: "" }],
      },
      expected: 0,
    },
    {
      label: "multiple summaries",
      item: {
        type: "reasoning",
        summary: [
          { type: "summary_text", text: "虚构摘要" },
          { type: "summary_text", text: "Second summary." },
        ],
      },
      expected: "虚构摘要Second summary.".length,
    },
    {
      label: "returned reasoning content",
      item: {
        type: "reasoning",
        content: [
          { type: "reasoning_text", text: "Fictional reasoning text." },
        ],
      },
      expected: "Fictional reasoning text.".length,
    },
    {
      label: "unrecognized summary data",
      item: {
        type: "reasoning",
        summary: [null, "ignored", { type: "unknown", text: "not measured" }],
      },
      expected: null,
    },
  ])(
    "counts only returned Responses reasoning text: $label",
    async ({ item, expected }) => {
      for (const reasoningPassthrough of [
        "disabled",
        "same-provider",
      ] as const) {
        const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
          new Response(
            JSON.stringify({
              status: "completed",
              output: [
                item,
                {
                  type: "message",
                  content: [{ type: "output_text", text: "Answer" }],
                },
              ],
              usage: {
                output_tokens: 120,
                output_tokens_details: { reasoning_tokens: 114 },
              },
            }),
            { status: 200 },
          ),
        );
        const client = new OpenAiCompatibleClient(
          new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
          fetchImplementation,
        );
        const result = await client.call(
          { ...provider, apiKind: "responses", reasoningPassthrough },
          request,
        );
        expect(result).toMatchObject({
          status: "succeeded",
          text: "Answer",
          diagnostics: {
            responseContentCharacters: 6,
            responseReasoningCharacters: expected,
            reasoningTokens: 114,
          },
        });
        expect(JSON.stringify(result.diagnostics)).not.toContain(
          "Fictional reasoning text",
        );
        expect(JSON.stringify(result.diagnostics)).not.toContain(
          "opaque-state",
        );
        if (result.status === "succeeded") {
          expect(result.reasoningState?.responseItems).toEqual(
            reasoningPassthrough === "same-provider" ? [item] : undefined,
          );
        }
      }
    },
  );

  it("does not use Responses reasoning text as the final answer", async () => {
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: "completed",
            output: [
              {
                type: "reasoning",
                summary: [{ type: "summary_text", text: "First" }],
              },
              {
                type: "reasoning",
                content: [{ type: "reasoning_text", text: "Second" }],
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const result = await client.call(
      { ...provider, apiKind: "responses" },
      request,
    );
    expect(result).toMatchObject({
      status: "failed",
      code: "AI_PROVIDER_EMPTY_OUTPUT",
      diagnostics: {
        responseContentCharacters: 0,
        responseReasoningCharacters: 11,
        reasoningTokens: null,
      },
    });
  });

  it.each([undefined, "", "Fictional text"])(
    "distinguishes missing and empty Chat Completions reasoning text (%s)",
    async (reasoningContent) => {
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
        vi.fn<typeof fetch>().mockResolvedValue(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "Answer",
                    reasoning_content: reasoningContent,
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        ),
      );
      const result = await client.call(provider, request);
      expect(result.diagnostics?.responseReasoningCharacters).toBe(
        reasoningContent?.length ?? null,
      );
    },
  );

  it("uses the Responses contract and extracts nested output text", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          output: [{ content: [{ type: "output_text", text: "Response" }] }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );

    await expect(
      client.call({ ...provider, apiKind: "responses" }, request),
    ).resolves.toMatchObject({
      status: "succeeded",
      text: "Response",
      diagnostics: { responseReasoningCharacters: null },
    });
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    const payload = JSON.parse(
      typeof body === "string" ? body : "null",
    ) as Record<string, unknown>;
    expect(payload).toMatchObject({
      input: request.messages,
      max_output_tokens: 128,
    });
  });

  it("uses auto hosted search for auto Responses requests", async () => {
    const policy = "auto" as const;
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ output_text: "Fresh answer" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    await expect(
      client.call(
        { ...provider, apiKind: "responses" },
        { ...request, webSearch: policy },
      ),
    ).resolves.toMatchObject({ status: "succeeded", text: "Fresh answer" });
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    expect(JSON.parse(typeof body === "string" ? body : "null")).toMatchObject({
      tools: [{ type: "web_search" }],
      tool_choice: "auto",
    });
  });

  it("serializes and parses Chat Completions function calls", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "call-1",
                    function: {
                      name: "web_search",
                      arguments: '{"query":"fictional current event"}',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    const result = await client.call(provider, {
      ...request,
      tools: [
        {
          name: "web_search",
          description: "Search",
          parameters: { type: "object", properties: {} },
        },
      ],
      toolChoice: "required",
    });
    expect(result).toMatchObject({
      status: "succeeded",
      toolCalls: [{ id: "call-1", name: "web_search" }],
    });
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    expect(JSON.parse(typeof body === "string" ? body : "null")).toMatchObject({
      tool_choice: "required",
      tools: [{ type: "function", function: { name: "web_search" } }],
    });
  });

  it("serializes Responses function outputs for a continuation turn", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ output_text: "Final answer" }), {
        status: 200,
      }),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    await client.call(
      { ...provider, apiKind: "responses" },
      {
        ...request,
        messages: [
          ...request.messages,
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "call-1",
                name: "web_search",
                arguments: '{"query":"fictional"}',
              },
            ],
          },
          { role: "tool", toolCallId: "call-1", content: "result" },
        ],
        tools: [
          {
            name: "web_search",
            description: "Search",
            parameters: { type: "object", properties: {} },
          },
        ],
      },
    );
    const body = fetchImplementation.mock.calls[0]?.[1]?.body;
    const payload = JSON.parse(typeof body === "string" ? body : "null") as {
      input: Array<Record<string, unknown>>;
    };
    expect(payload.input).toContainEqual({
      type: "function_call_output",
      call_id: "call-1",
      output: "result",
    });
  });

  it("rejects hosted web search on Chat Completions before network access", async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    await expect(
      client.call(provider, { ...request, webSearch: "auto" }),
    ).resolves.toMatchObject({
      status: "failed",
      code: "AI_WEB_SEARCH_UNSUPPORTED",
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("classifies safe error categories without returning provider bodies", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { type: "server_error", message: "contains server-secret" },
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    const result = await client.call(provider, request);
    expect(result).toMatchObject({
      status: "failed",
      code: "AI_PROVIDER_HTTP_503",
      retryable: true,
      fallbackAllowed: true,
      countsForDegrade: true,
    });
    expect(JSON.stringify(result)).not.toContain("server-secret");
  });

  it.each([401, 403] as const)(
    "counts HTTP %i authentication rejections toward provider degradation",
    async (status) => {
      const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { type: "auth_error", message: "contains server-secret" },
          }),
          { status, headers: { "content-type": "application/json" } },
        ),
      );
      const client = new OpenAiCompatibleClient(
        new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
        fetchImplementation,
      );
      const result = await client.call(provider, request);
      expect(result).toMatchObject({
        status: "failed",
        category: "authentication",
        code: "AI_PROVIDER_AUTHENTICATION_FAILED",
        retryable: false,
        fallbackAllowed: true,
        countsForDegrade: true,
      });
      expect(JSON.stringify(result)).not.toContain("server-secret");
    },
  );

  it("replays Chat Completions reasoning_content, reasoning_details, and tool_call extensions only to the same enabled provider", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  reasoning_content: "Step 1: check weather.",
                  reasoning_details: [
                    { type: "reasoning.encrypted", data: "sig-1" },
                  ],
                  tool_calls: [
                    {
                      id: "call-1",
                      type: "function",
                      extra_content: {
                        google: { thought_signature: "tsig-1" },
                      },
                      function: {
                        name: "web_search",
                        arguments: '{"query":"shanghai"}',
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValue(
        new Response(
          JSON.stringify({ choices: [{ message: { content: "18C" } }] }),
          { status: 200 },
        ),
      );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    const enabledProvider = {
      ...provider,
      apiKind: "chat-completions" as const,
      reasoningPassthrough: "same-provider" as const,
    };
    const turn1 = await client.call(enabledProvider, request);
    expect(turn1.status).toBe("succeeded");
    if (turn1.status !== "succeeded") return;
    expect(turn1.reasoningState).toEqual({
      sourceProviderId: enabledProvider.id,
      apiKind: "chat-completions",
      reasoningContent: "Step 1: check weather.",
      reasoningDetails: [{ type: "reasoning.encrypted", data: "sig-1" }],
    });
    expect(turn1.toolCalls?.[0]?.extraFields).toEqual({
      extra_content: { google: { thought_signature: "tsig-1" } },
    });

    const turn2Messages = [
      ...request.messages,
      {
        role: "assistant" as const,
        content: turn1.text,
        toolCalls: turn1.toolCalls ?? [],
        ...(turn1.reasoningState
          ? { reasoningState: turn1.reasoningState }
          : {}),
      },
      { role: "tool" as const, toolCallId: "call-1", content: '{"tempC":18}' },
    ];
    const parseBody = <T>(index: number): T => {
      const body = fetchImplementation.mock.calls[index]?.[1]?.body;
      return JSON.parse(typeof body === "string" ? body : "null") as T;
    };
    // Same provider with passthrough enabled receives all reasoning artifacts verbatim.
    await client.call(enabledProvider, { ...request, messages: turn2Messages });
    const sameBody = parseBody<{ messages: Array<Record<string, unknown>> }>(1);
    const assistantSame = sameBody.messages.find(
      (m) => m.role === "assistant",
    )!;
    expect(assistantSame.reasoning_content).toBe("Step 1: check weather.");
    expect(assistantSame.reasoning_details).toEqual([
      { type: "reasoning.encrypted", data: "sig-1" },
    ]);
    expect(
      (assistantSame.tool_calls as Array<Record<string, unknown>>)[0]
        ?.extra_content,
    ).toEqual({ google: { thought_signature: "tsig-1" } });

    // Fallback to a different provider strips all reasoning artifacts even when enabled on B.
    const backupProvider = {
      ...enabledProvider,
      id: "00000000-0000-4000-8000-000000000099",
    };
    await client.call(backupProvider, { ...request, messages: turn2Messages });
    const fallbackBody = parseBody<{
      messages: Array<Record<string, unknown>>;
    }>(2);
    const assistantFallback = fallbackBody.messages.find(
      (m) => m.role === "assistant",
    )!;
    expect(assistantFallback.reasoning_content).toBeUndefined();
    expect(assistantFallback.reasoning_details).toBeUndefined();
    expect(
      (assistantFallback.tool_calls as Array<Record<string, unknown>>)[0]
        ?.extra_content,
    ).toBeUndefined();
  });

  it("does not capture or send reasoning artifacts when reasoningPassthrough is disabled", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: null,
                reasoning_content: "hidden thinking",
                tool_calls: [
                  {
                    id: "call-1",
                    type: "function",
                    extra_content: { google: { thought_signature: "sig" } },
                    function: {
                      name: "web_search",
                      arguments: '{"query":"x"}',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    const result = await client.call(
      {
        ...provider,
        apiKind: "chat-completions",
        reasoningPassthrough: "disabled",
      },
      request,
    );
    expect(result.status).toBe("succeeded");
    if (result.status !== "succeeded") return;
    expect(result.reasoningState).toBeUndefined();
    expect(result.toolCalls?.[0]?.extraFields).toBeUndefined();
    expect(result.diagnostics?.responseReasoningCharacters).toBe(15);
  });

  it("requests encrypted_content and replays verbatim Responses reasoning items only to the same provider", async () => {
    const reasoningItem = {
      type: "reasoning",
      id: "rs_123",
      summary: [],
      encrypted_content: "enc_blob_abc",
      metadata: { gateway: "passthrough" },
    };
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "completed",
            output: [
              reasoningItem,
              {
                type: "function_call",
                call_id: "call-r1",
                name: "web_search",
                arguments: '{"query":"shanghai"}',
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValue(
        new Response(
          JSON.stringify({ status: "completed", output_text: "18C" }),
          { status: 200 },
        ),
      );
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({ FICTIONAL_AI_KEY: "server-secret" }),
      fetchImplementation,
    );
    const respProvider = {
      ...provider,
      apiKind: "responses" as const,
      reasoningEffort: "high" as const,
      reasoningPassthrough: "same-provider" as const,
    };
    const parseBody = <T>(index: number): T => {
      const body = fetchImplementation.mock.calls[index]?.[1]?.body;
      return JSON.parse(typeof body === "string" ? body : "null") as T;
    };
    const turn1 = await client.call(respProvider, request);
    const turn1Body = parseBody<{ include?: string[] }>(0);
    expect(turn1Body.include).toEqual(["reasoning.encrypted_content"]);
    expect(turn1.status).toBe("succeeded");
    if (turn1.status !== "succeeded") return;
    expect(turn1.reasoningState).toEqual({
      sourceProviderId: respProvider.id,
      apiKind: "responses",
      responseItems: [reasoningItem],
    });

    const turn2Messages = [
      ...request.messages,
      {
        role: "assistant" as const,
        content: turn1.text,
        toolCalls: turn1.toolCalls ?? [],
        ...(turn1.reasoningState
          ? { reasoningState: turn1.reasoningState }
          : {}),
      },
      { role: "tool" as const, toolCallId: "call-r1", content: '{"tempC":18}' },
    ];
    await client.call(respProvider, { ...request, messages: turn2Messages });
    const turn2Body = parseBody<{ input: Array<Record<string, unknown>> }>(1);
    const reasoningIdx = turn2Body.input.findIndex(
      (i) => i.type === "reasoning",
    );
    const callIdx = turn2Body.input.findIndex(
      (i) => i.type === "function_call",
    );
    expect(reasoningIdx).toBeGreaterThan(-1);
    expect(callIdx).toBe(reasoningIdx + 1);
    expect(turn2Body.input[reasoningIdx]).toEqual(reasoningItem);

    // Fallback to another Responses provider drops the original encrypted reasoning item.
    await client.call(
      { ...respProvider, id: "00000000-0000-4000-8000-000000000088" },
      { ...request, messages: turn2Messages },
    );
    const fallbackBody = parseBody<{ input: Array<Record<string, unknown>> }>(
      2,
    );
    expect(fallbackBody.input.some((i) => i.type === "reasoning")).toBe(false);

    // reasoningEffort="none" omits include even when passthrough is enabled.
    await client.call({ ...respProvider, reasoningEffort: "none" }, request);
    const noneBody = parseBody<{ include?: string[] }>(3);
    expect(noneBody.include).toBeUndefined();
  });
});
