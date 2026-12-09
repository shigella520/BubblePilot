import { ref, type Ref } from "vue";

import { errorMessage } from "../services/api";

export interface AsyncFeedback {
  readonly message: Ref<string>;
  readonly messageIsError: Ref<boolean>;
  readonly clear: () => void;
  readonly showInfo: (text: string) => void;
  readonly showError: (cause: unknown) => void;
  readonly run: <T>(
    busy: Ref<boolean>,
    task: () => Promise<T>,
    options?: {
      successMessage?: string | ((result: T) => string);
      clearBefore?: boolean;
    },
  ) => Promise<T | undefined>;
}

/**
 * Shared state and error/busy wrapper for admin views and settings panels.
 */
export function useAsyncFeedback(): AsyncFeedback {
  const message = ref("");
  const messageIsError = ref(false);

  function clear() {
    message.value = "";
    messageIsError.value = false;
  }

  function showInfo(text: string) {
    message.value = text;
    messageIsError.value = false;
  }

  function showError(cause: unknown) {
    message.value = typeof cause === "string" ? cause : errorMessage(cause);
    messageIsError.value = true;
  }

  async function run<T>(
    busy: Ref<boolean>,
    task: () => Promise<T>,
    options?: {
      successMessage?: string | ((result: T) => string);
      clearBefore?: boolean;
    },
  ): Promise<T | undefined> {
    if (busy.value) return undefined;
    busy.value = true;
    if (options?.clearBefore !== false) clear();
    try {
      const result = await task();
      if (options?.successMessage !== undefined) {
        const text =
          typeof options.successMessage === "function"
            ? options.successMessage(result)
            : options.successMessage;
        if (text) showInfo(text);
      }
      return result;
    } catch (cause) {
      showError(cause);
      return undefined;
    } finally {
      busy.value = false;
    }
  }

  return { message, messageIsError, clear, showInfo, showError, run };
}
