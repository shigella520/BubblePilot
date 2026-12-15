import type { AttachmentDownloader } from "../attachments/index.js";
import type { MessageAttachment } from "../ingestion/index.js";
import { AsrError, type AudioFormat } from "./asr-types.js";
import { audioFormatMimeType, sniffAudioFormat } from "./audio-format.js";

export interface PlaybackAudio {
  bytes: Buffer;
  format: AudioFormat;
  mimeType: string;
}

const defaultPlaybackMaxBytes = 20 * 1024 * 1024;
const defaultPlaybackTimeoutMs = 30_000;

async function readBounded(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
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

async function tryDownload(
  downloader: AttachmentDownloader,
  attachment: MessageAttachment,
  original: boolean,
  maxBytes: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<PlaybackAudio> {
  if (
    original &&
    attachment.sizeBytes !== null &&
    attachment.sizeBytes > maxBytes
  ) {
    throw new AsrError("ASR_AUDIO_TOO_LARGE");
  }
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let response: Response;
  try {
    response = await downloader.download(
      attachment.providerAttachmentId,
      combined,
      { original },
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
  const bytes = await readBounded(response, maxBytes, signal);
  const format = sniffAudioFormat(bytes);
  if (format === null) throw new AsrError("ASR_AUDIO_FORMAT_UNSUPPORTED");
  return {
    bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    format,
    mimeType: audioFormatMimeType(format),
  };
}

/**
 * Fetches an authorized audio attachment for browser playback. Prefers the
 * gateway's browser-compatible rendition (`original=false`, e.g. CAF → MP3)
 * and falls back once to `original=true` when conversion is unavailable.
 */
export async function loadMessageAudioForPlayback(
  downloader: AttachmentDownloader,
  attachment: MessageAttachment,
  signal: AbortSignal,
  options: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<PlaybackAudio> {
  const maxBytes = options.maxBytes ?? defaultPlaybackMaxBytes;
  const timeoutMs = options.timeoutMs ?? defaultPlaybackTimeoutMs;
  try {
    return await tryDownload(
      downloader,
      attachment,
      false,
      maxBytes,
      timeoutMs,
      signal,
    );
  } catch (error) {
    if (
      error instanceof AsrError &&
      (error.code === "ASR_CANCELLED" ||
        error.code === "ASR_SOURCE_UNAVAILABLE" ||
        error.code === "ASR_AUDIO_TOO_LARGE")
    ) {
      throw error;
    }
    return tryDownload(
      downloader,
      attachment,
      true,
      maxBytes,
      timeoutMs,
      signal,
    );
  }
}
