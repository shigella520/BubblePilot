import { nextTick, onBeforeUnmount, watch, type Ref } from "vue";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible modal lifecycle for Teleport dialogs: locks body scroll, marks
 * `#app` inert, traps Tab focus, handles Escape, and restores focus on close.
 */
export function useModalFocusTrap(options: {
  open: () => boolean;
  dialogRef: Ref<HTMLElement | null>;
  onClose: () => void;
  onOpened?: () => void;
  returnFocusTo?: () => HTMLElement | null;
}): void {
  let pageOverflowBefore = "";
  let returnFocus: HTMLElement | null = null;
  let appRoot: HTMLElement | null = null;
  let appRootWasInert = false;

  watch(options.open, async (isOpen) => {
    if (isOpen) {
      const explicitTarget = options.returnFocusTo?.() ?? null;
      if (explicitTarget !== null) {
        returnFocus = explicitTarget;
      } else if (
        returnFocus === null &&
        document.activeElement instanceof HTMLElement
      ) {
        returnFocus = document.activeElement;
      }
      pageOverflowBefore = document.body.style.overflow;
      appRoot = document.getElementById("app");
      appRootWasInert = appRoot?.hasAttribute("inert") ?? false;
      appRoot?.setAttribute("inert", "");
      document.body.style.overflow = "hidden";
      await nextTick();
      options.dialogRef.value?.focus({ preventScroll: true });
      options.onOpened?.();
      return;
    }
    document.body.style.overflow = pageOverflowBefore;
    if (!appRootWasInert) appRoot?.removeAttribute("inert");
    appRoot = null;
    returnFocus?.focus();
    returnFocus = null;
  });

  function onKeydown(event: KeyboardEvent) {
    if (document.querySelector("dialog[open]")) return;
    const dialog = options.open() ? options.dialogRef.value : null;
    if (dialog === null) return;
    if (event.key === "Escape") {
      options.onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    );
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === dialog)
    ) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  window.addEventListener("keydown", onKeydown);
  onBeforeUnmount(() => {
    window.removeEventListener("keydown", onKeydown);
    document.body.style.overflow = pageOverflowBefore;
    if (!appRootWasInert) appRoot?.removeAttribute("inert");
  });
}
