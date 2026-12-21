<script setup lang="ts">
import { computed, ref, watch } from "vue";
import SensitiveUnlock from "./SensitiveUnlock.vue";
import { useSessionStore } from "../stores/session";
import AdminDetailDialog from "./AdminDetailDialog.vue";
const props = withDefaults(
  defineProps<{
    title: string;
    busy?: boolean;
    fixedActions?: boolean;
    savedVersion?: unknown;
    draft?: unknown;
    sensitiveRequired: boolean;
  }>(),
  { savedVersion: undefined, draft: undefined },
);
const emit = defineEmits<{ close: [] }>();
const session = useSessionStore();
const baseline = ref(JSON.stringify(props.draft));
const dirty = ref(false);
const confirmingClose = ref(false);
/** Locked until authorized: no filling in a form that would end in a 403. */
const locked = computed(
  () => props.sensitiveRequired && !session.sensitiveActive,
);
const hasChanges = computed(() =>
  props.draft === undefined
    ? dirty.value
    : JSON.stringify(props.draft) !== baseline.value,
);
watch(
  () => props.savedVersion,
  () => {
    confirmingClose.value = false;
    dirty.value = false;
    baseline.value = JSON.stringify(props.draft);
  },
);
function close() {
  if (props.busy) return;
  if (hasChanges.value) {
    confirmingClose.value = true;
    return;
  }
  emit("close");
}
defineExpose({ close });
</script>
<template>
  <AdminDetailDialog :title="title" :stack-body="fixedActions" @close="close">
    <SensitiveUnlock v-if="sensitiveRequired && !session.sensitiveActive" />
    <div :class="fixedActions ? 'dialog-form-scroll' : 'dialog-form-wrapper'">
      <fieldset
        class="dialog-form-content"
        :disabled="busy || locked"
        :aria-busy="busy"
        @input="dirty = true"
        @change="dirty = true"
      >
        <slot />
      </fieldset>
    </div>
    <div v-if="confirmingClose" class="dialog-discard" role="alert">
      <p>有尚未保存的修改，关闭后将丢弃。</p>
      <button
        type="button"
        class="button secondary"
        :disabled="busy"
        @click="confirmingClose = false"
      >
        继续编辑
      </button>
      <button
        type="button"
        class="button danger-ghost"
        :disabled="busy"
        @click="!busy && emit('close')"
      >
        放弃修改并关闭
      </button>
    </div>
    <footer v-if="!fixedActions || !confirmingClose" class="dialog-form-footer">
      <button
        type="button"
        class="button secondary"
        :disabled="busy"
        @click="close"
      >
        关闭
      </button>
      <fieldset class="dialog-form-actions" :disabled="locked">
        <slot name="actions" :has-changes="hasChanges" />
      </fieldset>
    </footer>
  </AdminDetailDialog>
</template>
<style scoped>
.dialog-discard {
  margin-top: 16px;
  padding: 16px;
  border-radius: 12px;
  background: #fff5e6;
}
.dialog-discard button {
  margin: 4px;
}
.dialog-form-content {
  display: block;
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.dialog-form-wrapper {
  display: contents;
}
.dialog-form-scroll {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}
.dialog-form-actions {
  display: contents;
  border: 0;
  padding: 0;
  margin: 0;
}
.dialog-form-footer {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  justify-content: flex-end;
  margin-top: 20px;
}
</style>
