<script setup lang="ts">
import { computed, ref } from "vue";
type ToolRiskTier = "read" | "write" | "destructive";
interface Tool {
  server: string;
  hash: string;
  definition: { name: string; description: string };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  ordering?: "chat";
  riskTier?: ToolRiskTier;
  riskSource?: "meta" | "annotations" | "default";
}
type OrderingChoice = "chat" | "none";
const riskLabel: Record<ToolRiskTier, string> = {
  read: "只读",
  write: "写入",
  destructive: "高危",
};
const props = defineProps<{
  tools: Tool[];
  modelValue: string[];
  disabled?: boolean;
  /** Administrator ordering overrides keyed by `server/tool`. */
  ordering?: Record<string, OrderingChoice>;
  /** Administrator risk tier overrides keyed by `server/tool`. */
  riskOverrides?: Record<string, ToolRiskTier>;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: string[]];
  "update:ordering": [value: Record<string, OrderingChoice>];
  "update:riskOverrides": [value: Record<string, ToolRiskTier>];
}>();
const toolName = (tool: Tool) => `${tool.server}/${tool.definition.name}`;
function declaredRisk(tool: Tool): ToolRiskTier {
  if (tool.riskTier) return tool.riskTier;
  if (tool.annotations?.destructiveHint) return "destructive";
  if (tool.annotations?.readOnlyHint) return "read";
  return "write";
}
function effectiveRisk(tool: Tool): ToolRiskTier {
  return props.riskOverrides?.[toolName(tool)] ?? declaredRisk(tool);
}
function riskOverrideValue(tool: Tool): "" | ToolRiskTier {
  return props.riskOverrides?.[toolName(tool)] ?? "";
}
function setRiskOverride(tool: Tool, event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  const next = { ...(props.riskOverrides ?? {}) };
  if (value === "read" || value === "write" || value === "destructive") {
    next[toolName(tool)] = value;
  } else {
    delete next[toolName(tool)];
  }
  emit("update:riskOverrides", next);
}
function orderingValue(tool: Tool): "" | OrderingChoice {
  return props.ordering?.[toolName(tool)] ?? "";
}
function setOrdering(tool: Tool, event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  const next = { ...(props.ordering ?? {}) };
  if (value === "chat" || value === "none") next[toolName(tool)] = value;
  else delete next[toolName(tool)];
  emit("update:ordering", next);
}
const query = ref("");
const scope = ref("all");
const keyOf = (tool: Tool) =>
  `${tool.server}/${tool.definition.name}#${tool.hash}`;
const selected = computed(() => new Set(props.modelValue));
const selectedCount = computed(
  () => props.tools.filter((tool) => selected.value.has(keyOf(tool))).length,
);
const visible = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return props.tools.filter((tool) => {
    const checked = selected.value.has(keyOf(tool));
    return (
      (scope.value === "all" ||
        (scope.value === "selected" ? checked : !checked)) &&
      `${tool.server} ${tool.definition.name} ${tool.definition.description}`
        .toLocaleLowerCase()
        .includes(term)
    );
  });
});
function selectAll() {
  const next = new Set(props.modelValue);
  for (const tool of visible.value) next.add(keyOf(tool));
  emit("update:modelValue", [...next]);
}
const allVisibleSelected = computed(
  () =>
    visible.value.length > 0 &&
    visible.value.every((tool) => selected.value.has(keyOf(tool))),
);
function toggle(tool: Tool, event: Event) {
  const next = new Set(props.modelValue);
  if ((event.target as HTMLInputElement).checked) next.add(keyOf(tool));
  else next.delete(keyOf(tool));
  emit("update:modelValue", [...next]);
}
</script>

<template>
  <section class="tool-picker" aria-label="工具授权">
    <header class="tool-picker-heading">
      <div>
        <h3>工具授权</h3>
        <p>工具目录来自 MCP 服务，可能随服务更新。只勾选本工作流需要的能力。</p>
      </div>
      <span class="tool-count" role="status">
        已选 {{ selectedCount }} / {{ tools.length }}
      </span>
    </header>
    <div class="tool-filters">
      <input
        v-model="query"
        type="search"
        aria-label="搜索工具"
        placeholder="搜索工具名称、服务或描述"
        :disabled="disabled"
      />
      <select
        v-model="scope"
        aria-label="筛选工具授权状态"
        :disabled="disabled"
      >
        <option value="all">全部工具</option>
        <option value="selected">已选择</option>
        <option value="unselected">未选择</option>
      </select>
      <button
        type="button"
        :disabled="disabled || allVisibleSelected || !visible.length"
        @click="selectAll"
      >
        全选
      </button>
      <button
        type="button"
        :disabled="disabled || !modelValue.length"
        @click="emit('update:modelValue', [])"
      >
        清空选择
      </button>
    </div>
    <p class="tool-help">
      勾选仅修改当前表单，保存后才生效。筛选不会改变选择；服务端的只读注解不代表权限保证。
    </p>
    <div class="tool-list">
      <article
        v-for="tool in visible"
        :key="keyOf(tool)"
        class="tool-item"
        :class="{ 'is-selected': selected.has(keyOf(tool)) }"
      >
        <label class="tool-toggle">
          <input
            type="checkbox"
            :checked="selected.has(keyOf(tool))"
            :disabled="disabled"
            :aria-label="`${tool.server} / ${tool.definition.name}`"
            @change="toggle(tool, $event)"
          />
          <span class="tool-title">
            <span class="tool-title-row">
              <strong>{{ tool.definition.name }}</strong>
              <span
                class="tool-risk-badge"
                :class="`risk-${effectiveRisk(tool)}`"
                >{{ riskLabel[effectiveRisk(tool)] }}</span
              >
            </span>
            <span class="tool-server">{{ tool.server }}</span>
          </span>
          <span class="tool-selection">{{
            selected.has(keyOf(tool)) ? "已选择" : "未选择"
          }}</span>
        </label>
        <label
          v-if="ordering !== undefined && selected.has(keyOf(tool))"
          class="tool-ordering"
        >
          <span>调用顺序</span>
          <select
            :value="orderingValue(tool)"
            :disabled="disabled"
            @change="setOrdering(tool, $event)"
          >
            <option value="">
              跟随插件声明（{{
                tool.ordering === "chat" ? "按聊天排序" : "不排序"
              }}）
            </option>
            <option value="chat">按聊天排序</option>
            <option value="none">不排序</option>
          </select>
          <small
            >按聊天排序：调用前等待同一聊天中更早的请求结束，用于会修改共享状态的工具。</small
          >
        </label>
        <label
          v-if="riskOverrides !== undefined && selected.has(keyOf(tool))"
          class="tool-ordering"
        >
          <span>行为风险分层</span>
          <select
            :value="riskOverrideValue(tool)"
            :disabled="disabled"
            @change="setRiskOverride(tool, $event)"
          >
            <option value="">
              跟随插件声明（{{ riskLabel[declaredRisk(tool)] }}）
            </option>
            <option value="read">只读（read）</option>
            <option value="write">写入（write）</option>
            <option value="destructive">高危（destructive）</option>
          </select>
          <small
            >用于授权策略按行为分层批量放行；未声明的第三方工具默认归类为「写入」。</small
          >
        </label>
        <details class="tool-description">
          <summary>查看完整描述</summary>
          <p>{{ tool.definition.description || "服务未提供描述。" }}</p>
        </details>
      </article>
      <p v-if="!visible.length" class="tool-empty">
        没有符合条件的工具，请调整搜索或筛选。
      </p>
    </div>
    <p class="tool-help">
      显示 {{ visible.length }} 项 ·
      保存前请审阅所选工具的用途、数据访问及副作用。
    </p>
  </section>
</template>

<style scoped>
.tool-picker {
  min-width: 0;
}
.tool-ordering {
  margin-top: 8px;
}
.tool-ordering select {
  max-width: 320px;
}
.tool-picker-heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 16px;
}
.tool-picker-heading h3 {
  margin: 0 0 8px;
}
.tool-picker-heading p,
.tool-help {
  margin: 0;
  color: var(--bubblepilot-muted, #64748b);
  font-size: 13px;
  line-height: 1.6;
  font-weight: 400;
}
.tool-count {
  flex-shrink: 0;
  padding: 5px 10px;
  border-radius: 20px;
  background: rgba(10, 132, 255, 0.08);
  color: #2563a5;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.tool-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 10px;
}
.tool-filters input,
.tool-filters select,
.tool-filters button {
  border: 1px solid #cbd5e1;
  border-radius: 9px;
  padding: 9px 12px;
  background: var(--bubblepilot-surface, #fff);
  color: inherit;
  font: inherit;
  min-width: 0;
}
.tool-filters select,
.tool-filters button {
  width: auto;
}
.tool-filters input {
  width: auto;
  flex: 1 1 240px;
}
.tool-filters button {
  cursor: pointer;
}
.tool-list {
  display: grid;
  gap: 10px;
  margin: 14px 0;
}
.tool-item {
  border: 1px solid var(--bubblepilot-line, #dce2ea);
  border-radius: 12px;
  padding: 14px;
  min-width: 0;
  background: var(--bubblepilot-surface, #fff);
}
.tool-item.is-selected {
  border-color: #9fbeda;
  background: rgba(10, 132, 255, 0.025);
}
.tool-item .tool-toggle {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  gap: 12px;
  align-items: start;
  cursor: pointer;
  margin: 0;
}
.tool-toggle input {
  width: 18px;
  height: 18px;
  margin: 2px 0 0;
  accent-color: #337fb9;
}
.tool-title {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.tool-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.tool-risk-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  line-height: 1.4;
  border: 1px solid var(--bubblepilot-neutral-line);
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-neutral);
}
.tool-risk-badge.risk-read {
  border-color: var(--bubblepilot-success-line);
  background: var(--bubblepilot-success-bg);
  color: var(--bubblepilot-success);
}
.tool-risk-badge.risk-write {
  border-color: var(--bubblepilot-warning-line);
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
}
.tool-risk-badge.risk-destructive {
  border-color: var(--bubblepilot-danger-line);
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
}
.tool-title strong {
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.tool-server,
.tool-selection {
  font-size: 12px;
  color: var(--bubblepilot-muted, #64748b);
  font-weight: 400;
}
.tool-description {
  margin: 10px 0 0 32px;
}
.tool-description summary {
  cursor: pointer;
  color: #426b8c;
  font-size: 13px;
  width: fit-content;
}
.tool-description p {
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.7;
  font-weight: 400;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--bubblepilot-muted, #64748b);
}
.tool-empty {
  padding: 20px;
  text-align: center;
  color: var(--bubblepilot-muted, #64748b);
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
input:focus-visible,
select:focus-visible,
button:focus-visible,
summary:focus-visible {
  outline: 2px solid #337fb9;
  outline-offset: 3px;
}
@media (max-width: 640px) {
  .tool-picker-heading {
    flex-wrap: wrap;
  }
  .tool-filters input {
    flex-basis: 100%;
  }
  .tool-filters select {
    flex: 1;
  }
  .tool-item {
    padding: 12px;
  }
  .tool-toggle {
    column-gap: 8px;
  }
  .tool-selection {
    display: none;
  }
  .tool-description {
    margin-left: 32px;
  }
}
</style>
