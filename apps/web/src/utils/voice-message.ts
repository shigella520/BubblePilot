export interface VoiceTranscriptView {
  attachmentIndex: number;
  status: "succeeded" | "no-speech" | "failed";
  polishedText: string | null;
  textKind: "polished" | "raw" | null;
  provider: string;
  model: string;
  errorCode: string | null;
  completedAt: string | null;
}

export interface VoiceAttachmentCandidate {
  fileName: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  attachmentIndex?: number;
  isAudio?: boolean;
}

export interface VoiceMessageEntry {
  attachmentIndex: number;
  fileName: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  playable: boolean;
  transcript: VoiceTranscriptView | null;
}

export interface TranscriptionNodeSummary {
  status: string;
  reason: string | null;
  attachmentIndex: number | null;
  textKind: string | null;
  characters: number | null;
  origin: string | null;
  provider: string | null;
  model: string | null;
  audioFormat: string | null;
  audioBytes: number | null;
  errorCode: string | null;
}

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

export function isAudioAttachment(item: VoiceAttachmentCandidate): boolean {
  if (typeof item.isAudio === "boolean") return item.isAudio;
  const mime = item.mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("audio/")) return true;
  const extension =
    item.fileName?.split(".").at(-1)?.trim().toLowerCase() ?? "";
  return (
    (mime === "" || mime === "application/octet-stream") &&
    audioExtensions.has(extension)
  );
}

export function buildVoiceEntries(
  attachments: readonly VoiceAttachmentCandidate[] | undefined,
  transcripts: readonly VoiceTranscriptView[] | undefined,
): VoiceMessageEntry[] {
  const transcriptByIndex = new Map<number, VoiceTranscriptView>();
  for (const transcript of transcripts ?? []) {
    transcriptByIndex.set(transcript.attachmentIndex, transcript);
  }
  const entries = new Map<number, VoiceMessageEntry>();
  for (const [fallbackIndex, attachment] of (attachments ?? []).entries()) {
    const attachmentIndex = attachment.attachmentIndex ?? fallbackIndex;
    const isAudio = isAudioAttachment(attachment);
    const transcript = transcriptByIndex.get(attachmentIndex) ?? null;
    if (!isAudio && transcript === null) continue;
    entries.set(attachmentIndex, {
      attachmentIndex,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      playable: isAudio,
      transcript,
    });
  }
  for (const transcript of transcripts ?? []) {
    if (entries.has(transcript.attachmentIndex)) continue;
    entries.set(transcript.attachmentIndex, {
      attachmentIndex: transcript.attachmentIndex,
      fileName: null,
      mimeType: null,
      sizeBytes: null,
      playable: false,
      transcript,
    });
  }
  return [...entries.values()].sort(
    (a, b) => a.attachmentIndex - b.attachmentIndex,
  );
}

export function hasVoiceContent(
  attachments: readonly VoiceAttachmentCandidate[] | undefined,
  transcripts: readonly VoiceTranscriptView[] | undefined,
): boolean {
  return buildVoiceEntries(attachments, transcripts).length > 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function transcriptionNodeSummary(
  outputSummary: unknown,
): TranscriptionNodeSummary | null {
  const root = asRecord(outputSummary);
  const info = asRecord(root?.transcription);
  const status = asString(info?.status);
  if (!info || !status) return null;
  return {
    status,
    reason: asString(info.reason),
    attachmentIndex: asNumber(info.attachmentIndex),
    textKind: asString(info.textKind),
    characters: asNumber(info.characters),
    origin: asString(info.origin),
    provider: asString(info.provider),
    model: asString(info.model),
    audioFormat: asString(info.audioFormat),
    audioBytes: asNumber(info.audioBytes),
    errorCode: asString(info.errorCode),
  };
}

export function transcriptionStatusLabel(status: string): string {
  switch (status) {
    case "succeeded":
      return "识别成功";
    case "no-speech":
      return "无有效语音";
    case "not-applicable":
      return "未触发识别（非语音）";
    case "unsupported":
      return "不支持的音频附件";
    case "failed":
      return "识别失败";
    default:
      return status;
  }
}

export function transcriptionOriginLabel(origin: string | null): string {
  if (origin === "reused") return "复用已存结果";
  if (origin === "provider") return "实时调用 ASR";
  return "";
}
