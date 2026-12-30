<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, vue/no-mutating-props */
import { ArrowRight, Puzzle, ShieldCheck } from "@lucide/vue";
import TriggerPreview from "./TriggerPreview.vue";
import { executionPolicy } from "../../../../../modules/ai/execution-policy";
import ContextTemplateEditor from "./ContextTemplateEditor.vue";

const contextTemplateReferences = [
  {
    token: "context.event.type",
    label: "触发类型（message / chat-idle / scheduled-task）",
  },
  { token: "context.event.message.text", label: "当前消息文本" },
  { token: "context.event.message.senderId", label: "当前发送者标识" },
  {
    token: "context.event.message.providerMessageId",
    label: "当前消息 Provider ID",
  },
  { token: "context.event.message.sentAt", label: "当前消息时间" },
  { token: "context.event.message.contentType", label: "当前消息类型" },
  { token: "context.event.message.isFromMe", label: "是否由自己发送" },
  { token: "context.event.message.attachments", label: "当前消息附件（JSON）" },
  { token: "context.event.message.attachmentCount", label: "当前消息附件数量" },
  { token: "context.event.message.linkPreview", label: "当前链接预览（JSON）" },
  { token: "context.event.message.linkPreview.status", label: "链接预览状态" },
  {
    token: "context.event.message.linkPreview.items",
    label: "链接预览列表（JSON）",
  },
  { token: "context.event.message.linkPreview.count", label: "链接预览数量" },
  {
    token: "context.event.message.linkPreview.primary.url",
    label: "主链接 URL",
  },
  {
    token: "context.event.message.linkPreview.primary.title",
    label: "主链接标题",
  },
  {
    token: "context.event.message.linkPreview.primary.summary",
    label: "主链接摘要",
  },
  {
    token: "context.event.message.linkPreview.primary.siteName",
    label: "主链接站点",
  },
  { token: "context.event.chat.providerChatId", label: "当前 Chat ID" },
  { token: "context.event.chat.type", label: "当前聊天类型" },
  { token: "context.event.chat.displayName", label: "当前聊天名称" },
  { token: "context.event.provider", label: "当前消息 Provider" },
  { token: "context.history.messages", label: "聊天历史（JSON）" },
  { token: "context.history.count", label: "聊天历史数量" },
  { token: "context.history.participants", label: "聊天成员映射（JSON）" },
];
const props = defineProps<{
  node: any | null;
  config: Record<string, any>;
  workflowId?: string;
  references?: Array<string | { value: string; label: string }>;
}>();
const emit = defineEmits<{
  (event: "update:name", value: string): void;
  (event: "update:input", port: string, value: any): void;
  (event: "remove"): void;
  (event: "close"): void;
}>();
function referenceValue(port: string): string {
  const value = props.node?.data?.inputs?.[port];
  if (!value) return "literal";
  if (value.kind === "path") return `path:${value.path}`;
  if (value.kind === "output") return `output:${value.blockId}:${value.port}`;
  return "literal";
}
function updateReference(port: string, value: string) {
  if (value === "literal")
    emit("update:input", port, { kind: "literal", value: "" });
  else if (value.startsWith("path:"))
    emit("update:input", port, { kind: "path", path: value.slice(5) });
  else if (value.startsWith("output:")) {
    const [, blockId, outputPort] = value.split(":");
    emit("update:input", port, { kind: "output", blockId, port: outputPort });
  }
}
function jsonValue(name: string): string {
  const value = props.config[name];
  return Array.isArray(value) ? value.join("\n") : JSON.stringify(value ?? []);
}
function updateJson(name: string, raw: string) {
  try {
    const parsed = JSON.parse(raw);
    props.config[name] = parsed;
  } catch {
    props.config[name] = raw
      .split(/\r?\n|,/u)
      .map((item) => item.trim())
      .filter(Boolean);
  }
}
function firstArrayValue(name: string): string {
  const value = props.config[name];
  return Array.isArray(value) && value.length > 0 ? String(value[0]) : "";
}
function updateSingleArray(name: string, value: string) {
  props.config[name] = value ? [value] : [];
}
function referenceOptionValue(reference: string | { value: string }): string {
  return typeof reference === "string" ? reference : reference.value;
}
function referenceOptionLabel(
  reference: string | { value: string; label: string },
): string {
  return typeof reference === "string" ? reference : reference.label;
}
function templateReferences() {
  const outputs = (props.references ?? []).flatMap((reference) => {
    const value = referenceOptionValue(reference);
    const match = /^output:([^:]+):([^:]+)$/u.exec(value);
    if (!match?.[1] || !match[2]) return [];
    return [
      {
        token: `context.outputs.${match[1]}.${match[2]}`,
        label: referenceOptionLabel(reference),
      },
    ];
  });
  return [...contextTemplateReferences, ...outputs];
}
function configVisible(item: any): boolean {
  if (
    props.node?.data.block.type === "message-trigger" &&
    item.name === "chatIds"
  )
    return false;
  if (!item.visibleWhen) return true;
  return props.config[item.visibleWhen.field] === item.visibleWhen.equals;
}
</script>
<template>
  <aside v-if="node" class="workflow-node-inspector">
    <div class="workflow-inspector-head">
      <div>
        <small>动作块</small>
        <h3>{{ node.data.label }}</h3>
      </div>
      <button
        type="button"
        aria-label="关闭节点设置"
        title="关闭节点设置"
        @click="emit('close')"
      >
        ×
      </button>
    </div>
    <section
      v-if="node.data.block.type === 'message-trigger'"
      class="capability-redirect-card"
    >
      <RouterLink
        class="authorization-link"
        :to="{
          path: '/permissions',
          query: {
            tab: 'interaction',
            ...(props.workflowId ? { workflowId: props.workflowId } : {}),
          },
        }"
      >
        <ShieldCheck :size="16" />互动能力授权<ArrowRight :size="15" />
      </RouterLink>
      <p>调整消息响应、定时提醒和主动发言的聊天范围。保存后即时生效。</p>
    </section>
    <section
      v-else-if="node.data.block.type === 'ai-chat'"
      class="capability-redirect-card"
    >
      <RouterLink
        class="authorization-link"
        :to="{
          path: '/permissions',
          query: {
            tab: 'plugins',
            ...(props.workflowId ? { workflowId: props.workflowId } : {}),
          },
        }"
      >
        <Puzzle :size="16" />外部插件授权<ArrowRight :size="15" />
      </RouterLink>
      <p>管理插件、沙箱附件、回图与生图权限。</p>
      <div class="capability-redirect-links">
        内置能力
        <RouterLink to="/ai#search-settings">联网搜索</RouterLink>
        <RouterLink to="/memes">表情包库</RouterLink>
      </div>
    </section>
    <label
      >节点名称<input
        :value="node.data.label"
        maxlength="80"
        @input="emit('update:name', ($event.target as HTMLInputElement).value)"
    /></label>
    <p class="workflow-inspector-description">
      {{ node.data.block.description }}
    </p>
    <div v-if="node.data.block.type === 'ai-chat'">
      <label
        >期望回答字符数<input
          :value="
            config.targetOutputCharacters ??
            executionPolicy.chat.targetCharacters
          "
          type="number"
          min="1"
          :max="executionPolicy.chat.maxTargetCharacters"
          @input="
            config.targetOutputCharacters = Number(
              ($event.target as HTMLInputElement).value,
            )
          "
      /></label>
      <p>
        提示词目标；异常保护为
        {{
          (config.targetOutputCharacters ??
            executionPolicy.chat.targetCharacters) *
          executionPolicy.protectionFactor
        }}
        字符，超过目标但未超过保护值的完整回答仍可发送。
      </p>
      <label
        >生成 Token 上限<input
          :value="config.maxOutputTokens ?? executionPolicy.chat.maxTokens"
          type="number"
          min="1"
          :max="executionPolicy.chat.maxTokens"
          @input="
            config.maxOutputTokens = Number(
              ($event.target as HTMLInputElement).value,
            )
          "
      /></label>
      <small>Token 可能包含推理消耗，与中文字数没有固定比例。</small>
    </div>
    <div v-if="node.data.block.inputs.length" class="workflow-inspector-inputs">
      <strong>输入引用</strong
      ><label v-for="input in node.data.block.inputs" :key="input.name"
        ><span>{{ input.label }}</span
        ><select
          :value="referenceValue(input.name)"
          @change="
            updateReference(
              input.name,
              ($event.target as HTMLSelectElement).value,
            )
          "
        >
          <option value="literal">固定值（在动作配置中填写）</option>
          <option value="path:context.event.message.text">当前消息文本</option>
          <option value="path:context.event.message.linkPreview.items">
            当前链接预览
          </option>
          <option value="path:context.history.messages">聊天历史消息</option>
          <option value="path:context.history.count">历史消息数量</option>
          <option value="path:context.history.participants">
            聊天成员映射
          </option>
          <option
            v-for="reference in props.references ?? []"
            :key="referenceOptionValue(reference)"
            :value="referenceOptionValue(reference)"
          >
            {{ referenceOptionLabel(reference) }}
          </option>
        </select></label
      >
    </div>
    <div
      v-for="item in node.data.block.config.filter(configVisible)"
      :key="item.name"
      class="workflow-inspector-field"
    >
      <label
        ><span>{{ item.label }}</span
        ><ContextTemplateEditor
          v-if="item.type === 'template'"
          :model-value="String(props.config[item.name] ?? '')"
          :references="templateReferences()"
          @update:model-value="
            (value) => (props.config[item.name] = value)
          " /><select
          v-else-if="item.type === 'select'"
          v-model="props.config[item.name]"
        >
          <option
            v-for="option in item.options ?? []"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option></select
        ><select
          v-else-if="item.type === 'select-array'"
          :value="firstArrayValue(item.name)"
          @change="
            updateSingleArray(
              item.name,
              ($event.target as HTMLSelectElement).value,
            )
          "
        >
          <option value="">{{ item.emptyLabel ?? "不限" }}</option>
          <option
            v-for="option in item.options ?? []"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option></select
        ><textarea
          v-else-if="item.type === 'json'"
          :value="jsonValue(item.name)"
          rows="3"
          @input="
            updateJson(item.name, ($event.target as HTMLTextAreaElement).value)
          "
        ></textarea
        ><input
          v-else-if="item.type === 'number'"
          :value="props.config[item.name]"
          type="number"
          @input="
            props.config[item.name] = Number(
              ($event.target as HTMLInputElement).value,
            )
          " /><input
          v-else-if="item.type !== 'boolean'"
          v-model="props.config[item.name]"
          type="text" /><input
          v-else
          v-model="props.config[item.name]"
          type="checkbox"
      /></label>
      <small>{{ item.description }}</small>
    </div>
    <TriggerPreview
      v-if="node.data.block.type === 'message-trigger'"
      :config="props.config"
    />
    <button class="button danger-ghost" type="button" @click="emit('remove')">
      删除动作块
    </button>
  </aside>
</template>

<style scoped>
.capability-redirect-card {
  display: grid;
  gap: var(--bubblepilot-space-1);
  padding: var(--bubblepilot-space-2) var(--bubblepilot-space-3);
  margin-bottom: var(--bubblepilot-space-3);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-info-bg);
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-neutral);
  line-height: 1.55;
}
.capability-redirect-card p {
  margin: 0;
}
.capability-redirect-card a {
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 73%,
    var(--bubblepilot-text)
  );
  font-weight: 600;
}
.capability-redirect-card a:hover {
  text-decoration: underline;
}
.authorization-link,
.capability-redirect-links {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  min-height: 26px;
}
.authorization-link {
  font-size: var(--bubblepilot-text-md);
}
.authorization-link svg:last-child {
  margin-left: auto;
}
.capability-redirect-links {
  flex-wrap: wrap;
}
</style>
