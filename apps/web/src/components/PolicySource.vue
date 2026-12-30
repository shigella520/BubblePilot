<script setup lang="ts">
import type { ChatScope } from "../utils/authorization";

defineProps<{
  policy: {
    scope: ChatScope;
    source: string;
    fallbackSource: string;
    own: unknown;
  };
  current: string;
  fallback: string;
}>();
</script>
<template>
  <div class="policy-source">
    <div>
      <span>当前策略</span><strong>{{ current }}</strong>
    </div>
    <div><span>规则来源</span>{{ policy.source }}</div>
    <div v-if="policy.scope === 'chat' && policy.own">
      <span>恢复默认后</span>{{ fallback }} · {{ policy.fallbackSource }}
    </div>
  </div>
</template>
<style scoped>
.policy-source {
  display: grid;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-3);
  background: var(--bubblepilot-info-bg);
  border-radius: var(--bubblepilot-radius-sm);
  font-size: var(--bubblepilot-text-sm);
  margin-bottom: var(--bubblepilot-space-4);
}
.policy-source div {
  display: grid;
  grid-template-columns: 6em 1fr;
}
span {
  color: var(--bubblepilot-muted);
}
</style>
