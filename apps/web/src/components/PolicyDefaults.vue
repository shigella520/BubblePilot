<script setup lang="ts" generic="R extends { id: string }">
import { ChevronDown, RotateCcw, UserRound, Users } from "@lucide/vue";
import {
  chatTypes,
  scopeNames,
  type ChatSummary,
  type ChatType,
} from "../utils/authorization";

defineProps<{
  rows: Record<ChatType, { own: R | null; effective: R | null }>;
  globalRule: R | null;
  globalLabel: string;
  inheriting: ChatSummary[];
  disabled: boolean;
}>();
type RowSlot = { scope: ChatType | "all"; rule: R | null };
defineSlots<{
  default(props: RowSlot): unknown;
  actions?(props: RowSlot): unknown;
}>();
defineEmits<{ restore: [rule: R] }>();
</script>
<template>
  <section class="defaults" :class="{ simple: !$slots.actions }">
    <h4>默认策略</h4>
    <div v-for="type in chatTypes" :key="type" class="policy-row">
      <div class="identity">
        <strong
          ><component :is="type === 'group' ? Users : UserRound" :size="16" />{{
            scopeNames[type]
          }}</strong
        >
        <small
          >{{ rows[type].own ? "独立设置" : "继承全局" }} ·
          {{ inheriting.filter((chat) => chat.type === type).length }}
          个已监听聊天沿用</small
        >
      </div>
      <div class="control">
        <slot :scope="type" :rule="rows[type].effective" />
      </div>
      <div class="actions">
        <slot name="actions" :scope="type" :rule="rows[type].effective" />
        <button
          v-if="rows[type].own"
          type="button"
          :disabled="disabled"
          :aria-label="scopeNames[type] + '恢复继承'"
          :title="'恢复为全局兜底 · ' + globalLabel"
          @click="$emit('restore', rows[type].own!)"
        >
          <RotateCcw :size="13" />恢复继承
        </button>
      </div>
    </div>
    <details>
      <summary>
        <ChevronDown :size="14" />全局兜底策略<span>{{ globalLabel }}</span>
      </summary>
      <div class="policy-row global">
        <small>仅影响未单独设置的类型和聊天。</small>
        <div class="control"><slot scope="all" :rule="globalRule" /></div>
        <div class="actions">
          <slot name="actions" scope="all" :rule="globalRule" />
        </div>
      </div>
    </details>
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
h4 {
  margin: 0 0 var(--bubblepilot-space-1);
  font-size: var(--bubblepilot-text-md);
}
.policy-row {
  display: grid;
  grid-template-columns: minmax(165px, 1fr) minmax(0, 40%) 160px;
  gap: var(--bubblepilot-space-2);
  align-items: center;
  padding: var(--bubblepilot-space-3) 0;
}
.policy-row + .policy-row,
details {
  border-top: 1px solid var(--bubblepilot-line);
}
.identity {
  display: grid;
  gap: var(--bubblepilot-space-1);
}
strong,
summary,
.actions,
button {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
strong {
  font-size: var(--bubblepilot-text-md);
}
small,
summary,
button {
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
.actions:empty {
  display: none;
}
button {
  gap: var(--bubblepilot-space-1);
  cursor: pointer;
  min-height: 36px;
  padding: 0;
  background: transparent;
}
button:hover,
summary:hover {
  color: var(--bubblepilot-text);
}
summary {
  cursor: pointer;
  min-height: 42px;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
summary span {
  margin-left: auto;
  color: var(--bubblepilot-text);
}
details:not([open]) summary svg {
  transform: rotate(-90deg);
}
.global {
  padding-top: 0;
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
    justify-content: space-between;
  }
}
.simple .policy-row {
  grid-template-columns: 1fr auto 92px;
}
@container (max-width: 685px) {
  .simple .policy-row {
    grid-template-columns: 1fr auto;
  }
  .simple .control {
    grid-column: 2;
    grid-row: 1;
  }
  .simple .actions {
    grid-column: 2;
    grid-row: 2;
    justify-content: flex-end;
  }
  .simple .identity {
    display: contents;
  }
  .simple .identity small {
    grid-column: 1;
    grid-row: 2;
  }
  .simple .actions button {
    min-height: 30px;
  }
  .simple .policy-row {
    row-gap: var(--bubblepilot-space-1);
  }
}
@media (max-width: 680px) {
  .defaults {
    padding: var(--bubblepilot-space-3) var(--bubblepilot-space-3)
      var(--bubblepilot-space-1);
  }
}
</style>
