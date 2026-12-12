import { z } from "zod";

import {
  AsrError,
  type AsrCapabilities,
  type AsrProvider,
  type AsrRequest,
  type AsrResult,
  type AudioFormat,
} from "./asr-types.js";

/** Suggested default; the model is administrator data, not a code constant. */
export const dashScopeDefaultModel = "qwen-audio-3.1-asr-flash";
export const dashScopeGenerationPath =
  "/api/v1/services/aigc/multimodal-generation/generation";

/** Data URI MIME types; DashScope requires `format` to match the real file. */
const mimeTypes: Record<AudioFormat, string> = {
  wav: "audio/wav",
  caf: "audio/x-caf",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  amr: "audio/amr",
  flac: "audio/flac",
  aac: "audio/aac",
  webm: "audio/webm",
};

const maxResponseBytes = 1_048_576;
const maxTextCharacters = 20_000;
/** Verified 2026-12-12: an empty or silent recording is HTTP 400 with this message. */
const noSpeechMessage = "ASR_RESPONSE_HAVE_NO_WORDS";

/**
 * Two request shapes share this endpoint (verified 2026-12-12):
 * - "input-audio": Qwen-Audio 3.1 (`{type:"input_audio",input_audio:{data}}`),
 *   text in `output.text`, supports `format`, hot words and native polish.
 * - "audio": Qwen3-ASR (`{audio:data}`), text in
 *   `output.choices[0].message.content[0].text`; polish is not supported.
 * "auto" sends input-audio first and switches once when the vendor rejects the
 * content shape during validation (before any recognition happens).
 */
export const dashScopeRequestFormats = [
  "auto",
  "input-audio",
  "audio",
] as const;
export type DashScopeRequestFormat = (typeof dashScopeRequestFormats)[number];
const contentShapeRejection =
  /Input should be a valid string: input\.messages\.\d+\.content/u;

const textOutput = z.string().max(maxTextCharacters).nullable().optional();
const successSchema = z.object({
  request_id: z.string().max(200).optional(),
  output: z.object({
    text: textOutput,
    choices: z
      .array(
        z.object({
          message: z.object({
            content: z.array(z.object({ text: textOutput })).max(20),
          }),
        }),
      )
      .max(5)
      .optional(),
  }),
  usage: z
    .object({
      duration: z.number().nonnegative().optional(),
      input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
      total_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
const errorSchema = z.object({
  request_id: z.string().max(200).optional(),
  code: z.string().max(200).optional(),
  message: z.string().max(2_000).optional(),
});

export interface DashScopeAsrOptions {
  endpoint: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  requestFormat?: DashScopeRequestFormat;
  fetch?: typeof fetch;
}

export function dashScopeEndpointUrl(endpoint: string): URL {
  const base = new URL(endpoint);
  if (base.protocol !== "https:" || base.username || base.password)
    throw new Error(
      "The ASR endpoint must be an https URL without credentials.",
    );
  return new URL(dashScopeGenerationPath, base.origin);
}

/**
 * Alibaba Cloud Model Studio (DashScope) multimodal-generation HTTP adapter.
 * Any model on this endpoint can be configured (verified:
 * qwen-audio-3.1-asr-flash, qwen3-asr-flash). Native polish is requested with
 * `disfluency_removal_enabled` only when enabled; with polish the vendor
 * returns only polished text, so no raw transcript is claimed. Models that do
 * not support the flag silently ignore it. No retries here: the workflow node
 * owns the single bounded retry policy.
 */
export class DashScopeAsrProvider implements AsrProvider {
  readonly provider = "dashscope";
  readonly model: string;
  private readonly url: URL;
  private readonly request: typeof fetch;

  constructor(private readonly options: DashScopeAsrOptions) {
    this.url = dashScopeEndpointUrl(options.endpoint);
    this.model = options.model;
    this.request = options.fetch ?? fetch;
  }

  capabilities(): AsrCapabilities {
    return {
      formats: Object.keys(mimeTypes) as AudioFormat[],
      maxDurationSeconds: 300,
      vocabulary: true,
      polish: "switchable",
      rawTextWithPolish: false,
      segments: false,
    };
  }

  requestBody(
    request: Omit<AsrRequest, "signal">,
    shape: Exclude<DashScopeRequestFormat, "auto"> = "input-audio",
  ): unknown {
    const data = `data:${mimeTypes[request.audio.format]};base64,${Buffer.from(
      request.audio.bytes,
    ).toString("base64")}`;
    if (shape === "audio")
      return {
        model: this.model,
        input: {
          messages: [{ role: "user", content: [{ audio: data }] }],
        },
        parameters: {},
      };
    const vocabulary = (request.vocabulary ?? []).filter(
      (term) => term.trim().length > 0,
    );
    return {
      model: this.model,
      input: {
        messages: [
          {
            role: "user",
            content: [{ type: "input_audio", input_audio: { data } }],
          },
        ],
      },
      parameters: {
        format: request.audio.format,
        ...(request.polish ? { disfluency_removal_enabled: true } : {}),
        ...(vocabulary.length
          ? {
              vocabulary: Object.fromEntries(
                vocabulary.map((term) => [term.trim(), 4]),
              ),
            }
          : {}),
      },
    };
  }

  async transcribe(request: AsrRequest): Promise<AsrResult> {
    request.signal.throwIfAborted();
    const configured = this.options.requestFormat ?? "auto";
    const first = configured === "audio" ? "audio" : "input-audio";
    try {
      return await this.send(request, first);
    } catch (error) {
      if (configured === "auto" && error instanceof ContentShapeRejected)
        return this.send(request, "audio");
      if (error instanceof ContentShapeRejected)
        throw new AsrError("ASR_REQUEST_REJECTED");
      throw error;
    }
  }

  private async send(
    request: AsrRequest,
    shape: Exclude<DashScopeRequestFormat, "auto">,
  ): Promise<AsrResult> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const signal = AbortSignal.any([request.signal, timeout]);
    let response: Response;
    try {
      response = await this.request(this.url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(this.requestBody(request, shape)),
      });
    } catch (error) {
      if (request.signal.aborted) throw new AsrError("ASR_CANCELLED");
      if (timeout.aborted) throw new AsrError("ASR_TIMEOUT");
      throw new AsrError("ASR_CONNECTION_FAILED", { cause: error });
    }
    let payload: unknown;
    try {
      payload = await readJson(response);
    } catch (error) {
      if (request.signal.aborted) throw new AsrError("ASR_CANCELLED");
      if (timeout.aborted) throw new AsrError("ASR_TIMEOUT");
      if (!response.ok) throw statusError(response.status, undefined);
      throw new AsrError("ASR_RESPONSE_INVALID", { cause: error });
    }
    if (!response.ok) {
      const parsed = errorSchema.safeParse(payload);
      const error = parsed.success ? parsed.data : {};
      if (response.status === 400 && error.message === noSpeechMessage)
        return {
          status: "no-speech",
          provider: this.provider,
          model: this.model,
          requestId: error.request_id ?? null,
        };
      if (
        response.status === 400 &&
        contentShapeRejection.test(error.message ?? "")
      )
        throw new ContentShapeRejected();
      throw statusError(response.status, error);
    }
    const parsed = successSchema.safeParse(payload);
    if (!parsed.success) throw new AsrError("ASR_RESPONSE_INVALID");
    const output = parsed.data.output;
    const text = (
      output.text ??
      output.choices?.[0]?.message.content
        .map((part) => part.text ?? "")
        .join("") ??
      ""
    ).trim();
    // Silence is reported as an error above; an empty success is not proof of silence.
    if (!text) throw new AsrError("ASR_RESPONSE_INVALID");
    const usage = parsed.data.usage;
    return {
      status: "succeeded",
      text,
      // Only the input-audio shape honours the polish flag.
      textKind: request.polish && shape === "input-audio" ? "polished" : "raw",
      provider: this.provider,
      model: this.model,
      requestId: parsed.data.request_id ?? null,
      usage: usage
        ? {
            durationSeconds: usage.duration ?? null,
            inputTokens: usage.input_tokens ?? null,
            outputTokens: usage.output_tokens ?? null,
            totalTokens: usage.total_tokens ?? null,
          }
        : null,
    };
  }
}

/** Internal signal: the vendor rejected the request content shape. */
class ContentShapeRejected extends Error {}

async function readJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxResponseBytes) {
    await response.body?.cancel();
    throw new Error("ASR response too large");
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined =
    response.body?.getReader();
  if (!reader) throw new Error("ASR response has no body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxResponseBytes) {
      await reader.cancel();
      throw new Error("ASR response too large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

function statusError(
  status: number,
  error:
    { code?: string | undefined; message?: string | undefined } | undefined,
): AsrError {
  if (status === 401 || status === 403) return new AsrError("ASR_AUTH_FAILED");
  if (status === 429) return new AsrError("ASR_RATE_LIMITED");
  if (status >= 500) return new AsrError("ASR_UPSTREAM_ERROR");
  if (error?.code === "Arrearage" || error?.code === "AllocationQuota")
    return new AsrError("ASR_QUOTA_EXHAUSTED");
  if (
    error?.code === "InvalidParameter" &&
    error.message === "Model not exist."
  )
    return new AsrError("ASR_MODEL_UNAVAILABLE");
  if (error?.code === "Throttling" || error?.code?.startsWith("Throttling."))
    return new AsrError("ASR_RATE_LIMITED");
  return new AsrError("ASR_REQUEST_REJECTED");
}
