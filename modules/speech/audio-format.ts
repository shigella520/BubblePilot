import type { MessageAttachment } from "../ingestion/index.js";
import type { AudioFormat } from "./asr-types.js";

const audioExtensions = new Set([
  "caf",
  "wav",
  "ogg",
  "oga",
  "opus",
  "mp3",
  "m4a",
  "amr",
  "flac",
  "aac",
  "webm",
]);

/**
 * Metadata-only audio candidate test used for trigger matching and the node's
 * attachment selection. The real container is verified after download.
 */
export function isAudioCandidate(attachment: MessageAttachment): boolean {
  const mime = attachment.mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("audio/")) return true;
  const extension =
    attachment.fileName?.split(".").at(-1)?.trim().toLowerCase() ?? "";
  return (
    (mime === "" || mime === "application/octet-stream") &&
    audioExtensions.has(extension)
  );
}

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0) {
  return prefix.every((value, index) => bytes[at + index] === value);
}
const ascii = (value: string) => [...value].map((c) => c.charCodeAt(0));

/** Detects the container from magic bytes; extension and MIME are never trusted. */
export function sniffAudioFormat(bytes: Uint8Array): AudioFormat | null {
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WAVE"), 8))
    return "wav";
  if (startsWith(bytes, ascii("caff"))) return "caf";
  if (startsWith(bytes, ascii("OggS"))) return "ogg";
  if (startsWith(bytes, ascii("fLaC"))) return "flac";
  if (startsWith(bytes, ascii("#!AMR"))) return "amr";
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return "webm";
  if (startsWith(bytes, ascii("ftyp"), 4)) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    return ["M4A ", "M4B ", "mp42", "isom", "mp41", "3gp4", "3gp5"].includes(
      brand,
    )
      ? "m4a"
      : null;
  }
  if (startsWith(bytes, ascii("ID3"))) return "mp3";
  if (bytes[0] === 0xff && bytes[1] !== undefined) {
    // MPEG audio frame sync: layer III → mp3, layer "00" → ADTS AAC.
    if ((bytes[1] & 0xe0) !== 0xe0) return null;
    return (bytes[1] & 0x06) === 0 ? "aac" : "mp3";
  }
  return null;
}

const audioMimeTypes: Record<AudioFormat, string> = {
  wav: "audio/wav",
  caf: "audio/x-caf",
  ogg: "audio/ogg",
  flac: "audio/flac",
  amr: "audio/amr",
  webm: "audio/webm",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  aac: "audio/aac",
};

/** Maps a magic-byte-verified audio container format to its HTTP Content-Type. */
export function audioFormatMimeType(format: AudioFormat): string {
  return audioMimeTypes[format];
}
