<script setup lang="ts">
import { Grid2x2, Lock, RefreshCw, SlidersHorizontal } from "@lucide/vue";
import { useSessionStore } from "../stores/session";

defineProps<{
  label: string;
  matrix: boolean;
  busy: boolean;
}>();
defineEmits<{ switchView: [matrix: boolean]; refresh: [] }>();
const session = useSessionStore();
</script>

<template>
  <div class="authorization-toolbar">
    <div class="view-switcher" role="group" aria-label="授权视图">
      <button
        type="button"
        :aria-pressed="!matrix"
        @click="$emit('switchView', false)"
      >
        <SlidersHorizontal :size="15" />{{ label }}
      </button>
      <button
        type="button"
        :aria-pressed="matrix"
        @click="$emit('switchView', true)"
      >
        <Grid2x2 :size="15" />聊天生效矩阵
      </button>
    </div>
    <button
      type="button"
      class="refresh"
      :disabled="busy"
      aria-label="刷新授权"
      title="刷新授权"
      @click="$emit('refresh')"
    >
      <RefreshCw :size="16" :class="{ 'button-spinner': busy }" /><span
        >刷新</span
      >
    </button>
    <div v-if="!session.sensitiveActive" class="unlock-banner">
      <Lock :size="15" />
      <span>当前只读，修改授权需验证敏感操作密码。</span>
      <button type="button" @click="session.requestUnlock()">立即解锁</button>
    </div>
  </div>
</template>

<style scoped>
.authorization-toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--bubblepilot-space-3) var(--bubblepilot-space-2);
  margin: var(--bubblepilot-space-4) 0 var(--bubblepilot-space-5);
}
.view-switcher,
.unlock-banner,
button {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.view-switcher {
  justify-self: start;
  padding: var(--bubblepilot-space-1);
  gap: var(--bubblepilot-space-1);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-neutral-bg);
}
button {
  color: var(--bubblepilot-neutral);
  cursor: pointer;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  background: transparent;
  border-radius: 11px;
  padding-inline: var(--bubblepilot-space-3);
  min-height: 34px;
  justify-content: center;
}
button:focus-visible {
  outline: none;
  box-shadow: var(--bubblepilot-focus-ring);
}
button:hover,
button[aria-pressed="true"] {
  color: var(--bubblepilot-text);
  background: var(--bubblepilot-surface);
}
button[aria-pressed="true"] {
  box-shadow: 0 1px 4px var(--bubblepilot-line-strong);
}
.refresh:disabled {
  cursor: wait;
  opacity: 0.55;
}
.unlock-banner {
  grid-column: 1/-1;
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
  font-size: var(--bubblepilot-text-sm);
  border-radius: var(--bubblepilot-radius-sm);
  padding: var(--bubblepilot-space-1) var(--bubblepilot-space-3);
  line-height: 1.5;
}
.unlock-banner svg {
  flex-shrink: 0;
}
.unlock-banner button {
  margin-left: auto;
  color: inherit;
  white-space: nowrap;
}
@media (max-width: 560px) {
  .authorization-toolbar {
    margin-block: var(--bubblepilot-space-3) var(--bubblepilot-space-4);
  }
  .view-switcher {
    justify-self: stretch;
  }
  button {
    padding-inline: var(--bubblepilot-space-1);
    gap: var(--bubblepilot-space-1);
    min-height: 38px;
  }
  .view-switcher button {
    flex: 1;
    white-space: nowrap;
  }
  .refresh {
    width: 38px;
  }
  .refresh span {
    display: none;
  }
}
@media (max-width: 380px) {
  .view-switcher svg {
    display: none;
  }
}
</style>
