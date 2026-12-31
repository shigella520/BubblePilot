<script setup lang="ts" generic="K extends string">
import {
  CornerDownRight,
  Search,
  UserRound,
  Users,
  MessagesSquare,
} from "@lucide/vue";
import { computed, ref, watch } from "vue";
import {
  chatTypes,
  chatType,
  scopeNames,
  typeNames,
  type ChatScope,
  type ChatSummary,
  type MatrixValue,
} from "../utils/authorization";

const props = defineProps<{
  columns: readonly {
    key: K;
    label: string;
    sublabel?: string;
    hint?: string;
  }[];
  chats: ChatSummary[];
  overriddenIds: Set<string>;
  valueFor: (key: K, scope: ChatScope, chatId: string | null) => MatrixValue;
  disabled: boolean;
  unavailable: boolean;
}>();
defineEmits<{ edit: [key: K, scope: ChatScope, chatId: string | null] }>();

const search = ref("");
const filter = ref<"all" | "group" | "direct">("all");
const onlyOverrides = ref(false);
const includeInactive = ref(false);
const scroll = ref<HTMLElement | null>(null);
watch([filter, search, onlyOverrides, includeInactive], () => {
  if (scroll.value) scroll.value.scrollTop = 0;
});
const defaults = computed(() =>
  chatTypes
    .filter((type) => filter.value === "all" || filter.value === type)
    .map((type) => ({
      type,
      cells: cells(type, null),
    })),
);
function cells(scope: ChatScope, chatId: string | null) {
  return props.columns.map((col) => ({
    ...props.valueFor(col.key, scope, chatId),
    key: col.key,
    column: [col.label, col.sublabel].filter(Boolean).join(" · "),
  }));
}
const groups = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  const visible = props.chats.filter((chat) => {
    const overridden = props.overriddenIds.has(chat.id);
    if (onlyOverrides.value && !overridden) return false;
    if (!includeInactive.value && !chat.enabled && !overridden) return false;
    if (filter.value !== "all" && filter.value !== chat.type) return false;
    return (
      !query ||
      (chat.displayName?.trim() || chat.providerChatId)
        .toLocaleLowerCase()
        .includes(query)
    );
  });
  return [...chatTypes, "unknown" as const]
    .map((type) => ({
      type,
      rows: visible
        .filter((chat) => chatType(chat.type) === type)
        .map((chat) => ({
          chat,
          name: chat.displayName?.trim() || chat.providerChatId,
          cells: cells("chat", chat.id),
        })),
    }))
    .filter((group) => group.rows.length);
});
</script>
<template>
  <section class="matrix-view" aria-label="聊天生效矩阵">
    <div class="matrix-toolbar">
      <label class="search"
        ><Search :size="16" /><input
          v-model="search"
          type="search"
          placeholder="搜索聊天名称"
          aria-label="搜索聊天名称"
      /></label>
      <div class="types" role="group" aria-label="聊天类型">
        <button
          v-for="type in ['all', ...chatTypes] as const"
          :key="type"
          type="button"
          :aria-pressed="filter === type"
          @click="filter = type"
        >
          {{ type === "all" ? "全部" : typeNames[type] }}
        </button>
      </div>
      <label><input v-model="onlyOverrides" type="checkbox" />仅看覆盖</label>
      <label
        ><input
          v-model="includeInactive"
          type="checkbox"
          :disabled="onlyOverrides"
        />含未监听</label
      >
    </div>
    <p>
      点击单元格编辑。顶部群聊、私聊默认为根策略（默认禁止）；下方实框表示指定覆盖，虚框表示继承对应默认。默认列出已监听或有覆盖的聊天，未监听时授权暂不生效。
    </p>
    <div
      ref="scroll"
      class="matrix-scroll"
      role="region"
      aria-label="授权表格，可滚动"
      tabindex="0"
    >
      <table>
        <thead>
          <tr>
            <th scope="col">聊天范围</th>
            <th v-for="column in columns" :key="column.key" scope="col">
              <strong :title="column.label">{{ column.label }}</strong>
              <small
                v-if="column.sublabel"
                class="column-note"
                :title="column.sublabel"
                >{{ column.sublabel }}</small
              >
              <small v-if="column.hint">{{ column.hint }}</small>
            </th>
          </tr>
          <tr v-for="row in defaults" :key="row.type" class="default-row">
            <th scope="row">
              <span class="title"
                ><component
                  :is="row.type === 'group' ? Users : UserRound"
                  :size="15"
                />{{ scopeNames[row.type] }}</span
              >
            </th>
            <td v-for="cell in row.cells" :key="cell.key">
              <button
                type="button"
                class="matrix-cell"
                :class="['tone-' + cell.tone]"
                :disabled="disabled"
                :aria-label="
                  [
                    scopeNames[row.type],
                    cell.column,
                    cell.label,
                    cell.source,
                  ].join(' · ')
                "
                :title="cell.detail || cell.source"
                @click="$emit('edit', cell.key, row.type, null)"
              >
                <b>{{ cell.label }}{{ cell.custom ? " · 微调" : "" }}</b>
                <small>默认根策略</small>
              </button>
            </td>
          </tr>
        </thead>
        <tbody v-for="group in groups" :key="group.type">
          <tr class="group-heading">
            <th scope="rowgroup">
              <span class="title"
                ><component
                  :is="
                    group.type === 'group'
                      ? Users
                      : group.type === 'direct'
                        ? UserRound
                        : MessagesSquare
                  "
                  :size="14"
                />{{ typeNames[group.type] }} · {{ group.rows.length }}</span
              >
            </th>
            <td :colspan="columns.length"></td>
          </tr>
          <tr v-for="row in group.rows" :key="row.chat.id">
            <th scope="row">
              <strong :title="row.name">{{ row.name }}</strong
              ><small
                >{{ typeNames[group.type] }} ·
                {{ row.chat.enabled ? "已监听" : "未监听" }}</small
              >
            </th>
            <td v-for="cell in row.cells" :key="cell.key">
              <button
                class="matrix-cell"
                type="button"
                :class="['tone-' + cell.tone, { inherited: !cell.independent }]"
                :disabled="disabled"
                :title="cell.detail || cell.source"
                :aria-label="
                  [row.name, cell.column, cell.label, cell.source].join(' · ')
                "
                @click="$emit('edit', cell.key, 'chat', row.chat.id)"
              >
                <b
                  ><CornerDownRight v-if="!cell.independent" :size="13" />{{
                    cell.label
                  }}{{ cell.custom ? " · 微调" : "" }}</b
                >
                <small>{{
                  cell.independent
                    ? "指定覆盖"
                    : group.type === "unknown"
                      ? "默认禁止"
                      : "继承" + typeNames[group.type]
                }}</small>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!groups.length" class="empty-cell" role="status">
      {{
        unavailable
          ? "聊天列表加载失败，请刷新重试。"
          : !chats.length
            ? "尚无聊天，可以先设置默认策略。"
            : "没有符合条件的聊天，请调整搜索或筛选条件。"
      }}
    </p>
  </section>
</template>
<style scoped>
.matrix-toolbar,
label,
.types,
.title,
b {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.matrix-toolbar {
  gap: var(--bubblepilot-space-3);
  flex-wrap: wrap;
}
label,
p {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
}
label {
  cursor: pointer;
  white-space: nowrap;
}
p {
  margin: var(--bubblepilot-space-3) 0;
  line-height: 1.6;
}
.search {
  position: relative;
  flex: 1 1 220px;
  max-width: 380px;
}
.search svg {
  position: absolute;
  left: var(--bubblepilot-space-3);
}
.search input {
  padding-left: 36px;
  font-size: var(--bubblepilot-text-md);
}
.types {
  background: var(--bubblepilot-neutral-bg);
  padding: var(--bubblepilot-space-1);
  border-radius: var(--bubblepilot-radius-sm);
  gap: var(--bubblepilot-space-1);
}
button {
  background: transparent;
  font-size: var(--bubblepilot-text-sm);
  border-radius: 10px;
  cursor: pointer;
  color: var(--bubblepilot-neutral);
  min-height: 34px;
  padding: var(--bubblepilot-space-1) var(--bubblepilot-space-3);
}
button[aria-pressed="true"] {
  background: var(--bubblepilot-surface);
  box-shadow: 0 1px 4px var(--bubblepilot-line);
  font-weight: 600;
  color: var(--bubblepilot-text);
}
.matrix-scroll {
  --first: clamp(106px, 23vw, 220px);
  max-height: 65dvh;
  overflow: auto;
  background: var(--bubblepilot-surface);
  border-radius: var(--bubblepilot-radius-sm);
  border: 1px solid var(--bubblepilot-line);
  scroll-padding: 190px 0 0 var(--first);
}
table {
  min-width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}
td,
th {
  text-align: center;
  padding: var(--bubblepilot-space-1) var(--bubblepilot-space-2);
  font-size: var(--bubblepilot-text-sm);
  text-transform: none;
  color: var(--bubblepilot-text);
}
thead {
  position: sticky;
  top: 0;
  z-index: 2;
  box-shadow: 0 1px 4px var(--bubblepilot-line);
}
thead th {
  padding-block: var(--bubblepilot-space-2);
  background: var(--bubblepilot-surface-subtle);
}
thead th:not(:first-child) {
  min-width: 125px;
}
th:first-child {
  text-align: left;
  position: sticky;
  left: 0;
  z-index: 1;
  width: var(--first);
  min-width: var(--first);
  max-width: var(--first);
  border-right: 1px solid var(--bubblepilot-line);
}
tbody th {
  background: var(--bubblepilot-surface);
}
.group-heading > * {
  background: var(--bubblepilot-surface-subtle);
  height: 34px;
  color: var(--bubblepilot-neutral);
}
.default-row > * {
  background: color-mix(
    in srgb,
    var(--bubblepilot-accent) 4%,
    var(--bubblepilot-surface)
  );
}
strong {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
  max-width: var(--first);
}
thead strong {
  margin: auto;
}
small {
  display: block;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 500;
}
th small {
  color: var(--bubblepilot-muted);
}
.column-note {
  margin: 2px auto;
  max-width: var(--first);
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  color: var(--bubblepilot-neutral);
}
.matrix-cell {
  width: 100%;
  border: 1px solid var(--bubblepilot-neutral-line);
  background: var(--bubblepilot-neutral-bg);
  padding: var(--bubblepilot-space-1);
  min-height: 46px;
}
b {
  justify-content: center;
  gap: var(--bubblepilot-space-1);
}
.tone-allow {
  background: var(--bubblepilot-success-bg);
  color: color-mix(
    in srgb,
    var(--bubblepilot-success) 65%,
    var(--bubblepilot-text)
  );
  border-color: var(--bubblepilot-success-line);
}
.tone-deny,
.tone-destructive {
  background: var(--bubblepilot-danger-bg);
  color: color-mix(
    in srgb,
    var(--bubblepilot-danger) 74%,
    var(--bubblepilot-text)
  );
  border-color: var(--bubblepilot-danger-line);
}
.tone-write {
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
  border-color: var(--bubblepilot-warning-line);
}
.inherited {
  border-style: dashed;
  background: transparent;
}
.inherited b {
  font-weight: 500;
}
.matrix-cell:hover {
  border-color: var(--bubblepilot-accent);
}
button:focus-visible,
.matrix-scroll:focus-visible {
  outline: 2px solid var(--bubblepilot-accent);
  outline-offset: 1px;
}
@media (max-width: 680px) {
  .search {
    flex-basis: 100%;
    max-width: none;
  }
  .search input {
    font-size: var(--bubblepilot-text-lg);
  }
  .matrix-toolbar,
  label {
    gap: var(--bubblepilot-space-1);
  }
  .types {
    flex: auto;
  }
  .types button {
    padding-inline: var(--bubblepilot-space-1);
    flex: 1;
  }
  td,
  th {
    padding-inline: var(--bubblepilot-space-1);
  }
  thead th:not(:first-child) {
    min-width: 109px;
  }
  .title {
    gap: var(--bubblepilot-space-1);
  }
}
@media (max-height: 470px) {
  .matrix-scroll {
    max-height: 85dvh;
  }
}
</style>
