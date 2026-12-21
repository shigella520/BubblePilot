<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, useId } from "vue";
import { X } from "@lucide/vue";
const props = withDefaults(
  defineProps<{
    title: string;
    stackBody?: boolean;
    returnFocus?: HTMLElement | null;
    /** md 640px · lg 900px (default) · xl 1180px. */
    size?: "md" | "lg" | "xl";
  }>(),
  { returnFocus: null, size: "lg" },
);
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const titleId = useId();
let previous: HTMLElement | null = null;
onMounted(() => {
  previous =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  dialog.value?.showModal();
});
onBeforeUnmount(() => {
  dialog.value?.close();
  const target = props.returnFocus ?? previous;
  if (target?.isConnected) target.focus();
});
</script>
<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="admin-detail-dialog"
      :class="`size-${size}`"
      :aria-labelledby="titleId"
      @cancel.prevent="emit('close')"
      @click.self="emit('close')"
    >
      <section>
        <header class="panel-head">
          <h2 :id="titleId">{{ title }}</h2>
          <button
            class="button secondary"
            type="button"
            :aria-label="`关闭「${title}」`"
            @click="emit('close')"
          >
            <X :size="18" />关闭
          </button>
        </header>
        <div class="admin-detail-body" :class="{ stacked: stackBody }">
          <slot />
        </div>
      </section>
    </dialog>
  </Teleport>
</template>
<style scoped>
.admin-detail-dialog {
  border: 1px solid #e0e4e8;
  border-radius: 20px;
  padding: 0;
  width: min(900px, calc(100vw - 32px));
}
.admin-detail-dialog.size-md {
  width: min(640px, calc(100vw - 32px));
}
.admin-detail-dialog.size-xl {
  width: min(1180px, calc(100vw - 32px));
}
.admin-detail-dialog {
  max-height: calc(100dvh - 48px);
  background: #fafbfc;
  color: inherit;
  box-shadow: 0 24px 80px #16233833;
}
.admin-detail-dialog::backdrop {
  background: #16233870;
}
.panel-head {
  flex-direction: row;
  align-items: center;
  padding: 20px 24px;
  margin: 0;
  border-bottom: 1px solid #e0e4e8;
}
.panel-head h2 {
  flex: 1 1 0;
  min-width: 0;
  font-size: clamp(20px, 6vw, 24px);
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.panel-head .button {
  flex: 0 0 auto;
}
.admin-detail-body {
  padding: 20px 24px;
  max-height: calc(100dvh - 160px);
  overflow: auto;
  overflow-wrap: anywhere;
}
.admin-detail-body.stacked {
  display: flex;
  flex-direction: column;
}
:deep(pre) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
