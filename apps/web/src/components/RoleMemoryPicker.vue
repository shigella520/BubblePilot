<script setup lang="ts">
import {
  Brain,
  ChevronDown,
  MessagesSquare,
  Search,
  Users,
  UserRound,
  X,
} from "@lucide/vue";
import { computed, onBeforeUnmount, ref } from "vue";
import { typeNames, type ChatType } from "../utils/authorization";
import { formatDateTime } from "../utils/format";

interface Item {
  id: string;
  label: string;
  type: ChatType | "unknown" | "bot";
  empty: boolean;
  authorized: boolean;
  updatedAt: string;
  charCount: number;
}
const props = defineProps<{ items: Item[]; selected: string }>();
const emit = defineEmits<{ select: [id: string] }>();
const query = ref("");
const narrow = window.matchMedia("(max-width: 860px)");
const mobile = ref(narrow.matches);
const panel = ref<HTMLElement | null>(null);
function close() {
  if (panel.value instanceof HTMLDialogElement) panel.value.close();
}
function open() {
  if (panel.value instanceof HTMLDialogElement) panel.value.showModal();
}
function onResize() {
  close();
  mobile.value = narrow.matches;
}
narrow.addEventListener("change", onResize);
onBeforeUnmount(() => narrow.removeEventListener("change", onResize));
function select(id: string) {
  emit("select", id);
  close();
}
const icons = {
  bot: Brain,
  group: Users,
  direct: UserRound,
  unknown: MessagesSquare,
};
const active = computed(() =>
  props.items.find((item) => item.id === props.selected),
);
const groups = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  const matches = props.items.filter((item) =>
    item.label.toLocaleLowerCase().includes(term),
  );
  return (["bot", "group", "direct", "unknown"] as const)
    .map((type) => {
      const items = matches
        .filter((item) => item.type === type)
        .sort(
          (a, b) =>
            Number(b.charCount > 0) - Number(a.charCount > 0) ||
            Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
        );
      return {
        type,
        count: items.length,
        parts: [false, true]
          .map((empty) => ({
            empty,
            items: items.filter((item) => item.empty === empty),
          }))
          .filter((part) => part.items.length),
      };
    })
    .filter((group) => group.count);
});
</script>
<template>
  <button
    v-if="mobile && active"
    class="picker"
    type="button"
    aria-haspopup="dialog"
    @click="open"
  >
    <component :is="icons[active.type]" :size="17" /><strong>{{
      active.label
    }}</strong
    ><ChevronDown :size="16" />
  </button>
  <component
    :is="mobile ? 'dialog' : 'aside'"
    ref="panel"
    class="memory-list"
    aria-label="选择记忆本"
    @click.self="close"
  >
    <div class="list-body">
      <div v-if="mobile" class="sheet-title">
        <strong>选择记忆本</strong
        ><button type="button" aria-label="关闭记忆本清单" @click="close">
          <X :size="18" />
        </button>
      </div>
      <label
        ><Search :size="15" /><input
          v-model="query"
          type="search"
          aria-label="搜索记忆本"
          placeholder="搜索聊天名称"
      /></label>
      <div class="scroll-list">
        <section v-for="group in groups" :key="group.type">
          <h4 v-if="group.type !== 'bot'">
            {{ typeNames[group.type] }} <span>{{ group.count }}</span>
          </h4>
          <component
            :is="part.empty ? 'details' : 'div'"
            v-for="part in group.parts"
            :key="String(part.empty)"
            :open="
              part.empty &&
              (Boolean(query.trim()) ||
                part.items.some((item) => item.id === selected))
            "
          >
            <summary v-if="part.empty">
              暂无内容 · {{ part.items.length }}
            </summary>
            <button
              v-for="item in part.items"
              :key="item.id"
              class="doc-item"
              :class="{ empty: item.empty }"
              :aria-pressed="item.id === selected"
              type="button"
              :title="item.label"
              @click="select(item.id)"
            >
              <component :is="icons[item.type]" :size="15" />
              <span
                ><strong>{{ item.label }}</strong
                ><small v-if="!item.empty"
                  >{{ item.charCount }} 字 ·
                  {{ formatDateTime(item.updatedAt).slice(0, 10) }}</small
                ></span
              >
              <small v-if="!item.authorized" class="revoked">未授权</small>
            </button>
          </component>
        </section>
        <p v-if="!groups.length" role="status">没有匹配的记忆本</p>
      </div>
    </div>
  </component>
</template>
<style scoped>
.memory-list {
  min-width: 0;
  color: var(--bubblepilot-text);
  font-size: var(--bubblepilot-text-md);
}
aside {
  border-right: 1px solid var(--bubblepilot-line);
  padding-right: var(--bubblepilot-space-3);
}
.list-body {
  display: flex;
  flex-direction: column;
  max-height: min(65vh, 680px);
  gap: var(--bubblepilot-space-2);
}
.scroll-list {
  overflow: auto;
  overscroll-behavior: contain;
  min-height: 0;
}
button,
.sheet-title,
h4 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
}
button {
  background: transparent;
  cursor: pointer;
  color: inherit;
  padding: var(--bubblepilot-space-2);
  border-radius: 12px;
  min-height: 40px;
  text-align: left;
}
button:focus-visible {
  outline: 2px solid var(--bubblepilot-accent);
  outline-offset: -2px;
}
label {
  position: relative;
}
label svg {
  position: absolute;
  left: var(--bubblepilot-space-2);
  top: 50%;
  transform: translateY(-50%);
  color: var(--bubblepilot-muted);
}
input {
  padding-left: var(--bubblepilot-space-6);
  min-height: 38px;
  background: var(--bubblepilot-surface-subtle);
}
h4,
p,
summary {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
  margin: 0;
  padding: var(--bubblepilot-space-2);
}
summary {
  cursor: pointer;
  padding-left: var(--bubblepilot-space-3);
}
section + section {
  margin-top: var(--bubblepilot-space-2);
  border-top: 1px solid var(--bubblepilot-line);
}
.doc-item {
  width: 100%;
}
.doc-item span {
  flex: 1;
  min-width: 0;
}
strong {
  display: block;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
small {
  display: block;
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
  margin-top: var(--bubblepilot-space-1);
}
.revoked {
  padding: var(--bubblepilot-space-1);
  border-radius: 8px;
  white-space: nowrap;
  background: var(--bubblepilot-neutral-bg);
  margin: 0;
}
.empty {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-neutral);
}
.doc-item:hover {
  background: var(--bubblepilot-surface-subtle);
}
.doc-item[aria-pressed="true"] {
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-text);
}
.doc-item[aria-pressed="true"] svg {
  color: var(--bubblepilot-accent);
}
.picker {
  background: var(--bubblepilot-info-bg);
  width: 100%;
  min-height: 44px;
  font-size: var(--bubblepilot-text-md);
  padding-inline: var(--bubblepilot-space-3);
}
.picker strong {
  flex: 1;
}
dialog {
  margin: auto 0 0;
  width: 100%;
  max-width: none;
  max-height: 85dvh;
  border: 0;
  border-radius: var(--bubblepilot-radius-md) var(--bubblepilot-radius-md) 0 0;
  background: var(--bubblepilot-surface);
  padding: 0;
}
dialog::backdrop {
  background: color-mix(in srgb, var(--bubblepilot-text) 25%, transparent);
}
dialog .list-body {
  max-height: 85dvh;
  padding: var(--bubblepilot-space-4);
  padding-bottom: calc(
    var(--bubblepilot-space-4) + env(safe-area-inset-bottom, 0px)
  );
}
dialog input {
  font-size: var(--bubblepilot-text-lg);
}
dialog summary {
  padding-block: var(--bubblepilot-space-3);
}
</style>
