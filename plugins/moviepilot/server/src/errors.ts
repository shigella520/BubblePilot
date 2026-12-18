export type MpErrorCode =
  | "MP_AUTH_FAILED"
  | "MP_NOT_FOUND"
  | "MP_TIMEOUT"
  | "MP_UNAVAILABLE"
  | "MP_UPSTREAM_ERROR"
  | "MP_INVALID_INPUT";

export class MpAdapterError extends Error {
  constructor(
    readonly code: MpErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MpAdapterError";
  }
}

export function isMpAdapterError(cause: unknown): cause is MpAdapterError {
  return cause instanceof MpAdapterError;
}
