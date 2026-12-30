<script setup lang="ts" generic="R extends { id: string }">
import { UserRound, Users } from "@lucide/vue";
import {
  chatTypes,
  scopeNames,
  type ChatSummary,
  type ChatType,
} from "../utils/authorization";

defineProps<{
  rows: Record<ChatType, { own: R | null; effective: R | null }>;
  inheriting: ChatSummary[];
}>();
type RowSlot = { scope: ChatType; rule: R | null };
defineSlots<{
  default(props: RowSlot): unknown;
  actions?(props: RowSlot): unknown;
}>();
</script>
<template>
  <section class="defaults" :class="{ simple: !$slots.actions }">
    <div class="defaults-head">
      <h4>默认策略</h4>
      <small
        >未配置即默认禁止；所有未单独覆盖的聊天按类型继承以下根策略。</small
      >
    </div>
    <div v-for="type in chatTypes" :key="type" class="policy-row">
      <div class="identity">
        <strong
          ><component :is="type === 'group' ? Users : UserRound" :size="16" />{{
            scopeNames[type]
          }}</strong
        >
        <small
          >{{
            inheriting.filter((chat) => chat.type === type).length
          }}
          个已监听{{ type === "group" ? "群聊" : "私聊" }}沿用</small
        >
      </div>
      <div class="control">
        <slot :scope="type" :rule="rows[type].effective" />
      </div>
      <div v-if="$slots.actions" class="actions">
        <slot name="actions" :scope="type" :rule="rows[type].effective" />
      </div>
    </div>
  </section>
</template>
<style scoped>
.defaults {
  container-type: inline-size;
  padding: var(--bubblepilot-space-4) var(--bubblepilot-space-4)
    var(--bubblepilot-space-1);
  background: var(--bubblepilot-surface);
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-radius-sm);
}
.defaults-head {
  display: grid;
  gap: 2px;
  margin-bottom: var(--bubblepilot-space-1);
}
h4 {
  margin: 0;
  font-size: var(--bubblepilot-text-md);
}
.policy-row {
  display: grid;
  grid-template-columns: minmax(165px, 1fr) minmax(0, 44%) auto;
  gap: var(--bubblepilot-space-2);
  align-items: center;
  padding: var(--bubblepilot-space-3) 0;
}
.policy-row + .policy-row {
  border-top: 1px solid var(--bubblepilot-line);
}
.identity {
  display: grid;
  gap: var(--bubblepilot-space-1);
}
strong,
.actions {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
strong {
  font-size: var(--bubblepilot-text-md);
}
small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
  line-height: 1.5;
}
.control {
  min-width: 0;
}
.actions {
  justify-content: flex-end;
  flex-wrap: wrap;
}
@container (max-width: 685px) {
  .policy-row {
    grid-template-columns: 1fr auto;
  }
  .control {
    grid-column: 1/-1;
    grid-row: 2;
  }
  .actions {
    grid-column: 2;
    grid-row: 1;
  }
}
@container (max-width: 360px) {
  .policy-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .actions {
    grid-column: 1;
    grid-row: 3;
    justify-content: flex-start;
  }
}
.simple .policy-row {
  grid-template-columns: 1fr auto;
}
@container (max-width: 685px) {
  .simple .policy-row {
    grid-template-columns: 1fr auto;
  }
  .simple .control {
    grid-column: 2;
    grid-row: 1;
  }
}
@media (max-width: 680px) {
  .defaults {
    padding: var(--bubblepilot-space-3) var(--bubblepilot-space-3)
      var(--bubblepilot-space-1);
  }
}
</style>
