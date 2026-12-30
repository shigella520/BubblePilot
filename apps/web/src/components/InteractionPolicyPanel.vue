<script setup lang="ts">
import {
  ArrowRight,
  Brain,
  Check,
  ChevronDown,
  CornerDownRight,
  Minus,
  X,
  Clock,
  MessageSquare,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
} from "@lucide/vue";
import { computed, onMounted, reactive, ref, watch } from "vue";

import AuthorizationToolbar from "./AuthorizationToolbar.vue";
import AdminFormDialog from "./AdminFormDialog.vue";
import DismissibleMessage from "./DismissibleMessage.vue";
import ToggleSwitch from "./ToggleSwitch.vue";
import { apiAllPages, apiRequest, errorMessage } from "../services/api";
import { useSessionStore } from "../stores/session";

type InteractionCapability = "message" | "scheduled" | "role-memory" | "idle";
type ChatScope = "all" | "chat";
type ViewMode = "by-capability" | "matrix";

interface QuietPeriod {
  days: number[];
  start: string;
  end: string;
}

interface WorkflowSummary {
  id: string;
  name: string;
  status: string;
  botNickname?: string | null;
}

interface ChatSummary {
  id: string;
  displayName: string | null;
  providerChatId: string;
  type: string;
  enabled: boolean;
  messageCount: number;
}

interface InteractionPolicyRule {
  id: string;
  workflowId: string;
  capability: InteractionCapability;
  chatScope: ChatScope;
  chatId: string | null;
  enabled: boolean;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  workflowName?: string | null;
  chatDisplayName?: string | null;
  providerChatId?: string | null;
}

interface CapabilityMeta {
  key: InteractionCapability;
  label: string;
  description: string;
  icon: typeof MessageSquare;
}

interface CellEditForm {
  capability: InteractionCapability;
  chatScope: ChatScope;
  chatId: string | null;
  hasExistingRule: boolean;
  existingRuleId: string | null;
  enabled: boolean;
}

const DEFAULT_IDLE_INSTRUCTION =
  '你是聊天中的 Bot。判断此刻是否适合自然发一条简短消息开启话题或跟进之前的话题。如果最近已经有人离开、话题已自然结束或没有合适内容，返回 skip。只输出 JSON：{"action":"skip","reason":"no-suitable-topic"} 或 {"action":"send","text":"..."}。';

const CAPABILITIES: readonly CapabilityMeta[] = [
  {
    key: "message",
    label: "消息响应",
    description:
      "允许角色响应群聊和私聊消息。唤醒词与语音入口在画布的「收到消息」节点设置。",
    icon: MessageSquare,
  },
  {
    key: "scheduled",
    label: "定时提醒",
    description:
      "允许在聊天中创建和执行提醒。撤销授权会自动取消该聊天的待执行任务。",
    icon: Clock,
  },
  {
    key: "role-memory",
    label: "角色记忆",
    description:
      "允许在对话中注入角色记忆并进行闲置反思。各聊天的记忆独立保存。",
    icon: Brain,
  },
  {
    key: "idle",
    label: "主动发言",
    description: "允许角色在聊天闲置时发起或跟进话题。开启前请检查免打扰时段。",
    icon: Sparkles,
  },
];

const WEEKDAYS = [
  { value: 1, label: "一" },
  { value: 2, label: "二" },
  { value: 3, label: "三" },
  { value: 4, label: "四" },
  { value: 5, label: "五" },
  { value: 6, label: "六" },
  { value: 7, label: "日" },
];

const props = defineProps<{
  workflowId?: string;
}>();

const session = useSessionStore();
const busy = ref(false);
const savingKey = ref("");
const configSaving = ref(false);
const error = ref("");
const notice = ref("");

const policies = ref<InteractionPolicyRule[]>([]);
const workflows = ref<WorkflowSummary[]>([]);
const chats = ref<ChatSummary[]>([]);
const chatsUnavailable = ref(false);

const selectedWorkflowId = ref(props.workflowId ?? "");
const selectedCapability = ref<InteractionCapability>("message");
const viewMode = ref<ViewMode>("by-capability");
const showAllChatsInMatrix = ref(false);

const newOverrideChatId = ref("");
const newOverrideEnabled = ref<boolean>(true);

const cellDialogOpen = ref(false);
const cellDialogBusy = ref(false);
const cellDialogForm = ref<CellEditForm | null>(null);

const scheduledForm = reactive({
  timeZone: "Asia/Shanghai",
  memberPendingLimit: 20,
});

const idleForm = reactive({
  idleMinutes: 60,
  timeZone: "Asia/Shanghai",
  dailyLimit: 2,
  taskInstruction: DEFAULT_IDLE_INSTRUCTION,
  quietPeriods: [
    { days: [1, 2, 3, 4, 5, 6, 7], start: "23:00", end: "09:00" },
  ] as QuietPeriod[],
});

const capabilityMap = computed(
  () => new Map(CAPABILITIES.map((cap) => [cap.key, cap])),
);

const currentCapabilityMeta = computed(
  () => capabilityMap.value.get(selectedCapability.value) ?? CAPABILITIES[0],
);

const sortedChats = computed(() =>
  [...chats.value].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.messageCount !== b.messageCount)
      return b.messageCount - a.messageCount;
    return chatLabel(a).localeCompare(chatLabel(b), "zh-CN");
  }),
);

const chatMap = computed(
  () => new Map(chats.value.map((chat) => [chat.id, chat])),
);

function chatLabel(chat: ChatSummary): string {
  const base = chat.displayName?.trim() || chat.providerChatId;
  return chat.type === "group" ? base : `${base}（私聊）`;
}

function chatNameById(chatId: string | null, fallback?: string | null): string {
  if (!chatId) return "未知聊天";
  const found = chatMap.value.get(chatId);
  if (found) return chatLabel(found);
  return fallback || chatId;
}

const workflowPolicies = computed(() =>
  policies.value.filter(
    (policy) => policy.workflowId === selectedWorkflowId.value,
  ),
);

const policyIndex = computed(() => {
  const index = new Map<string, InteractionPolicyRule>();
  for (const rule of workflowPolicies.value) {
    index.set(policyKey(rule.capability, rule.chatScope, rule.chatId), rule);
  }
  return index;
});

function policyKey(
  capability: InteractionCapability,
  scope: ChatScope,
  chatId: string | null,
) {
  return [capability, scope, chatId].join(":");
}

function findPolicy(
  capability: InteractionCapability,
  scope: ChatScope,
  chatId: string | null = null,
) {
  return policyIndex.value.get(policyKey(capability, scope, chatId));
}

function capabilityChatOverrides(capability: InteractionCapability) {
  return workflowPolicies.value
    .filter(
      (item) => item.capability === capability && item.chatScope === "chat",
    )
    .sort((a, b) =>
      chatNameById(a.chatId, a.chatDisplayName).localeCompare(
        chatNameById(b.chatId, b.chatDisplayName),
        "zh-CN",
      ),
    );
}

const selectedDefaultPolicy = computed(() =>
  findPolicy(selectedCapability.value, "all"),
);

const selectedChatOverrides = computed(() =>
  capabilityChatOverrides(selectedCapability.value),
);

const overriddenChatIds = computed(
  () =>
    new Set(
      selectedChatOverrides.value
        .map((item) => item.chatId)
        .filter((id): id is string => Boolean(id)),
    ),
);

const availableChatsForOverride = computed(() =>
  sortedChats.value.filter((chat) => !overriddenChatIds.value.has(chat.id)),
);

const availableMonitoredChats = computed(() =>
  availableChatsForOverride.value.filter((chat) => chat.enabled),
);

const availableOtherChats = computed(() =>
  availableChatsForOverride.value.filter((chat) => !chat.enabled),
);

const inheritedMonitoredCount = computed(
  () => availableMonitoredChats.value.length,
);

const matrixChats = computed(() => {
  const overriddenAny = new Set(
    workflowPolicies.value
      .filter((item) => item.chatScope === "chat" && item.chatId)
      .map((item) => item.chatId as string),
  );
  if (showAllChatsInMatrix.value) return sortedChats.value;
  return sortedChats.value.filter(
    (chat) => chat.enabled || overriddenAny.has(chat.id),
  );
});

const capabilityOptions = computed(() =>
  CAPABILITIES.map((cap) => ({
    ...cap,
    allowed: Boolean(findPolicy(cap.key, "all")?.enabled),
    count: workflowPolicies.value.filter(
      (rule) => rule.capability === cap.key && rule.chatScope === "chat",
    ).length,
  })),
);

const matrixLabels = {
  default: ["默认关闭", "默认允许"],
  override: ["明确拒绝", "覆盖允许"],
  inherited: ["继承关闭", "继承允许"],
};

const matrixRows = computed(() =>
  [null, ...matrixChats.value].map((chat) => ({
    chat,
    name: chat ? chatLabel(chat) : "默认策略",
    cells: capabilityOptions.value.map(({ key, label, allowed }) => {
      const rule = chat && findPolicy(key, "chat", chat.id);
      const enabled = rule?.enabled ?? allowed;
      const source = !chat ? "default" : rule ? "override" : "inherited";
      return {
        key,
        label,
        inherited: source === "inherited",
        tone: enabled ? "allow" : rule ? "deny" : "off",
        text: matrixLabels[source][enabled ? 1 : 0],
      };
    }),
  })),
);

function syncConfigForms() {
  const sched = findPolicy("scheduled", "all")?.config ?? {};
  scheduledForm.timeZone =
    typeof sched.timeZone === "string" && sched.timeZone.trim()
      ? sched.timeZone
      : "Asia/Shanghai";
  scheduledForm.memberPendingLimit =
    typeof sched.memberPendingLimit === "number" &&
    Number.isFinite(sched.memberPendingLimit)
      ? sched.memberPendingLimit
      : 20;

  const idle = findPolicy("idle", "all")?.config ?? {};
  idleForm.idleMinutes =
    typeof idle.idleMinutes === "number" && Number.isFinite(idle.idleMinutes)
      ? idle.idleMinutes
      : 60;
  idleForm.timeZone =
    typeof idle.timeZone === "string" && idle.timeZone.trim()
      ? idle.timeZone
      : "Asia/Shanghai";
  idleForm.dailyLimit =
    typeof idle.dailyLimit === "number" && Number.isFinite(idle.dailyLimit)
      ? idle.dailyLimit
      : 2;
  idleForm.taskInstruction =
    typeof idle.taskInstruction === "string" && idle.taskInstruction.trim()
      ? idle.taskInstruction
      : DEFAULT_IDLE_INSTRUCTION;
  if (Array.isArray(idle.quietPeriods)) {
    idleForm.quietPeriods = idle.quietPeriods.map((period) => {
      const p = period as Partial<QuietPeriod>;
      return {
        days: Array.isArray(p.days) ? [...p.days] : [1, 2, 3, 4, 5, 6, 7],
        start: typeof p.start === "string" ? p.start : "23:00",
        end: typeof p.end === "string" ? p.end : "09:00",
      };
    });
  } else {
    idleForm.quietPeriods = [
      { days: [1, 2, 3, 4, 5, 6, 7], start: "23:00", end: "09:00" },
    ];
  }
}

async function loadAll() {
  busy.value = true;
  error.value = "";
  try {
    const [policyList, workflowList, chatList] = await Promise.all([
      apiRequest<InteractionPolicyRule[]>("/api/v1/interaction-policies"),
      apiRequest<WorkflowSummary[]>("/api/v1/workflows"),
      apiAllPages<ChatSummary>("/api/v1/chats?limit=100").catch(() => null),
    ]);
    policies.value = policyList;
    workflows.value = workflowList;
    chatsUnavailable.value = chatList === null;
    chats.value = chatList ?? [];

    if (props.workflowId) {
      selectedWorkflowId.value = props.workflowId;
    } else if (
      !selectedWorkflowId.value ||
      !workflowList.some((w) => w.id === selectedWorkflowId.value)
    ) {
      const preferred =
        workflowList.find((w) => w.status === "active") ?? workflowList[0];
      selectedWorkflowId.value = preferred?.id ?? "";
    }
    syncConfigForms();
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

async function refreshPoliciesOnly() {
  policies.value = await apiRequest<InteractionPolicyRule[]>(
    "/api/v1/interaction-policies",
  );
  syncConfigForms();
}

watch(
  () => props.workflowId,
  (id) => {
    if (id) {
      selectedWorkflowId.value = id;
      syncConfigForms();
    }
  },
);

watch(selectedWorkflowId, () => {
  newOverrideChatId.value = "";
  cellDialogOpen.value = false;
  syncConfigForms();
});

watch(selectedCapability, () => {
  newOverrideChatId.value = "";
  newOverrideEnabled.value = true;
});

function ensureUnlocked(): boolean {
  if (session.sensitiveActive) return true;
  session.requestUnlock();
  return false;
}

function currentDefaultConfigPayload(
  capability: InteractionCapability,
): Record<string, unknown> {
  const existing = findPolicy(capability, "all");
  if (existing && Object.keys(existing.config ?? {}).length > 0) {
    return existing.config;
  }
  if (capability === "scheduled") {
    return {
      timeZone: scheduledForm.timeZone.trim() || "Asia/Shanghai",
      memberPendingLimit: Number(scheduledForm.memberPendingLimit) || 20,
    };
  }
  if (capability === "idle") {
    return {
      idleMinutes: Number(idleForm.idleMinutes) || 60,
      timeZone: idleForm.timeZone.trim() || "Asia/Shanghai",
      dailyLimit: Number(idleForm.dailyLimit) || 2,
      taskInstruction:
        idleForm.taskInstruction.trim() || DEFAULT_IDLE_INSTRUCTION,
      quietPeriods: idleForm.quietPeriods.map((period) => ({
        days: [...period.days],
        start: period.start,
        end: period.end,
      })),
    };
  }
  return {};
}

async function applyPolicy(
  capability: InteractionCapability,
  scope: ChatScope,
  chatId: string | null,
  enabled: boolean,
) {
  if (!selectedWorkflowId.value || savingKey.value) return;
  if (!ensureUnlocked()) return;

  const key = `${capability}:${scope}:${chatId ?? "all"}`;
  savingKey.value = key;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest<InteractionPolicyRule>("/api/v1/interaction-policies", {
      method: "PUT",
      body: JSON.stringify({
        workflowId: selectedWorkflowId.value,
        capability,
        chatScope: scope,
        chatId: scope === "chat" ? chatId : null,
        enabled,
        config: scope === "all" ? currentDefaultConfigPayload(capability) : {},
      }),
    });
    await refreshPoliciesOnly();
    notice.value =
      scope === "all"
        ? `已更新「${capabilityMap.value.get(capability)?.label}」默认策略并立即生效。`
        : "指定聊天覆盖策略已更新并立即生效。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    savingKey.value = "";
  }
}

async function saveCapabilityConfig(capability: "scheduled" | "idle") {
  if (!selectedWorkflowId.value || configSaving.value) return;
  if (!ensureUnlocked()) return;

  configSaving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const existing = findPolicy(capability, "all");
    const config =
      capability === "scheduled"
        ? {
            timeZone: scheduledForm.timeZone.trim() || "Asia/Shanghai",
            memberPendingLimit: Number(scheduledForm.memberPendingLimit),
          }
        : {
            idleMinutes: Number(idleForm.idleMinutes),
            timeZone: idleForm.timeZone.trim() || "Asia/Shanghai",
            dailyLimit: Number(idleForm.dailyLimit),
            taskInstruction: idleForm.taskInstruction.trim(),
            quietPeriods: idleForm.quietPeriods.map((period) => ({
              days: [...period.days].sort((a, b) => a - b),
              start: period.start,
              end: period.end,
            })),
          };
    await apiRequest<InteractionPolicyRule>("/api/v1/interaction-policies", {
      method: "PUT",
      body: JSON.stringify({
        workflowId: selectedWorkflowId.value,
        capability,
        chatScope: "all",
        chatId: null,
        enabled: existing?.enabled ?? false,
        config,
      }),
    });
    await refreshPoliciesOnly();
    notice.value =
      capability === "scheduled"
        ? "定时提醒参数已保存并立即生效。"
        : "主动发言参数已保存并立即生效。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    configSaving.value = false;
  }
}

function addQuietPeriod() {
  idleForm.quietPeriods.push({
    days: [1, 2, 3, 4, 5, 6, 7],
    start: "23:00",
    end: "08:00",
  });
}

function removeQuietPeriod(index: number) {
  idleForm.quietPeriods.splice(index, 1);
}

function toggleQuietDay(period: QuietPeriod, day: number) {
  if (period.days.includes(day)) {
    if (period.days.length <= 1) return;
    period.days = period.days.filter((item) => item !== day);
  } else {
    period.days = [...period.days, day].sort((a, b) => a - b);
  }
}

async function addChatOverride() {
  if (!newOverrideChatId.value || !ensureUnlocked()) return;
  const targetChatId = newOverrideChatId.value;
  await applyPolicy(
    selectedCapability.value,
    "chat",
    targetChatId,
    newOverrideEnabled.value,
  );
  if (!error.value) {
    newOverrideChatId.value = "";
  }
}

async function revertChatOverride(rule: InteractionPolicyRule) {
  if (savingKey.value) return;
  if (!ensureUnlocked()) return;

  const key = `${rule.capability}:chat:${rule.chatId ?? ""}`;
  savingKey.value = key;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest(`/api/v1/interaction-policies/${rule.id}`, {
      method: "DELETE",
    });
    await refreshPoliciesOnly();
    notice.value = `已移除「${chatNameById(rule.chatId, rule.chatDisplayName)}」的覆盖规则，现自动继承默认策略。`;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    savingKey.value = "";
  }
}

function openCellDialog(
  capability: InteractionCapability,
  scope: ChatScope,
  chatId: string | null,
) {
  if (!selectedWorkflowId.value) return;
  const existing = findPolicy(capability, scope, chatId);
  const inherited =
    !existing && scope === "chat" ? findPolicy(capability, "all") : null;
  cellDialogForm.value = {
    capability,
    chatScope: scope,
    chatId,
    hasExistingRule: Boolean(existing),
    existingRuleId: existing?.id ?? null,
    enabled: existing ? existing.enabled : Boolean(inherited?.enabled),
  };
  cellDialogOpen.value = true;
}

async function saveCellDialog() {
  const form = cellDialogForm.value;
  if (!form || !selectedWorkflowId.value || cellDialogBusy.value) return;
  cellDialogBusy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest<InteractionPolicyRule>("/api/v1/interaction-policies", {
      method: "PUT",
      body: JSON.stringify({
        workflowId: selectedWorkflowId.value,
        capability: form.capability,
        chatScope: form.chatScope,
        chatId: form.chatScope === "chat" ? form.chatId : null,
        enabled: form.enabled,
        config:
          form.chatScope === "all"
            ? currentDefaultConfigPayload(form.capability)
            : {},
      }),
    });
    cellDialogOpen.value = false;
    await refreshPoliciesOnly();
    notice.value = "互动能力授权策略已保存并立即生效。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    cellDialogBusy.value = false;
  }
}

async function deleteCellDialogRule() {
  const form = cellDialogForm.value;
  if (!form?.existingRuleId || cellDialogBusy.value) return;
  cellDialogBusy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest(`/api/v1/interaction-policies/${form.existingRuleId}`, {
      method: "DELETE",
    });
    cellDialogOpen.value = false;
    await refreshPoliciesOnly();
    notice.value = "已移除覆盖策略并恢复继承默认。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    cellDialogBusy.value = false;
  }
}

onMounted(() => void loadAll());
</script>

<template>
  <section
    id="interaction-policies"
    :class="{ 'admin-panel': !props.workflowId }"
    aria-label="互动能力授权"
  >
    <div v-if="!props.workflowId" class="panel-head"><h2>互动能力授权</h2></div>
    <AuthorizationToolbar
      label="按能力配置"
      :matrix="viewMode === 'matrix'"
      :busy="busy"
      @switch-view="viewMode = $event ? 'matrix' : 'by-capability'"
      @refresh="loadAll"
    />

    <DismissibleMessage v-if="notice" @close="notice = ''">{{
      notice
    }}</DismissibleMessage>
    <DismissibleMessage v-if="error" error @close="error = ''">{{
      error
    }}</DismissibleMessage>

    <!-- Standalone workflow switcher (hidden when controlled by PermissionsView) -->
    <div v-if="!props.workflowId && workflows.length" class="workflow-bar">
      <span class="workflow-bar-label">目标工作流</span>
      <div class="workflow-pills" role="tablist" aria-label="选择工作流">
        <button
          v-for="wf in workflows"
          :key="wf.id"
          type="button"
          role="tab"
          class="workflow-pill"
          :class="{ active: wf.id === selectedWorkflowId }"
          :aria-selected="wf.id === selectedWorkflowId"
          @click="selectedWorkflowId = wf.id"
        >
          <span>{{ wf.name }}</span>
          <span v-if="wf.status !== 'active'" class="workflow-pill-state"
            >未启用</span
          >
        </button>
      </div>
    </div>

    <p v-if="busy && !workflows.length" role="status" class="empty-cell">
      正在加载授权…
    </p>
    <p v-else-if="!workflows.length && error" class="empty-cell">
      授权加载失败，请刷新重试。
    </p>
    <p v-else-if="!workflows.length" class="empty-cell">
      暂无工作流，请先创建并保存工作流后再配置互动能力授权。
    </p>

    <!-- VIEW 1: By-Capability Master-Detail Workbench -->
    <div v-else-if="viewMode === 'by-capability'" class="workbench">
      <aside class="capability-rail" aria-label="互动能力列表">
        <button
          v-for="cap in capabilityOptions"
          :key="cap.key"
          type="button"
          class="rail-item"
          :aria-pressed="cap.key === selectedCapability"
          @click="selectedCapability = cap.key"
        >
          <strong
            ><component :is="cap.icon" :size="17" />{{ cap.label }}</strong
          >
          <span class="rail-status">
            <span class="badge" :class="{ 'tone-allow': cap.allowed }">{{
              cap.allowed ? "默认允许" : "默认关闭"
            }}</span>
            <span>{{ cap.count ? cap.count + " 个覆盖" : "无覆盖" }}</span>
          </span>
        </button>
      </aside>

      <div class="capability-stage">
        <header class="stage-head">
          <h3>{{ currentCapabilityMeta.label }}</h3>
          <RouterLink
            v-if="selectedCapability === 'role-memory'"
            :to="{
              path: '/automation',
              query: { workflowId: selectedWorkflowId },
              hash: '#role-memory',
            }"
            >管理角色记忆 <ArrowRight :size="14"
          /></RouterLink>
          <p>{{ currentCapabilityMeta.description }}</p>
        </header>

        <section class="scope-card default-policy">
          <div>
            <h4>默认策略</h4>
            <p>未单独设置的聊天（含新增聊天）继承此策略。</p>
          </div>
          <div class="switch-control">
            <strong>{{
              savingKey === selectedCapability + ":all:all"
                ? "保存中…"
                : selectedDefaultPolicy?.enabled
                  ? "默认允许"
                  : "默认关闭"
            }}</strong>
            <ToggleSwitch
              :model-value="Boolean(selectedDefaultPolicy?.enabled)"
              :label="currentCapabilityMeta.label + '默认允许'"
              :disabled="Boolean(savingKey) || configSaving"
              @update:model-value="
                applyPolicy(selectedCapability, 'all', null, $event)
              "
            />
          </div>
        </section>

        <details
          v-if="
            selectedCapability === 'scheduled' || selectedCapability === 'idle'
          "
          :key="selectedCapability"
          class="scope-card parameters"
        >
          <summary>
            <strong>{{
              selectedCapability === "scheduled"
                ? "定时提醒参数"
                : "主动发言节律与指引"
            }}</strong>
            <span v-if="selectedCapability === 'scheduled'"
              >{{ scheduledForm.timeZone }} · 每人最多
              {{ scheduledForm.memberPendingLimit }} 项待执行</span
            >
            <span v-else
              >闲置 {{ idleForm.idleMinutes }} 分钟 · 每聊每天最多
              {{ idleForm.dailyLimit }} 次 ·
              {{ idleForm.quietPeriods.length }} 个免打扰时段</span
            >
            <ChevronDown :size="16" />
          </summary>
          <form
            v-if="selectedCapability === 'scheduled'"
            class="param-form"
            @submit.prevent="saveCapabilityConfig('scheduled')"
          >
            <div class="param-grid">
              <label>
                <span>默认时区（IANA）</span>
                <input
                  v-model="scheduledForm.timeZone"
                  type="text"
                  placeholder="Asia/Shanghai"
                  required
                />
              </label>
              <label>
                <span>每成员待执行任务上限</span>
                <input
                  v-model.number="scheduledForm.memberPendingLimit"
                  type="number"
                  min="1"
                  max="100"
                  required
                />
              </label>
            </div>
            <div class="param-actions">
              <small>保存后应用于本角色所有已授权聊天。</small>
              <button
                type="submit"
                class="button secondary tiny"
                :disabled="configSaving || Boolean(savingKey)"
              >
                <Save :size="14" />{{
                  configSaving ? "保存中…" : "保存提醒参数"
                }}
              </button>
            </div>
          </form>
          <form
            v-else
            class="param-form"
            @submit.prevent="saveCapabilityConfig('idle')"
          >
            <div class="param-grid three-col">
              <label>
                <span>闲置触发时长（分钟）</span>
                <input
                  v-model.number="idleForm.idleMinutes"
                  type="number"
                  min="2"
                  max="360"
                  required
                />
              </label>
              <label>
                <span>时区（IANA）</span>
                <input
                  v-model="idleForm.timeZone"
                  type="text"
                  placeholder="Asia/Shanghai"
                  required
                />
              </label>
              <label>
                <span>每日每聊上限（次）</span>
                <input
                  v-model.number="idleForm.dailyLimit"
                  type="number"
                  min="2"
                  max="666"
                  required
                />
              </label>
            </div>

            <div class="quiet-periods-box">
              <div class="quiet-head">
                <span>免打扰时段</span>
                <button
                  type="button"
                  class="button secondary tiny"
                  :disabled="idleForm.quietPeriods.length >= 20"
                  @click="addQuietPeriod"
                >
                  <Plus :size="13" />添加时段
                </button>
              </div>
              <div
                v-for="(period, index) in idleForm.quietPeriods"
                :key="index"
                class="quiet-row"
              >
                <div
                  class="weekday-pills"
                  role="group"
                  :aria-label="'时段 ' + (index + 1) + ' 的免打扰星期'"
                >
                  <button
                    v-for="day in WEEKDAYS"
                    :key="day.value"
                    type="button"
                    class="weekday-pill"
                    :aria-pressed="period.days.includes(day.value)"
                    :aria-label="'星期' + day.label"
                    :disabled="
                      period.days.length === 1 &&
                      period.days.includes(day.value)
                    "
                    @click="toggleQuietDay(period, day.value)"
                  >
                    {{ day.label }}
                  </button>
                </div>
                <div class="quiet-times">
                  <input
                    v-model="period.start"
                    aria-label="免打扰开始时间"
                    type="time"
                    required
                  />
                  <span>至</span>
                  <input
                    v-model="period.end"
                    aria-label="免打扰结束时间"
                    type="time"
                    required
                  />
                  <button
                    type="button"
                    class="button danger-ghost tiny"
                    aria-label="删除免打扰时段"
                    @click="removeQuietPeriod(index)"
                  >
                    <Trash2 :size="13" />
                  </button>
                </div>
              </div>
              <p v-if="!idleForm.quietPeriods.length" class="muted-note">
                未设置免打扰时段，将在全天任意时段按闲置规则检查。
              </p>
            </div>

            <label class="instruction-field">
              <span>主动发言判断指引</span>
              <textarea
                v-model="idleForm.taskInstruction"
                rows="4"
                maxlength="4000"
                required
              ></textarea>
            </label>

            <div class="param-actions">
              <small>保存后应用于本角色所有已授权聊天。</small>
              <button
                type="submit"
                class="button secondary tiny"
                :disabled="configSaving || Boolean(savingKey)"
              >
                <Save :size="14" />{{
                  configSaving ? "保存中…" : "保存主动发言参数"
                }}
              </button>
            </div>
          </form>
        </details>

        <!-- Chat Overrides Card -->
        <section class="scope-card">
          <div>
            <h4>
              指定聊天覆盖 <span>{{ selectedChatOverrides.length }}</span>
            </h4>
            <p>单独允许或明确拒绝，优先于默认策略。</p>
          </div>
          <div v-if="availableChatsForOverride.length" class="add-override-bar">
            <select
              v-model="newOverrideChatId"
              class="inline-select"
              aria-label="选择要添加覆盖的聊天"
              :disabled="Boolean(savingKey)"
            >
              <option value="">选择群聊或私聊…</option>
              <optgroup
                v-if="availableMonitoredChats.length"
                label="已监听聊天"
              >
                <option
                  v-for="chat in availableMonitoredChats"
                  :key="chat.id"
                  :value="chat.id"
                >
                  {{ chatLabel(chat) }}
                </option>
              </optgroup>
              <optgroup v-if="availableOtherChats.length" label="其他聊天">
                <option
                  v-for="chat in availableOtherChats"
                  :key="chat.id"
                  :value="chat.id"
                >
                  {{ chatLabel(chat) }}（未监听）
                </option>
              </optgroup>
            </select>
            <select
              v-model="newOverrideEnabled"
              class="inline-select narrow"
              aria-label="覆盖状态"
              :disabled="Boolean(savingKey)"
            >
              <option :value="true">允许</option>
              <option :value="false">明确拒绝</option>
            </select>
            <button
              type="button"
              class="button primary tiny"
              :disabled="
                !newOverrideChatId || Boolean(savingKey) || configSaving
              "
              @click="addChatOverride"
            >
              <Plus :size="14" />添加覆盖
            </button>
          </div>

          <div v-if="selectedChatOverrides.length" class="override-rows">
            <div
              v-for="rule in selectedChatOverrides"
              :key="rule.id"
              class="override-row"
            >
              <strong class="chat-name">
                {{ chatNameById(rule.chatId, rule.chatDisplayName) }}
                <small
                  v-if="
                    rule.chatId && chatMap.get(rule.chatId)?.enabled === false
                  "
                  >未监听</small
                >
              </strong>
              <div class="override-controls">
                <div class="switch-control">
                  <span
                    class="badge"
                    :class="rule.enabled ? 'tone-allow' : 'tone-deny'"
                    >{{ rule.enabled ? "允许" : "明确拒绝" }}</span
                  >
                  <ToggleSwitch
                    :model-value="rule.enabled"
                    :label="
                      chatNameById(rule.chatId, rule.chatDisplayName) +
                      '允许' +
                      currentCapabilityMeta.label
                    "
                    :disabled="Boolean(savingKey) || configSaving"
                    @update:model-value="
                      applyPolicy(
                        selectedCapability,
                        'chat',
                        rule.chatId,
                        $event,
                      )
                    "
                  />
                </div>
                <button
                  type="button"
                  class="restore"
                  :disabled="Boolean(savingKey) || configSaving"
                  :title="
                    selectedDefaultPolicy?.enabled
                      ? '恢复为默认允许'
                      : '恢复为默认关闭'
                  "
                  :aria-label="
                    chatNameById(rule.chatId, rule.chatDisplayName) + '恢复继承'
                  "
                  @click="revertChatOverride(rule)"
                >
                  <RotateCcw :size="14" />恢复继承
                </button>
              </div>
            </div>
          </div>
          <p class="inherit-footnote">
            <CornerDownRight :size="15" />
            <template v-if="chatsUnavailable"
              >聊天列表加载失败，请刷新重试。</template
            >
            <template v-else-if="inheritedMonitoredCount">
              {{ inheritedMonitoredCount }} 个已监听聊天继承默认策略（{{
                selectedDefaultPolicy?.enabled ? "允许" : "关闭"
              }}）
            </template>
            <template v-else-if="chats.some((chat) => chat.enabled)"
              >所有已监听聊天均已单独设置。</template
            >
            <template v-else
              >暂无已监听聊天。开启监听后，授权才会生效。</template
            >
          </p>
        </section>
      </div>
    </div>

    <div v-else class="matrix-view">
      <div class="matrix-toolbar">
        <p>
          {{ matrixChats.length }} 个聊天 ·
          点击单元格修改策略，未监听时授权暂不生效。
        </p>
        <label
          ><input
            v-model="showAllChatsInMatrix"
            type="checkbox"
          />显示全部聊天</label
        >
      </div>
      <div
        class="matrix-scroll"
        tabindex="0"
        role="region"
        aria-label="聊天生效矩阵，可滚动"
      >
        <table>
          <thead>
            <tr>
              <th scope="col">聊天范围</th>
              <th v-for="cap in CAPABILITIES" :key="cap.key" scope="col">
                <span class="column-title"
                  ><component :is="cap.icon" :size="15" />{{ cap.label }}</span
                >
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in matrixRows"
              :key="row.chat?.id ?? 'default'"
              :class="{ 'default-row': !row.chat }"
            >
              <th scope="row">
                <strong :title="row.name">{{ row.name }}</strong>
                <small>{{
                  !row.chat
                    ? "全部聊天"
                    : row.chat.enabled
                      ? "已监听"
                      : "未监听"
                }}</small>
              </th>
              <td v-for="cell in row.cells" :key="cell.key">
                <button
                  type="button"
                  class="matrix-cell"
                  :disabled="Boolean(savingKey) || configSaving"
                  :class="['tone-' + cell.tone, { inherited: cell.inherited }]"
                  :aria-label="[row.name, cell.label, cell.text].join(' · ')"
                  @click="
                    openCellDialog(
                      cell.key,
                      row.chat ? 'chat' : 'all',
                      row.chat?.id ?? null,
                    )
                  "
                >
                  <CornerDownRight v-if="cell.inherited" :size="14" />
                  <Check v-else-if="cell.tone === 'allow'" :size="15" />
                  <X v-else-if="cell.tone === 'deny'" :size="15" />
                  <Minus v-else :size="15" />
                  {{ cell.text }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="chatsUnavailable" class="empty-cell">
        聊天列表加载失败，请刷新重试。
      </p>
      <p v-else-if="!matrixChats.length" class="empty-cell">
        {{
          chats.length
            ? "暂无已监听或单独设置的聊天。勾选「显示全部聊天」查看未监听聊天。"
            : "尚无聊天，可以先设置默认策略。"
        }}
      </p>
    </div>

    <!-- Matrix Cell Editor Dialog -->
    <AdminFormDialog
      v-if="cellDialogOpen && cellDialogForm"
      :sensitive-required="true"
      :title="`${capabilityMap.get(cellDialogForm.capability)?.label ?? ''} · ${
        cellDialogForm.chatScope === 'all'
          ? '默认策略（全部聊天）'
          : chatNameById(cellDialogForm.chatId)
      }`"
      :busy="cellDialogBusy"
      :draft="cellDialogForm"
      @close="cellDialogOpen = false"
    >
      <div class="cell-editor">
        <div class="switch-row">
          <div>
            <strong>{{
              cellDialogForm.chatScope === "chat"
                ? "允许该聊天使用此能力"
                : "默认允许全部聊天"
            }}</strong>
            <small>
              {{
                cellDialogForm.chatScope === "chat"
                  ? "关闭后将作为「明确拒绝」覆盖规则生效，不会回退到默认策略。"
                  : "开启后未单独覆盖的已监听聊天将自动具备该能力。"
              }}
            </small>
          </div>
          <ToggleSwitch v-model="cellDialogForm.enabled" label="启用此策略" />
        </div>
      </div>

      <template #actions>
        <button
          v-if="
            cellDialogForm.chatScope === 'chat' &&
            cellDialogForm.hasExistingRule
          "
          type="button"
          class="button secondary"
          :disabled="cellDialogBusy"
          @click="deleteCellDialogRule"
        >
          恢复继承默认
        </button>
        <button
          type="button"
          class="button primary"
          :disabled="cellDialogBusy"
          @click="saveCellDialog"
        >
          {{ cellDialogBusy ? "正在保存…" : "保存策略" }}
        </button>
      </template>
    </AdminFormDialog>
  </section>
</template>

<style scoped>
.workflow-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-3) var(--bubblepilot-space-4);
  border-radius: var(--bubblepilot-radius-sm);
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface-subtle);
  margin-bottom: var(--bubblepilot-space-4);
}
.workflow-bar-label {
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  color: var(--bubblepilot-muted);
}
.workflow-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.workflow-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 500;
  cursor: pointer;
}
.workflow-pill.active {
  border-color: var(--bubblepilot-accent);
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-accent);
  font-weight: 600;
}
.workflow-pill-state {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.workbench {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: var(--bubblepilot-space-5);
  align-items: start;
}
.capability-rail,
.capability-stage,
.scope-card,
.param-form,
.quiet-periods-box {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--bubblepilot-space-3);
  min-width: 0;
}
.capability-rail {
  gap: var(--bubblepilot-space-2);
}
.rail-item,
.scope-card,
.matrix-scroll {
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface);
  border-radius: var(--bubblepilot-radius-sm);
  padding: var(--bubblepilot-space-4);
}
.rail-item {
  display: grid;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-3);
  text-align: left;
  cursor: pointer;
  color: var(--bubblepilot-text);
  font-size: var(--bubblepilot-text-md);
}
.rail-item:hover {
  border-color: var(--bubblepilot-info-line);
}
.rail-item[aria-pressed="true"] {
  background: var(--bubblepilot-info-bg);
  border-color: var(--bubblepilot-accent);
}
.rail-item[aria-pressed="true"] svg {
  color: var(--bubblepilot-accent);
}
.rail-item strong,
.rail-status,
.stage-head,
.stage-head a,
.switch-control,
.restore,
.inherit-footnote,
.matrix-toolbar,
.matrix-toolbar label,
.column-title,
.matrix-cell,
.default-policy,
.override-row,
.override-controls,
.quiet-head,
.quiet-row,
.param-actions,
.switch-row {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.rail-status,
.stage-head,
.default-policy,
.override-row,
.quiet-head,
.quiet-row,
.param-actions,
.matrix-toolbar,
.switch-row {
  justify-content: space-between;
  flex-wrap: wrap;
}
.rail-status,
.stage-head a,
p,
.switch-control,
.restore,
.param-actions small,
.switch-row small,
.matrix-toolbar label {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.badge,
h4 span {
  color: var(--bubblepilot-neutral);
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  border-radius: 999px;
  padding: var(--bubblepilot-space-1) var(--bubblepilot-space-2);
  background: var(--bubblepilot-neutral-bg);
  line-height: 1.25;
  white-space: nowrap;
}
.tone-allow {
  color: color-mix(
    in srgb,
    var(--bubblepilot-success) 65%,
    var(--bubblepilot-text)
  );
  background: var(--bubblepilot-success-bg);
  border-color: var(--bubblepilot-success-line);
}
.tone-deny {
  color: color-mix(
    in srgb,
    var(--bubblepilot-danger) 74%,
    var(--bubblepilot-text)
  );
  background: var(--bubblepilot-danger-bg);
  border-color: var(--bubblepilot-danger-line);
}
h3,
h4,
p {
  margin: 0;
}
h3 {
  font-size: var(--bubblepilot-text-lg);
}
h4,
.scope-card,
.chat-name {
  font-size: var(--bubblepilot-text-md);
}
p {
  line-height: 1.6;
}
h4 + p {
  margin-top: var(--bubblepilot-space-1);
}
.stage-head {
  gap: var(--bubblepilot-space-1);
}
.stage-head p {
  flex-basis: 100%;
}
.stage-head a,
.restore:hover {
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 75%,
    var(--bubblepilot-text)
  );
}
.stage-head a:hover {
  text-decoration: underline;
}
.switch-control {
  color: var(--bubblepilot-text);
}
.add-override-bar,
.param-grid,
.quiet-times,
.weekday-pills,
.parameters summary {
  display: grid;
  gap: var(--bubblepilot-space-2);
  align-items: center;
  min-width: 0;
}
.add-override-bar {
  grid-template-columns: minmax(0, 1fr) 130px auto;
}
.add-override-bar .button,
.param-actions .button {
  min-height: 42px;
  font-size: var(--bubblepilot-text-sm);
  padding-inline: var(--bubblepilot-space-4);
  box-shadow: none;
}
.inline-select {
  text-overflow: ellipsis;
}
.override-row {
  border-bottom: 1px solid var(--bubblepilot-line);
  padding-block: var(--bubblepilot-space-2);
}
.chat-name {
  overflow-wrap: anywhere;
}
.chat-name small,
.matrix-scroll small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
  font-weight: 500;
}
.override-controls {
  gap: var(--bubblepilot-space-4);
}
.restore {
  min-height: 36px;
  background: transparent;
  padding: var(--bubblepilot-space-1);
  cursor: pointer;
}
.restore:disabled {
  opacity: 0.55;
  cursor: wait;
}
.inherit-footnote svg {
  flex-shrink: 0;
}
.parameters {
  display: block;
  padding-block: 0;
}
.parameters summary {
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: var(--bubblepilot-space-3);
  list-style: none;
  padding-block: var(--bubblepilot-space-4);
  cursor: pointer;
}
.parameters summary::-webkit-details-marker {
  display: none;
}
.parameters summary span {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
  overflow-wrap: anywhere;
}
.parameters[open] summary svg {
  transform: rotate(180deg);
}
.param-form {
  border-top: 1px solid var(--bubblepilot-line);
  padding-block: var(--bubblepilot-space-4);
  gap: var(--bubblepilot-space-4);
}
.param-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
}
.three-col {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.param-form label span {
  font-size: var(--bubblepilot-text-sm);
}
.param-form textarea {
  font: inherit;
  line-height: 1.6;
}
.quiet-periods-box {
  gap: var(--bubblepilot-space-2);
}
.quiet-head {
  font-weight: 600;
  font-size: var(--bubblepilot-text-sm);
}
.quiet-row {
  border-top: 1px solid var(--bubblepilot-line);
  padding-top: var(--bubblepilot-space-2);
}
.weekday-pills {
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: var(--bubblepilot-space-1);
  flex: 1 1 275px;
  max-width: 350px;
}
.weekday-pill {
  min-height: 36px;
  background: var(--bubblepilot-surface-subtle);
  border-radius: 10px;
  color: var(--bubblepilot-muted);
  cursor: pointer;
  padding: 0;
  border: 1px solid var(--bubblepilot-line);
}
.weekday-pill[aria-pressed="true"] {
  background: var(--bubblepilot-info-bg);
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 75%,
    var(--bubblepilot-text)
  );
  border-color: var(--bubblepilot-info-line);
  font-weight: 600;
}
.weekday-pill:disabled {
  cursor: default;
}
.quiet-times {
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto;
  flex: 1 1 300px;
  max-width: 360px;
}
.quiet-times input {
  padding-inline: var(--bubblepilot-space-1);
}
.quiet-times .button {
  padding: 0;
  width: 36px;
  height: 36px;
}
.matrix-toolbar {
  margin-bottom: var(--bubblepilot-space-3);
}
.matrix-toolbar label {
  cursor: pointer;
}
.matrix-scroll {
  padding: 0;
  max-height: 62vh;
  overflow: auto;
  scroll-padding: 54px 0 0 clamp(110px, 26vw, 240px);
}
.matrix-scroll table {
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  min-width: 660px;
}
.matrix-scroll th,
.matrix-scroll td {
  padding: var(--bubblepilot-space-2);
  text-align: center;
  font-size: var(--bubblepilot-text-sm);
  text-transform: none;
}
.matrix-scroll th {
  position: sticky;
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
}
.matrix-scroll thead th {
  top: 0;
  z-index: 2;
  background: var(--bubblepilot-surface-subtle);
  padding-block: var(--bubblepilot-space-4);
}
.matrix-scroll tr > th:first-child {
  left: 0;
  width: clamp(110px, 26vw, 240px);
  text-align: left;
  padding-inline: var(--bubblepilot-space-3);
  overflow-wrap: anywhere;
  border-right: 1px solid var(--bubblepilot-line);
}
.matrix-scroll thead th:first-child {
  z-index: 3;
}
.matrix-scroll tbody th {
  z-index: 1;
}
.matrix-scroll th strong {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.matrix-scroll small {
  display: block;
  margin-top: var(--bubblepilot-space-1);
}
.matrix-scroll .default-row > * {
  background: color-mix(
    in srgb,
    var(--bubblepilot-accent) 4%,
    var(--bubblepilot-surface)
  );
}
.column-title,
.matrix-cell {
  justify-content: center;
}
.matrix-cell {
  border-width: 1px;
  border-style: solid;
  width: 100%;
  min-height: 40px;
  border-radius: 11px;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  cursor: pointer;
  gap: var(--bubblepilot-space-1);
}
.tone-off {
  color: var(--bubblepilot-neutral);
  background: var(--bubblepilot-neutral-bg);
  border-color: var(--bubblepilot-neutral-line);
}
.inherited {
  background: transparent;
  border-style: dashed;
  font-weight: 500;
}
.matrix-cell:hover {
  border-color: var(--bubblepilot-accent);
  border-style: solid;
}
.switch-row {
  flex-wrap: nowrap;
}
.switch-row strong {
  display: block;
  margin-bottom: var(--bubblepilot-space-1);
}
button:focus-visible,
summary:focus-visible,
.matrix-scroll:focus-visible {
  outline: 2px solid var(--bubblepilot-accent);
  outline-offset: 2px;
}
@media (max-width: 860px) {
  .workbench {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--bubblepilot-space-4);
  }
  .capability-rail {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .rail-item {
    padding: var(--bubblepilot-space-2);
  }
}
@media (max-width: 680px) {
  .capability-rail {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .rail-status {
    gap: var(--bubblepilot-space-1);
    font-size: var(--bubblepilot-text-xs);
  }
  .scope-card {
    padding: var(--bubblepilot-space-3);
  }
  .parameters {
    padding-block: 0;
  }
  .parameters summary {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--bubblepilot-space-1);
  }
  .parameters summary span {
    grid-row: 2;
  }
  .parameters summary svg {
    grid-column: 2;
    grid-row: 1 / 3;
  }
  .param-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .param-form textarea {
    font-size: var(--bubblepilot-text-lg);
  }
  .add-override-bar {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .add-override-bar select:first-child {
    grid-column: 1/-1;
  }
  .override-controls {
    width: 100%;
    justify-content: space-between;
  }
  .weekday-pills,
  .quiet-times {
    max-width: none;
  }
  .matrix-scroll table {
    min-width: 554px;
  }

  .default-policy {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .default-policy > div:first-child {
    display: contents;
  }
  .default-policy p {
    grid-row: 2;
    grid-column: 1/-1;
    margin: 0;
  }
  .default-policy .switch-control {
    justify-self: end;
  }
  .three-col {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .three-col label:nth-child(2) {
    grid-column: 1/-1;
    grid-row: 1;
  }
  .override-controls {
    gap: var(--bubblepilot-space-2);
  }
  .matrix-scroll th,
  .matrix-scroll td {
    padding-inline: var(--bubblepilot-space-1);
  }
}
</style>
