import { describe, expect, it, vi } from "vitest";

import { AsrError } from "../modules/speech/asr-types.js";
import { DashScopeAsrProvider } from "../modules/speech/dashscope-asr-provider.js";
import { silentProbeWav } from "../modules/speech/asr-providers.js";
import { sniffAudioFormat } from "../modules/speech/audio-format.js";

const fictionalKey = "sk-fictional-test-key";
const audio = {
  bytes: silentProbeWav(),
  format: "wav" as const,
  contentHash: "sha256:fictional",
};

function provider(response: () => Response | Promise<Response>) {
  const fetch = vi.fn((url: unknown, init?: RequestInit): Promise<Response> => {
    void url;
    void init;
    return Promise.resolve(response());
  });
  return {
    fetch,
    asr: new DashScopeAsrProvider({
      endpoint: "https://dashscope.example.test/ignored/path",
      model: "qwen-audio-3.1-asr-flash",
      apiKey: fictionalKey,
      timeoutMs: 5_000,
      fetch: fetch,
    }),
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("DashScope ASR adapter", () => {
  it("posts one non-streaming Base64 request with native polish and hot words", async () => {
    const { asr, fetch } = provider(() =>
      json(200, {
        request_id: "req-fictional",
        output: { text: "明天9点提醒我开会。" },
        usage: {
          duration: 5,
          input_tokens: 66,
          output_tokens: 7,
          total_tokens: 73,
        },
      }),
    );
    const result = await asr.transcribe({
      audio,
      polish: true,
      vocabulary: ["兰博", " "],
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      status: "succeeded",
      text: "明天9点提醒我开会。",
      textKind: "polished",
      provider: "dashscope",
      model: "qwen-audio-3.1-asr-flash",
      requestId: "req-fictional",
      usage: {
        durationSeconds: 5,
        inputTokens: 66,
        outputTokens: 7,
        totalTokens: 73,
      },
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://dashscope.example.test/api/v1/services/aigc/multimodal-generation/generation",
    );
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${fictionalKey}`);
    expect(headers).not.toHaveProperty("X-DashScope-SSE");
    const body = JSON.parse(init?.body as string) as {
      model: string;
      input: { messages: { content: { input_audio: { data: string } }[] }[] };
      parameters: Record<string, unknown>;
    };
    expect(body.model).toBe("qwen-audio-3.1-asr-flash");
    expect(body.parameters).toEqual({
      format: "wav",
      disfluency_removal_enabled: true,
      vocabulary: { 兰博: 4 },
    });
    expect(
      body.input.messages[0]!.content[0]!.input_audio.data.startsWith(
        "data:audio/wav;base64,UklGR",
      ),
    ).toBe(true);
  });

  it("maps the vendor no-words 400 to no-speech, not to a failure", async () => {
    const { asr } = provider(() =>
      json(400, {
        request_id: "req-silence",
        code: "CLIENT_ERROR",
        message: "ASR_RESPONSE_HAVE_NO_WORDS",
      }),
    );
    await expect(
      asr.transcribe({
        audio,
        polish: true,
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({ status: "no-speech", requestId: "req-silence" });
  });

  it.each([
    [
      401,
      { code: "InvalidApiKey", message: "Invalid API-key provided." },
      "ASR_AUTH_FAILED",
      false,
    ],
    [
      400,
      { code: "InvalidParameter", message: "Model not exist." },
      "ASR_MODEL_UNAVAILABLE",
      false,
    ],
    [
      400,
      { code: "CLIENT_ERROR", message: "OTHER" },
      "ASR_REQUEST_REJECTED",
      false,
    ],
    [
      400,
      { code: "Arrearage", message: "Account overdue" },
      "ASR_QUOTA_EXHAUSTED",
      false,
    ],
    [
      429,
      { code: "Throttling", message: "slow down" },
      "ASR_RATE_LIMITED",
      true,
    ],
    [503, { code: "ServiceUnavailable" }, "ASR_UPSTREAM_ERROR", true],
  ])(
    "maps HTTP %i errors without leaking the vendor message",
    async (status, body, code, retryable) => {
      const { asr } = provider(() => json(status, body));
      const error = await asr
        .transcribe({
          audio,
          polish: true,
          signal: new AbortController().signal,
        })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AsrError);
      expect(error).toMatchObject({ code, retryable });
      expect((error as Error).message).not.toContain(
        "message" in body ? body.message : "x",
      );
    },
  );

  it("rejects an empty successful transcript instead of inferring silence", async () => {
    const { asr } = provider(() => json(200, { output: { text: "  " } }));
    await expect(
      asr.transcribe({
        audio,
        polish: true,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "ASR_RESPONSE_INVALID" });
  });

  it("reports timeouts and connection failures as retryable", async () => {
    const timeout = new DashScopeAsrProvider({
      endpoint: "https://dashscope.example.test",
      model: "qwen-audio-3.1-asr-flash",
      apiKey: fictionalKey,
      timeoutMs: 20,
      fetch: (_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    });
    await expect(
      timeout.transcribe({
        audio,
        polish: true,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "ASR_TIMEOUT", retryable: true });
    const { asr } = provider(() => {
      throw new TypeError("fetch failed");
    });
    await expect(
      asr.transcribe({
        audio,
        polish: true,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "ASR_CONNECTION_FAILED", retryable: true });
  });

  it("falls back once to the Qwen3-ASR content shape in auto mode and parses its reply", async () => {
    const bodies: unknown[] = [];
    const fetch = vi.fn((url: unknown, init?: RequestInit) => {
      void url;
      const body = JSON.parse(init?.body as string) as {
        input: { messages: { content: Record<string, unknown>[] }[] };
      };
      bodies.push(body);
      const shape = body.input.messages[0]!.content[0]!;
      return Promise.resolve(
        "audio" in shape
          ? json(200, {
              request_id: "req-qwen3",
              output: {
                choices: [
                  {
                    message: {
                      content: [{ text: "明天嗯八点，不对，九点提醒我开会。" }],
                    },
                  },
                ],
              },
              usage: { duration: 5 },
            })
          : json(400, {
              code: "InvalidParameter",
              message:
                "<400> InternalError.Algo.InvalidParameter: Input should be a valid string: input.messages.0.content.str",
            }),
      );
    });
    const asr = new DashScopeAsrProvider({
      endpoint: "https://dashscope.example.test",
      model: "qwen3-asr-flash",
      apiKey: fictionalKey,
      timeoutMs: 5_000,
      fetch: fetch,
    });
    const result = await asr.transcribe({
      audio,
      polish: true,
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({
      status: "succeeded",
      text: "明天嗯八点，不对，九点提醒我开会。",
      textKind: "raw",
      model: "qwen3-asr-flash",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(bodies[1])).not.toContain(
      "disfluency_removal_enabled",
    );
    const pinned = new DashScopeAsrProvider({
      endpoint: "https://dashscope.example.test",
      model: "qwen3-asr-flash",
      apiKey: fictionalKey,
      timeoutMs: 5_000,
      requestFormat: "input-audio",
      fetch: fetch,
    });
    fetch.mockClear();
    await expect(
      pinned.transcribe({
        audio,
        polish: true,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "ASR_REQUEST_REJECTED" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses non-https endpoints", () => {
    expect(
      () =>
        new DashScopeAsrProvider({
          endpoint: "http://dashscope.example.test",
          model: "qwen-audio-3.1-asr-flash",
          apiKey: fictionalKey,
          timeoutMs: 1_000,
        }),
    ).toThrow();
  });
});

describe("audio container sniffing", () => {
  const bytes = (...parts: (string | number[])[]) =>
    new Uint8Array(
      parts.flatMap((p) =>
        typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p,
      ),
    );
  it.each([
    [silentProbeWav(), "wav"],
    [bytes("caff", [0, 1, 0, 0]), "caf"],
    [bytes("OggS", [0, 2]), "ogg"],
    [bytes([0, 0, 0, 0x20], "ftypM4A ", [0, 0]), "m4a"],
    [bytes("ID3", [4, 0]), "mp3"],
    [bytes([0xff, 0xfb, 0x90]), "mp3"],
    [bytes([0xff, 0xf1, 0x50]), "aac"],
    [bytes("#!AMR\n"), "amr"],
    [bytes("fLaC"), "flac"],
    [bytes("%PDF-1.7"), null],
    [bytes([0x89], "PNG"), null],
  ])("detects %#", (input, expected) => {
    expect(sniffAudioFormat(input)).toBe(expected);
  });
});
