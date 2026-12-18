<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from "@lucide/vue";
import AdminFormDialog from "./AdminFormDialog.vue";
import DismissibleMessage from "./DismissibleMessage.vue";
import ToggleSwitch from "./ToggleSwitch.vue";
import { apiAllPages, apiRequest, errorMessage } from "../services/api";
import { confirmAction } from "../services/confirm";
import { useSessionStore } from "../stores/session";
import { formatDateTime } from "../utils/format";

type ToolRiskTier = "read" | "write" | "destructive";
type ChatScope = "all" | "chat";

interface PluginSummary {
  id: string;
  name: string;
  enabled: boolean;
}

interface WorkflowSummary {
  id: string;
  name: string;
  status: string;
}

interface ChatSummary {
  id: string;
  displayName: string | null;
  providerChatId: string;
  chatType: string;
}

interface ApprovedTool {
  server: string;
  hash: string;
  definition: { name: string; description: string };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  risk?: ToolRiskTier;
}

interface PluginDetail {
  id: string;
  name: string;
  config: {
    tools: ApprovedTool[];
    disabledTools: string[];
    toolRiskOverrides?: Record<string, ToolRiskTier>;
  };
}

interface AuthorizationRule {
  id: string;
  pluginId: string;
  workflowId: string;
  chatScope: ChatScope;
  chatId: string | null;
  allowRead: boolean;
  allowWrite: boolean;
  allowDestructive: boolean;
  extraAllowedTools: string[];
  excludedTools: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  pluginName?: string;
  workflowName?: string;
  chatDisplayName?: string | null;
}

interface EditorForm {
  id: string | null;
  pluginId: string;
  workflowId: string;
  chatScope: ChatScope;
  chatId: string;
  allowRead: boolean;
  allowWrite: boolean;
  allowDestructive: boolean;
  extraAllowedTools: string[];
  excludedTools: string[];
  enabled: boolean;
}

const riskLabel: Record<ToolRiskTier, string> = {
  read: "只读",
  write: "写入",
  destructive: "高危",
};

const session = useSessionStore();
const busy = ref(false);
const saveBusy = ref(false);
const error = ref("");
const notice = ref("");

const rules = ref<AuthorizationRule[]>([]);
const plugins = ref<PluginSummary[]>([]);
const workflows = ref<WorkflowSummary[]>([]);
const chats = ref<ChatSummary[]>([]);

const filterPluginId = ref("");
const filterWorkflowId = ref("");
const filterScope = ref<"" | ChatScope>("");

const editorOpen = ref(false);
const form = ref<EditorForm>(emptyForm());
const pluginDetailCache = ref<Record<string, PluginDetail>>({});
const loadingDetail = ref(false);

function emptyForm(): EditorForm {
  return {
    id: null,
    pluginId: "",
    workflowId: "",
    chatScope: "all",
    chatId: "",
    allowRead: true,
    allowWrite: false,
    allowDestructive: false,
    extraAllowedTools: [],
    excludedTools: [],
    enabled: true,
  };
}

const pluginMap = computed(
  () => new Map(plugins.value.map((item) => [item.id, item])),
);
const workflowMap = computed(
  () => new Map(workflows.value.map((item) => [item.id, item])),
);
const chatMap = computed(
  () => new Map(chats.value.map((item) => [item.id, item])),
);

const filteredRules = computed(() =>
  rules.value.filter((rule) => {
    if (filterPluginId.value && rule.pluginId !== filterPluginId.value) {
      return false;
    }
    if (filterWorkflowId.value && rule.workflowId !== filterWorkflowId.value) {
      return false;
    }
    if (filterScope.value && rule.chatScope !== filterScope.value) {
      return false;
    }
    return true;
  }),
);

function chatLabel(chat: ChatSummary): string {
  const name = chat.displayName?.trim() || chat.providerChatId;
  return chat.chatType === "group" ? `${name}（群聊）` : `${name}（私聊）`;
}

function rulePluginName(rule: AuthorizationRule): string {
  return (
    rule.pluginName ?? pluginMap.value.get(rule.pluginId)?.name ?? rule.pluginId
  );
}

function ruleWorkflowName(rule: AuthorizationRule): string {
  return (
    rule.workflowName ??
    workflowMap.value.get(rule.workflowId)?.name ??
    rule.workflowId
  );
}

function ruleChatName(rule: AuthorizationRule): string {
  if (rule.chatScope === "all") return "全部聊天（默认）";
  if (rule.chatDisplayName) return rule.chatDisplayName;
  const chat = rule.chatId ? chatMap.value.get(rule.chatId) : undefined;
  return chat ? chatLabel(chat) : (rule.chatId ?? "未知聊天");
}

function effectiveToolRisk(
  detail: PluginDetail,
  tool: ApprovedTool,
): ToolRiskTier {
  const key = `${tool.server}/${tool.definition.name}`;
  const override = detail.config.toolRiskOverrides?.[key];
  if (override) return override;
  if (tool.risk) return tool.risk;
  if (tool.annotations?.destructiveHint) return "destructive";
  if (tool.annotations?.readOnlyHint) return "read";
  return "write";
}

const activePluginTools = computed(() => {
  const detail = form.value.pluginId
    ? pluginDetailCache.value[form.value.pluginId]
    : undefined;
  if (!detail) return [];
  const disabled = new Set(detail.config.disabledTools ?? []);
  return detail.config.tools
    .map((tool) => {
      const key = `${tool.server}/${tool.definition.name}`;
      return {
        key,
        name: tool.definition.name,
        server: tool.server,
        description: tool.definition.description,
        risk: effectiveToolRisk(detail, tool),
        disabled: disabled.has(key),
      };
    })
    .filter((tool) => !tool.disabled);
});

const tierCounts = computed(() => {
  const counts: Record<ToolRiskTier, number> = {
    read: 0,
    write: 0,
    destructive: 0,
  };
  for (const tool of activePluginTools.value) {
    counts[tool.risk] += 1;
  }
  return counts;
});

function tierAllows(tier: ToolRiskTier): boolean {
  if (tier === "read") return form.value.allowRead;
  if (tier === "write") return form.value.allowWrite;
  return form.value.allowDestructive;
}

function toolOverrideMode(key: string): "follow" | "allow" | "exclude" {
  if (form.value.excludedTools.includes(key)) return "exclude";
  if (form.value.extraAllowedTools.includes(key)) return "allow";
  return "follow";
}

function setToolOverride(key: string, mode: string) {
  form.value.extraAllowedTools = form.value.extraAllowedTools.filter(
    (item) => item !== key,
  );
  form.value.excludedTools = form.value.excludedTools.filter(
    (item) => item !== key,
  );
  if (mode === "allow") {
    form.value.extraAllowedTools = [...form.value.extraAllowedTools, key];
  } else if (mode === "exclude") {
    form.value.excludedTools = [...form.value.excludedTools, key];
  }
}

const previewAllowedCount = computed(() => {
  if (!form.value.enabled) return 0;
  const extra = new Set(form.value.extraAllowedTools);
  const excluded = new Set(form.value.excludedTools);
  return activePluginTools.value.filter(
    (tool) =>
      !excluded.has(tool.key) && (tierAllows(tool.risk) || extra.has(tool.key)),
  ).length;
});

async function ensurePluginDetail(pluginId: string) {
  if (!pluginId || pluginDetailCache.value[pluginId]) return;
  loadingDetail.value = true;
  try {
    const detail = await apiRequest<PluginDetail>(
      `/api/v1/plugins/${pluginId}`,
    );
    pluginDetailCache.value = {
      ...pluginDetailCache.value,
      [pluginId]: detail,
    };
  } catch {
    // Keep editor usable even if detail fetch fails.
  } finally {
    loadingDetail.value = false;
  }
}

watch(
  () => form.value.pluginId,
  (pluginId) => {
    if (editorOpen.value && pluginId) {
      void ensurePluginDetail(pluginId);
    }
  },
);

async function load() {
  busy.value = true;
  error.value = "";
  try {
    const [ruleList, pluginList, workflowList, chatList] = await Promise.all([
      apiRequest<AuthorizationRule[]>("/api/v1/plugin-authorizations"),
      apiRequest<PluginSummary[]>("/api/v1/plugins"),
      apiRequest<WorkflowSummary[]>("/api/v1/workflows"),
      apiAllPages<ChatSummary>("/api/v1/chats?limit=100").catch(() => []),
    ]);
    rules.value = ruleList;
    plugins.value = pluginList;
    workflows.value = workflowList;
    chats.value = chatList;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

function openCreate() {
  error.value = "";
  notice.value = "";
  const firstPlugin = filterPluginId.value || plugins.value[0]?.id || "";
  const firstWorkflow = filterWorkflowId.value || workflows.value[0]?.id || "";
  form.value = {
    ...emptyForm(),
    pluginId: firstPlugin,
    workflowId: firstWorkflow,
  };
  editorOpen.value = true;
  if (firstPlugin) void ensurePluginDetail(firstPlugin);
}

function openEdit(rule: AuthorizationRule) {
  error.value = "";
  notice.value = "";
  form.value = {
    id: rule.id,
    pluginId: rule.pluginId,
    workflowId: rule.workflowId,
    chatScope: rule.chatScope,
    chatId: rule.chatId ?? "",
    allowRead: rule.allowRead,
    allowWrite: rule.allowWrite,
    allowDestructive: rule.allowDestructive,
    extraAllowedTools: [...rule.extraAllowedTools],
    excludedTools: [...rule.excludedTools],
    enabled: rule.enabled,
  };
  editorOpen.value = true;
  void ensurePluginDetail(rule.pluginId);
}

const canSave = computed(() => {
  if (!form.value.pluginId || !form.value.workflowId) return false;
  if (form.value.chatScope === "chat" && !form.value.chatId) return false;
  return true;
});

async function save() {
  if (!canSave.value || saveBusy.value) return;
  saveBusy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest<AuthorizationRule>("/api/v1/plugin-authorizations", {
      method: "PUT",
      body: JSON.stringify({
        pluginId: form.value.pluginId,
        workflowId: form.value.workflowId,
        chatScope: form.value.chatScope,
        chatId: form.value.chatScope === "chat" ? form.value.chatId : null,
        allowRead: form.value.allowRead,
        allowWrite: form.value.allowWrite,
        allowDestructive: form.value.allowDestructive,
        extraAllowedTools: form.value.extraAllowedTools,
        excludedTools: form.value.excludedTools,
        enabled: form.value.enabled,
      }),
    });
    editorOpen.value = false;
    await load();
    notice.value = "插件授权策略已保存并生效。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    saveBusy.value = false;
  }
}

async function removeRule(rule: AuthorizationRule) {
  if (!session.sensitiveActive) {
    session.requestUnlock();
    return;
  }
  const scopeDesc =
    rule.chatScope === "all"
      ? `工作流「${ruleWorkflowName(rule)}」的全部聊天默认规则`
      : `聊天「${ruleChatName(rule)}」的覆盖规则`;
  if (
    !(await confirmAction(
      `确认删除插件「${rulePluginName(rule)}」在${scopeDesc}？删除后将立即停止按该规则放行（若为指定聊天覆盖规则，将回退到默认规则）。`,
      { title: "删除授权策略？", confirmText: "删除策略", danger: true },
    ))
  ) {
    return;
  }
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest(`/api/v1/plugin-authorizations/${rule.id}`, {
      method: "DELETE",
    });
    await load();
    notice.value = "授权策略已删除。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

onMounted(() => void load());
</script>

<template>
  <section id="plugin-authorizations" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">权限控制</p>
        <h2>插件授权策略</h2>
      </div>
      <div class="auth-actions">
        <button class="button secondary" :disabled="busy" @click="load">
          <RefreshCw :size="16" />刷新
        </button>
        <button
          class="button primary"
          :disabled="busy || !plugins.length || !workflows.length"
          @click="openCreate"
        >
          <Plus :size="16" />新增授权策略
        </button>
      </div>
    </div>

    <p class="panel-description">
      按「工作流 × 聊天范围 × 行为分层（只读 / 写入 /
      高危）」统一授权外部插件。指定聊天的规则（含停用）优先并覆盖该工作流的「全部聊天」默认规则，确保同一聊天工具列表稳定、命中上下文缓存。
    </p>

    <DismissibleMessage v-if="notice" @close="notice = ''">{{
      notice
    }}</DismissibleMessage>
    <DismissibleMessage v-if="error" error @close="error = ''">{{
      error
    }}</DismissibleMessage>

    <div class="auth-filters">
      <select v-model="filterPluginId" aria-label="按插件筛选">
        <option value="">全部插件</option>
        <option v-for="plugin in plugins" :key="plugin.id" :value="plugin.id">
          {{ plugin.name }}{{ plugin.enabled ? "" : "（停用）" }}
        </option>
      </select>
      <select v-model="filterWorkflowId" aria-label="按工作流筛选">
        <option value="">全部工作流</option>
        <option v-for="wf in workflows" :key="wf.id" :value="wf.id">
          {{ wf.name }}
        </option>
      </select>
      <select v-model="filterScope" aria-label="按作用范围筛选">
        <option value="">全部范围</option>
        <option value="all">全部聊天（默认）</option>
        <option value="chat">指定聊天（覆盖）</option>
      </select>
    </div>

    <div v-if="filteredRules.length" class="auth-rule-list">
      <article
        v-for="rule in filteredRules"
        :key="rule.id"
        class="auth-rule-card"
        :class="{ 'is-disabled': !rule.enabled }"
      >
        <div class="auth-rule-head">
          <div class="auth-rule-identity">
            <span class="auth-plugin-name">
              <ShieldCheck :size="16" aria-hidden="true" />
              <strong>{{ rulePluginName(rule) }}</strong>
              <span
                v-if="pluginMap.get(rule.pluginId)?.enabled === false"
                class="table-status danger"
                >插件已停用</span
              >
            </span>
            <span class="auth-meta">
              工作流：{{ ruleWorkflowName(rule) }} · 范围：{{
                ruleChatName(rule)
              }}
            </span>
          </div>
          <div class="auth-rule-status">
            <span
              class="table-status"
              :class="rule.chatScope === 'chat' ? 'tone-info' : 'neutral'"
            >
              {{ rule.chatScope === "chat" ? "指定聊天覆盖" : "默认策略" }}
            </span>
            <span
              class="table-status"
              :class="rule.enabled ? 'tone-success' : 'danger'"
            >
              {{
                rule.enabled
                  ? "已启用"
                  : rule.chatScope === "chat"
                    ? "已停用（明确拒绝）"
                    : "已停用"
              }}
            </span>
          </div>
        </div>

        <div class="auth-rule-tiers">
          <span
            class="tier-pill"
            :class="rule.allowRead ? 'risk-read' : 'tier-off'"
          >
            {{ rule.allowRead ? "✓ 只读" : "✕ 只读" }}
          </span>
          <span
            class="tier-pill"
            :class="rule.allowWrite ? 'risk-write' : 'tier-off'"
          >
            {{ rule.allowWrite ? "✓ 写入" : "✕ 写入" }}
          </span>
          <span
            class="tier-pill"
            :class="rule.allowDestructive ? 'risk-destructive' : 'tier-off'"
          >
            {{ rule.allowDestructive ? "✓ 高危" : "✕ 高危" }}
          </span>
          <span
            v-if="rule.extraAllowedTools.length"
            class="tier-pill tier-extra"
          >
            +{{ rule.extraAllowedTools.length }} 额外放行
          </span>
          <span v-if="rule.excludedTools.length" class="tier-pill tier-exclude">
            -{{ rule.excludedTools.length }} 单独排除
          </span>
        </div>

        <footer class="auth-rule-footer">
          <small>更新于 {{ formatDateTime(rule.updatedAt) }}</small>
          <div class="auth-rule-buttons">
            <button
              type="button"
              class="button secondary tiny"
              :disabled="busy"
              @click="openEdit(rule)"
            >
              <Pencil :size="14" />编辑
            </button>
            <button
              type="button"
              class="button danger-ghost tiny"
              :disabled="busy"
              @click="removeRule(rule)"
            >
              <Trash2 :size="14" />删除
            </button>
          </div>
        </footer>
      </article>
    </div>

    <p v-else-if="!busy" class="empty-cell">
      暂无匹配的插件授权策略。点击「新增授权策略」为工作流或指定聊天配置插件访问权限。
    </p>

    <AdminFormDialog
      v-if="editorOpen"
      :sensitive-required="true"
      :title="form.id ? '编辑插件授权策略' : '新增插件授权策略'"
      :busy="saveBusy"
      :draft="form"
      @close="editorOpen = false"
    >
      <div class="auth-editor">
        <label class="auth-field">
          <span>插件</span>
          <select v-model="form.pluginId" :disabled="Boolean(form.id)">
            <option value="" disabled>选择插件</option>
            <option
              v-for="plugin in plugins"
              :key="plugin.id"
              :value="plugin.id"
            >
              {{ plugin.name }}{{ plugin.enabled ? "" : "（当前已停用）" }}
            </option>
          </select>
        </label>

        <label class="auth-field">
          <span>目标工作流</span>
          <select v-model="form.workflowId" :disabled="Boolean(form.id)">
            <option value="" disabled>选择工作流</option>
            <option v-for="wf in workflows" :key="wf.id" :value="wf.id">
              {{ wf.name }}
            </option>
          </select>
        </label>

        <div class="auth-field">
          <span>作用范围</span>
          <div class="scope-choices">
            <label class="scope-option">
              <input
                v-model="form.chatScope"
                type="radio"
                value="all"
                :disabled="Boolean(form.id)"
                @change="form.chatId = ''"
              />
              <span>全部聊天（工作流默认）</span>
            </label>
            <label class="scope-option">
              <input
                v-model="form.chatScope"
                type="radio"
                value="chat"
                :disabled="Boolean(form.id)"
              />
              <span>指定聊天（覆盖默认规则）</span>
            </label>
          </div>
        </div>

        <label v-if="form.chatScope === 'chat'" class="auth-field">
          <span>目标聊天</span>
          <select v-model="form.chatId" :disabled="Boolean(form.id)">
            <option value="" disabled>选择聊天</option>
            <option v-for="chat in chats" :key="chat.id" :value="chat.id">
              {{ chatLabel(chat) }}
            </option>
          </select>
        </label>

        <div class="auth-switch-row">
          <div>
            <strong>启用此策略</strong>
            <small>
              {{
                form.chatScope === "chat"
                  ? "停用指定聊天规则时，会明确拒绝该聊天调用此插件（不会回退到全部聊天默认规则）。"
                  : "停用默认规则时，仅命中的指定聊天覆盖规则会继续生效。"
              }}
            </small>
          </div>
          <ToggleSwitch v-model="form.enabled" label="启用此策略" />
        </div>

        <fieldset class="tier-fieldset">
          <legend>按行为风险分层批量授权</legend>
          <label class="tier-check">
            <input v-model="form.allowRead" type="checkbox" />
            <span class="tier-pill risk-read">只读（read）</span>
            <small>查询、检索、读取状态（{{ tierCounts.read }} 个工具）</small>
          </label>
          <label class="tier-check">
            <input v-model="form.allowWrite" type="checkbox" />
            <span class="tier-pill risk-write">写入（write）</span>
            <small
              >创建订阅、生成内容、修改普通状态（{{
                tierCounts.write
              }}
              个工具）</small
            >
          </label>
          <label class="tier-check">
            <input v-model="form.allowDestructive" type="checkbox" />
            <span class="tier-pill risk-destructive">高危（destructive）</span>
            <small
              >删除文件/记录、执行高影响变更（{{
                tierCounts.destructive
              }}
              个工具）</small
            >
          </label>
        </fieldset>

        <details v-if="activePluginTools.length" class="tool-override-panel">
          <summary>
            单工具微调（预计放行 {{ previewAllowedCount }} /
            {{ activePluginTools.length }} 个工具）
          </summary>
          <p class="override-hint">
            绝大多数场景仅勾选上方行为分层即可；如有特殊需求，可对单个工具设置「额外放行」或「单独排除」（排除优先级最高）。
          </p>
          <div class="override-list">
            <div
              v-for="tool in activePluginTools"
              :key="tool.key"
              class="override-item"
            >
              <div class="override-meta">
                <strong>{{ tool.name }}</strong>
                <span class="tier-pill" :class="`risk-${tool.risk}`">{{
                  riskLabel[tool.risk]
                }}</span>
                <small>{{ tool.server }}</small>
              </div>
              <select
                :value="toolOverrideMode(tool.key)"
                :aria-label="`${tool.name} 微调策略`"
                @change="
                  setToolOverride(
                    tool.key,
                    ($event.target as HTMLSelectElement).value,
                  )
                "
              >
                <option value="follow">
                  跟随分层（{{ tierAllows(tool.risk) ? "允许" : "拒绝" }}）
                </option>
                <option value="allow">额外放行</option>
                <option value="exclude">单独排除</option>
              </select>
            </div>
          </div>
        </details>
        <p v-else-if="loadingDetail" class="override-hint">
          正在加载该插件的工具列表…
        </p>
      </div>

      <template #actions>
        <button
          type="button"
          class="button primary"
          :disabled="!canSave || saveBusy"
          @click="save"
        >
          {{ saveBusy ? "正在保存…" : "保存授权策略" }}
        </button>
      </template>
    </AdminFormDialog>
  </section>
</template>

<style scoped>
.auth-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.auth-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
  margin: var(--bubblepilot-space-3) 0 var(--bubblepilot-space-4);
}
.auth-filters select {
  padding: var(--bubblepilot-space-2) var(--bubblepilot-space-3);
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: 10px;
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font: inherit;
  min-width: 160px;
  max-width: 100%;
}
.auth-rule-list {
  display: grid;
  gap: var(--bubblepilot-space-3);
}
.auth-rule-card {
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface);
  padding: var(--bubblepilot-space-4);
  display: grid;
  gap: var(--bubblepilot-space-3);
  min-width: 0;
}
.auth-rule-card.is-disabled {
  background: var(--bubblepilot-surface-subtle);
}
.auth-rule-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--bubblepilot-space-2);
}
.auth-rule-identity {
  display: grid;
  gap: var(--bubblepilot-space-1);
  min-width: 0;
}
.auth-plugin-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  color: var(--bubblepilot-text);
}
.auth-meta {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
  overflow-wrap: anywhere;
}
.auth-rule-status {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.auth-rule-tiers {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.tier-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  border: 1px solid var(--bubblepilot-neutral-line);
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-neutral);
}
.tier-pill.risk-read {
  border-color: var(--bubblepilot-success-line);
  background: var(--bubblepilot-success-bg);
  color: var(--bubblepilot-success);
}
.tier-pill.risk-write {
  border-color: var(--bubblepilot-warning-line);
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
}
.tier-pill.risk-destructive {
  border-color: var(--bubblepilot-danger-line);
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
}
.tier-pill.tier-off {
  opacity: 0.65;
}
.tier-pill.tier-extra {
  border-color: var(--bubblepilot-info-line);
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-info);
}
.tier-pill.tier-exclude {
  border-color: var(--bubblepilot-danger-line);
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
}
.auth-rule-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  padding-top: var(--bubblepilot-space-2);
  border-top: 1px solid var(--bubblepilot-line);
  color: var(--bubblepilot-muted);
}
.auth-rule-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.auth-editor {
  display: grid;
  gap: var(--bubblepilot-space-4);
}
.auth-field {
  display: grid;
  gap: var(--bubblepilot-space-1);
}
.auth-field > span {
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  color: var(--bubblepilot-text);
}
.auth-field select {
  padding: var(--bubblepilot-space-2) var(--bubblepilot-space-3);
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: 10px;
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font: inherit;
  min-width: 0;
  max-width: 100%;
}
.scope-choices {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-3);
}
.scope-option {
  display: inline-flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  font-size: var(--bubblepilot-text-md);
  cursor: pointer;
}
.auth-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-3);
  border: 1px solid var(--bubblepilot-line);
  border-radius: 12px;
  background: var(--bubblepilot-surface-subtle);
}
.auth-switch-row small {
  display: block;
  margin-top: var(--bubblepilot-space-1);
  color: var(--bubblepilot-muted);
  line-height: 1.5;
}
.tier-fieldset {
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: 12px;
  padding: var(--bubblepilot-space-3);
  margin: 0;
  display: grid;
  gap: var(--bubblepilot-space-3);
}
.tier-fieldset legend {
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  padding: 0 var(--bubblepilot-space-2);
}
.tier-check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  cursor: pointer;
}
.tier-check small {
  color: var(--bubblepilot-muted);
}
.tool-override-panel {
  border: 1px solid var(--bubblepilot-line);
  border-radius: 12px;
  padding: var(--bubblepilot-space-3);
}
.tool-override-panel summary {
  cursor: pointer;
  font-weight: 600;
}
.override-hint {
  margin: var(--bubblepilot-space-2) 0;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
  line-height: 1.5;
}
.override-list {
  display: grid;
  gap: var(--bubblepilot-space-2);
  margin-top: var(--bubblepilot-space-2);
}
.override-item {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-2);
  border-radius: 10px;
  background: var(--bubblepilot-surface-subtle);
}
.override-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  min-width: 0;
}
.override-meta strong {
  font-size: var(--bubblepilot-text-sm);
  overflow-wrap: anywhere;
}
.override-meta small {
  color: var(--bubblepilot-muted);
}
.override-item select {
  padding: 6px 10px;
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: 8px;
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font-size: var(--bubblepilot-text-sm);
}
</style>
