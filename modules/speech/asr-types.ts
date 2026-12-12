/**
 * Application-owned ASR contract. It is not an industry API: each vendor
 * protocol gets its own adapter behind this interface, and workflow code never
 * sees vendor JSON, endpoints or credentials.
 */

export type AudioFormat =
  "wav" | "caf" | "ogg" | "mp3" | "m4a" | "amr" | "flac" | "aac" | "webm";

/** Authorized, size-checked and content-sniffed audio. Never a model-chosen path or URL. */
export interface PreparedAudio {
  bytes: Uint8Array;
  format: AudioFormat;
  contentHash: string;
}

export type PolishSupport = "unsupported" | "native-fixed" | "switchable";

export interface AsrCapabilities {
  formats: readonly AudioFormat[];
  maxDurationSeconds: number;
  vocabulary: boolean;
  polish: PolishSupport;
  rawTextWithPolish: boolean;
  segments: boolean;
}

export interface AsrRequest {
  audio: PreparedAudio;
  vocabulary?: readonly string[];
  polish: boolean;
  signal: AbortSignal;
}

export interface AsrUsage {
  durationSeconds: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export type AsrResult =
  | {
      status: "succeeded";
      text: string;
      textKind: "polished" | "raw";
      provider: string;
      model: string;
      requestId: string | null;
      usage: AsrUsage | null;
    }
  | {
      status: "no-speech";
      provider: string;
      model: string;
      requestId: string | null;
    };

export interface AsrProvider {
  readonly provider: string;
  readonly model: string;
  capabilities(): AsrCapabilities;
  transcribe(request: AsrRequest): Promise<AsrResult>;
}

export type AsrErrorCode =
  | "ASR_NOT_CONFIGURED"
  | "ASR_AUTH_FAILED"
  | "ASR_MODEL_UNAVAILABLE"
  | "ASR_QUOTA_EXHAUSTED"
  | "ASR_RATE_LIMITED"
  | "ASR_UPSTREAM_ERROR"
  | "ASR_TIMEOUT"
  | "ASR_CONNECTION_FAILED"
  | "ASR_REQUEST_REJECTED"
  | "ASR_RESPONSE_INVALID"
  | "ASR_CANCELLED"
  | "ASR_SOURCE_UNAVAILABLE"
  | "ASR_AUDIO_DOWNLOAD_FAILED"
  | "ASR_AUDIO_TOO_LARGE"
  | "ASR_AUDIO_FORMAT_UNSUPPORTED"
  | "ASR_IN_PROGRESS";

const retryable = new Set<AsrErrorCode>([
  "ASR_RATE_LIMITED",
  "ASR_UPSTREAM_ERROR",
  "ASR_TIMEOUT",
  "ASR_CONNECTION_FAILED",
  "ASR_AUDIO_DOWNLOAD_FAILED",
  "ASR_IN_PROGRESS",
]);

const messages: Record<AsrErrorCode, string> = {
  ASR_NOT_CONFIGURED: "语音识别服务未配置或未启用。",
  ASR_AUTH_FAILED: "语音识别 API Key 无效、已失效或与端点地域不匹配。",
  ASR_MODEL_UNAVAILABLE: "语音识别模型不存在或当前账号未开通。",
  ASR_QUOTA_EXHAUSTED: "语音识别账号欠费或额度不足。",
  ASR_RATE_LIMITED: "语音识别服务限流。",
  ASR_UPSTREAM_ERROR: "语音识别服务暂时不可用。",
  ASR_TIMEOUT: "语音识别请求超时，外部是否已完成识别未知。",
  ASR_CONNECTION_FAILED: "无法连接语音识别服务。",
  ASR_REQUEST_REJECTED: "语音识别服务拒绝了请求。",
  ASR_RESPONSE_INVALID: "语音识别服务返回了无法解释的响应。",
  ASR_CANCELLED: "语音识别已取消。",
  ASR_SOURCE_UNAVAILABLE: "语音消息已不可读（撤回、编辑、清理或无权访问）。",
  ASR_AUDIO_DOWNLOAD_FAILED: "下载语音附件失败。",
  ASR_AUDIO_TOO_LARGE: "语音附件超过大小上限。",
  ASR_AUDIO_FORMAT_UNSUPPORTED: "语音附件格式不受支持或与声明不符。",
  ASR_IN_PROGRESS: "同一条语音正在由其他执行识别。",
};

export class AsrError extends Error {
  readonly retryable: boolean;
  constructor(
    readonly code: AsrErrorCode,
    options?: ErrorOptions,
  ) {
    super(messages[code], options);
    this.name = "AsrError";
    this.retryable = retryable.has(code);
  }
}

export function asrErrorMessage(code: AsrErrorCode): string {
  return messages[code];
}
