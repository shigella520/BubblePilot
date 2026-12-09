import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

import { apiRequest, errorMessage, jsonBody } from "../services/api";
import { useSessionStore } from "../stores/session";

export interface SettingsDialogState<T extends object> {
  readonly session: ReturnType<typeof useSessionStore>;
  readonly current: Ref<T | null>;
  readonly draft: Ref<T | null>;
  readonly busy: Ref<boolean>;
  readonly saving: Ref<boolean>;
  readonly message: Ref<string>;
  readonly failed: Ref<boolean>;
  readonly load: () => Promise<void>;
  readonly edit: () => void;
  readonly close: () => void;
  readonly clearMessage: () => void;
  readonly save: () => Promise<void>;
}

/**
 * Shared state machine for sensitive singleton-settings panels backed by
 * AdminFormDialog (generation-guarded load/save, draft cloning, feedback toast).
 */
export function useSettingsDialog<T extends object>(options: {
  readonly url: string;
  readonly toPayload: (draft: T) => Record<string, unknown>;
  readonly savedMessage: string;
}): SettingsDialogState<T> {
  const session = useSessionStore();
  const current = ref<T | null>(null) as Ref<T | null>;
  const draft = ref<T | null>(null) as Ref<T | null>;
  const busy = ref(false);
  const saving = ref(false);
  const message = ref("");
  const failed = ref(false);
  let generation = 0;

  const load = async () => {
    if (busy.value || saving.value || draft.value) return;
    const ticket = ++generation;
    busy.value = true;
    message.value = "";
    try {
      const value = await apiRequest<T>(options.url);
      if (ticket === generation) current.value = value;
    } catch (cause) {
      if (ticket === generation) {
        failed.value = true;
        message.value = errorMessage(cause);
      }
    } finally {
      if (ticket === generation) busy.value = false;
    }
  };

  const edit = () => {
    if (!current.value || busy.value || saving.value) return;
    draft.value = { ...current.value };
    message.value = "";
  };

  const close = () => {
    draft.value = null;
  };

  const clearMessage = () => {
    message.value = "";
  };

  const save = async () => {
    if (!draft.value || saving.value || !session.sensitiveActive) return;
    const ticket = ++generation;
    saving.value = true;
    message.value = "";
    const value = draft.value;
    try {
      const saved = await apiRequest<T>(options.url, {
        method: "PUT",
        body: jsonBody(options.toPayload(value)),
      });
      if (ticket !== generation) return;
      current.value = saved;
      draft.value = null;
      failed.value = false;
      message.value = options.savedMessage;
    } catch (cause) {
      if (ticket === generation) {
        failed.value = true;
        message.value = errorMessage(cause);
      }
    } finally {
      if (ticket === generation) saving.value = false;
    }
  };

  onMounted(() => void load());
  onBeforeUnmount(() => generation++);

  return {
    session,
    current,
    draft,
    busy,
    saving,
    message,
    failed,
    load,
    edit,
    close,
    clearMessage,
    save,
  };
}
