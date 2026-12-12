import { sha256 } from "../shared/canonical-json.js";
import type { AttachmentDownloader } from "../attachments/index.js";
import type { MessageAttachment } from "../ingestion/index.js";
import { AsrError, type AsrUsage } from "./asr-types.js";
import type { AsrProviderService } from "./asr-providers.js";
import { sniffAudioFormat } from "./audio-format.js";
import type { TranscriptRepository } from "./transcript-repository.js";

export interface TranscriptionInput {
  /** Administrator-defined speech recognition service selected by the node. */
  asrProviderId: string;
  provider: string;
  providerChatId: string;
  providerMessageId: string;
  attachment: MessageAttachment;
  attachmentIndex: number;
  signal: AbortSignal;
}

export type TranscriptionOutcome =
  | {
      status: "succeeded";
      text: string;
      textKind: "polished" | "raw";
      origin: "provider" | "reused";
      provider: string;
      model: string;
      requestId: string | null;
      usage: AsrUsage | null;
      audioFormat: string | null;
      audioBytes: number | null;
      attemptCount: number;
    }
  | {
      status: "no-speech";
      origin: "provider" | "reused";
      provider: string;
      model: string;
      requestId: string | null;
      audioFormat: string | null;
      audioBytes: number | null;
      attemptCount: number;
    };

const waitStepMs = 500;

/**
 * Owns authorization, attachment retrieval, format checks, result reuse,
 * concurrent claim and persistence. Callers see only the unified outcome or
 * an AsrError; vendor protocol details stay in the adapter.
 */
export class TranscriptionService {
  constructor(
    private readonly providers: AsrProviderService,
    private readonly transcripts: TranscriptRepository,
    private readonly downloader: AttachmentDownloader,
  ) {}

  async transcribe(input: TranscriptionInput): Promise<TranscriptionOutcome> {
    const settings = await this.providers.resolve(input.asrProviderId);
    if (settings === null || !settings.enabled)
      throw new AsrError("ASR_NOT_CONFIGURED");
    const source = await this.transcripts.findSource({
      provider: input.provider,
      providerChatId: input.providerChatId,
      providerMessageId: input.providerMessageId,
      providerAttachmentId: input.attachment.providerAttachmentId,
    });
    if (source === null) throw new AsrError("ASR_SOURCE_UNAVAILABLE");
    const provider = this.providers.adapter(settings);
    const leaseMs = settings.requestTimeoutMs * 2 + 30_000;
    const claimInput = {
      messageId: source.messageId,
      providerAttachmentId: input.attachment.providerAttachmentId,
      attachmentIndex: input.attachmentIndex,
      fingerprint: this.providers.fingerprint(settings),
      asrProviderId: settings.id,
      provider: provider.provider,
      model: provider.model,
      leaseMs,
    };
    // A concurrent execution may already own this audio; wait for it within
    // one request budget instead of paying for a second recognition.
    const deadline = Date.now() + settings.requestTimeoutMs + 10_000;
    let claim = await this.transcripts.claim(claimInput);
    while (claim.status === "busy" && Date.now() < deadline) {
      await abortableDelay(waitStepMs, input.signal);
      claim = await this.transcripts.claim(claimInput);
    }
    if (claim.status === "busy") throw new AsrError("ASR_IN_PROGRESS");
    if (claim.status === "existing") {
      const row = claim.row;
      if (row.status === "succeeded" && row.text && row.textKind)
        return {
          status: "succeeded",
          text: row.text,
          textKind: row.textKind,
          origin: "reused",
          provider: row.provider,
          model: row.model,
          requestId: row.requestId,
          usage: row.usage,
          audioFormat: row.audioFormat,
          audioBytes: row.audioBytes,
          attemptCount: row.attemptCount,
        };
      if (row.status === "no-speech")
        return {
          status: "no-speech",
          origin: "reused",
          provider: row.provider,
          model: row.model,
          requestId: row.requestId,
          audioFormat: row.audioFormat,
          audioBytes: row.audioBytes,
          attemptCount: row.attemptCount,
        };
      throw new AsrError("ASR_RESPONSE_INVALID");
    }

    const startedAt = Date.now();
    const owned = { id: claim.id, leaseToken: claim.leaseToken };
    try {
      const bytes = await this.download(
        input.attachment,
        settings.maxAudioBytes,
        settings.requestTimeoutMs,
        input.signal,
      );
      const format = sniffAudioFormat(bytes);
      if (format === null || !provider.capabilities().formats.includes(format))
        throw new AsrError("ASR_AUDIO_FORMAT_UNSUPPORTED");
      const contentHash = sha256(Buffer.from(bytes).toString("base64"));
      const result = await provider.transcribe({
        audio: { bytes, format, contentHash },
        polish: settings.polish,
        vocabulary: settings.vocabulary,
        signal: input.signal,
      });
      const persisted = await this.transcripts.complete({
        ...owned,
        status: result.status,
        text: result.status === "succeeded" ? result.text : null,
        textKind: result.status === "succeeded" ? result.textKind : null,
        audioContentHash: contentHash,
        audioFormat: format,
        audioBytes: bytes.byteLength,
        requestId: result.requestId,
        usage: result.status === "succeeded" ? result.usage : null,
        durationMs: Date.now() - startedAt,
      });
      // The message was edited, retracted or redacted meanwhile: the trigger
      // removed the row, so this text must not be exposed.
      if (!persisted) throw new AsrError("ASR_SOURCE_UNAVAILABLE");
      return result.status === "succeeded"
        ? {
            ...result,
            origin: "provider",
            audioFormat: format,
            audioBytes: bytes.byteLength,
            attemptCount: claim.attemptCount,
          }
        : {
            ...result,
            origin: "provider",
            audioFormat: format,
            audioBytes: bytes.byteLength,
            attemptCount: claim.attemptCount,
          };
    } catch (error) {
      const asr =
        error instanceof AsrError
          ? error
          : new AsrError("ASR_RESPONSE_INVALID", { cause: error });
      await this.transcripts
        .fail({
          ...owned,
          errorCode: asr.code,
          durationMs: Date.now() - startedAt,
        })
        .catch(() => undefined);
      throw asr;
    }
  }

  private async download(
    attachment: MessageAttachment,
    maxBytes: number,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    if (attachment.sizeBytes !== null && attachment.sizeBytes > maxBytes)
      throw new AsrError("ASR_AUDIO_TOO_LARGE");
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    let response: Response;
    try {
      response = await this.downloader.download(
        attachment.providerAttachmentId,
        combined,
        { original: true },
      );
    } catch (error) {
      if (signal.aborted) throw new AsrError("ASR_CANCELLED");
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      throw new AsrError(
        code === "ATTACHMENT_UNAVAILABLE"
          ? "ASR_SOURCE_UNAVAILABLE"
          : "ASR_AUDIO_DOWNLOAD_FAILED",
        { cause: error },
      );
    }
    const reader: ReadableStreamDefaultReader<Uint8Array> | undefined =
      response.body?.getReader();
    if (!reader) throw new AsrError("ASR_AUDIO_DOWNLOAD_FAILED");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new AsrError("ASR_AUDIO_TOO_LARGE");
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof AsrError) throw error;
      if (signal.aborted) throw new AsrError("ASR_CANCELLED");
      throw new AsrError("ASR_AUDIO_DOWNLOAD_FAILED", { cause: error });
    }
    if (size === 0) throw new AsrError("ASR_AUDIO_FORMAT_UNSUPPORTED");
    return new Uint8Array(Buffer.concat(chunks));
  }
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AsrError("ASR_CANCELLED"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AsrError("ASR_CANCELLED"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
