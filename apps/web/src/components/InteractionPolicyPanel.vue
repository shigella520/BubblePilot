<script setup lang="ts">
import {
  Brain,
  Clock,
  Grid2x2,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "@lucide/vue";
import { computed, onMounted, reactive, ref, watch } from "vue";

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
  shortLabel: string;
  description: string;
  hint: string;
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
    shortLabel: "消息响应",
    description:
      "控制该角色在哪些群聊与私聊中响应消息触发。保存后立即生效，无需重新发布工作流。",
    hint: "唤醒词、私聊免唤醒、回复唤醒与语音入口仍在工作流画布「收到消息」节点中配置。",
    icon: MessageSquare,
  },
  {
    key: "scheduled",
    label: "定时提醒",
    shortLabel: "定时提醒",
    description:
      "控制该角色允许在哪些聊天中创建与执行定时提醒。取消授权后，对应聊天中的待执行任务将自动撤销。",
    hint: "默认时区与每成员待执行任务上限在下方统一配置，覆盖该工作流全部授权聊天。",
    icon: Clock,
  },
  {
    key: "role-memory",
    label: "角色记忆",
    shortLabel: "角色记忆",
    description:
      "控制该角色在哪些聊天中自动注入角色记忆并执行后台闲置反思，各聊天记忆天然隔离。",
    hint: "反思专用 AI 路由、字数上限、版本回滚与记忆编辑在「AI 服务 → 角色记忆」管理。",
    icon: Brain,
  },
  {
    key: "idle",
    label: "主动发言",
    shortLabel: "主动发言",
    description:
      "控制该角色在哪些聊天中可于群聊闲置时主动发起或跟进话题。开启前请确保已合理设置免打扰时段。",
    hint: "闲置时长、免打扰时段、每日上限与主动发言指引在下方统一配置。",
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

function findPolicy(
  capability: InteractionCapability,
  scope: ChatScope,
  chatId: string | null = null,
): InteractionPolicyRule | null {
  return (
    workflowPolicies.value.find(
      (item) =>
        item.capability === capability &&
        item.chatScope === scope &&
        (scope === "all" ? item.chatId === null : item.chatId === chatId),
    ) ?? null
  );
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

function defaultSummary(capability: InteractionCapability): {
  label: string;
  tone: "allow" | "off";
} {
  const rule = findPolicy(capability, "all");
  if (rule?.enabled) {
    return { label: "默认允许", tone: "allow" };
  }
  return { label: "默认关闭", tone: "off" };
}

function matrixCellState(
  capability: InteractionCapability,
  chatId: string | null,
) {
  if (chatId === null) {
    const allRule = findPolicy(capability, "all");
    const enabled = Boolean(allRule?.enabled);
    return {
      enabled,
      isOverride: false,
      isInherited: false,
      label: enabled ? "默认允许" : "默认关闭",
      subLabel: "",
      tone: enabled ? ("allow" as const) : ("off" as const),
      tooltip: enabled
        ? "默认策略：全部未覆盖聊天均允许"
        : "默认策略：全部未覆盖聊天均关闭",
    };
  }
  const chatRule = findPolicy(capability, "chat", chatId);
  if (chatRule) {
    return {
      enabled: chatRule.enabled,
      isOverride: true,
      isInherited: false,
      label: chatRule.enabled ? "允许" : "明确拒绝",
      subLabel: "覆盖",
      tone: chatRule.enabled ? ("allow" as const) : ("deny" as const),
      tooltip: chatRule.enabled
        ? "指定聊天覆盖：允许"
        : "指定聊天覆盖：明确拒绝",
    };
  }
  const allRule = findPolicy(capability, "all");
  const enabled = Boolean(allRule?.enabled);
  return {
    enabled,
    isOverride: false,
    isInherited: enabled,
    label: enabled ? "允许" : "关闭",
    subLabel: "继承",
    tone: enabled ? ("allow" as const) : ("off" as const),
    tooltip: enabled ? "继承默认策略：允许" : "继承默认策略：关闭",
  };
}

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
  if (Array.isArray(idle.quietPeriods) && idle.quietPeriods.length > 0) {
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
      apiAllPages<ChatSummary>("/api/v1/chats?limit=100").catch(() => []),
    ]);
    policies.value = policyList;
    workflows.value = workflowList;
    chats.value = chatList;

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
  if (!newOverrideChatId.value) return;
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
  <section id="interaction-policies" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">互动边界</p>
        <h2>互动能力授权</h2>
      </div>
      <div class="policy-head-actions">
        <div class="view-switcher" role="tablist" aria-label="互动授权视图切换">
          <button
            type="button"
            role="tab"
            class="view-tab"
            :class="{ active: viewMode === 'by-capability' }"
            :aria-selected="viewMode === 'by-capability'"
            @click="viewMode = 'by-capability'"
          >
            <SlidersHorizontal :size="15" />按能力配置
          </button>
          <button
            type="button"
            role="tab"
            class="view-tab"
            :class="{ active: viewMode === 'matrix' }"
            :aria-selected="viewMode === 'matrix'"
            @click="viewMode = 'matrix'"
          >
            <Grid2x2 :size="15" />聊天生效矩阵
          </button>
        </div>
        <button
          type="button"
          class="button secondary"
          :disabled="busy"
          @click="loadAll"
        >
          <RefreshCw :size="16" />刷新
        </button>
      </div>
    </div>

    <p class="panel-description">
      统一管理角色在各聊天中的「消息响应」「定时提醒」「角色记忆」「主动发言」范围与默认策略。支持「全部聊天默认
      + 指定聊天覆盖」，修改后立即生效，无需重新发布工作流。
    </p>

    <div v-if="!session.sensitiveActive" class="unlock-banner">
      <span class="unlock-text">
        <Lock :size="15" aria-hidden="true" />
        当前为只读浏览模式；修改互动能力授权前需先验证敏感操作密码。
      </span>
      <button
        type="button"
        class="button secondary tiny"
        @click="session.requestUnlock()"
      >
        立即解锁
      </button>
    </div>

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

    <p v-if="!workflows.length && !busy" class="empty-cell">
      暂无工作流，请先创建并保存工作流后再配置互动能力授权。
    </p>

    <!-- VIEW 1: By-Capability Master-Detail Workbench -->
    <div v-else-if="viewMode === 'by-capability'" class="workbench">
      <aside class="capability-rail" aria-label="互动能力列表">
        <button
          v-for="cap in CAPABILITIES"
          :key="cap.key"
          type="button"
          class="rail-item"
          :class="{ active: cap.key === selectedCapability }"
          @click="selectedCapability = cap.key"
        >
          <span class="rail-item-top">
            <strong class="rail-name">
              <component :is="cap.icon" :size="15" aria-hidden="true" />
              {{ cap.label }}
            </strong>
            <span
              class="mini-badge"
              :class="`tone-${defaultSummary(cap.key).tone}`"
            >
              {{ defaultSummary(cap.key).label }}
            </span>
          </span>
          <span class="rail-item-sub">
            <span
              v-if="capabilityChatOverrides(cap.key).length"
              class="override-count"
            >
              +{{ capabilityChatOverrides(cap.key).length }} 聊天覆盖
            </span>
            <span v-else>全部继承默认</span>
          </span>
        </button>
      </aside>

      <div class="capability-stage">
        <header class="stage-head">
          <div class="stage-title-row">
            <component
              :is="currentCapabilityMeta.icon"
              :size="18"
              aria-hidden="true"
            />
            <h3>{{ currentCapabilityMeta.label }}</h3>
          </div>
          <p class="stage-sub">{{ currentCapabilityMeta.description }}</p>
          <p class="stage-hint">{{ currentCapabilityMeta.hint }}</p>
        </header>

        <!-- Default Policy Card -->
        <section class="scope-card">
          <div class="scope-card-head">
            <div>
              <h4>默认策略（全部聊天）</h4>
              <small
                >未单独配置覆盖规则的已监听聊天（含未来新加入的私聊/群聊）均继承此设置。</small
              >
            </div>
          </div>

          <div class="preset-row">
            <div class="preset-group" role="group" aria-label="默认授权开关">
              <button
                type="button"
                class="preset-btn tone-off"
                :class="{ active: !selectedDefaultPolicy?.enabled }"
                :disabled="Boolean(savingKey)"
                @click="applyPolicy(selectedCapability, 'all', null, false)"
              >
                默认关闭
              </button>
              <button
                type="button"
                class="preset-btn tone-allow"
                :class="{ active: Boolean(selectedDefaultPolicy?.enabled) }"
                :disabled="Boolean(savingKey)"
                @click="applyPolicy(selectedCapability, 'all', null, true)"
              >
                默认允许
              </button>
            </div>
            <span
              v-if="savingKey === `${selectedCapability}:all:all`"
              class="saving-hint"
              >保存中…</span
            >
          </div>
        </section>

        <!-- Scheduled capability parameters -->
        <section v-if="selectedCapability === 'scheduled'" class="scope-card">
          <div class="scope-card-head">
            <div>
              <h4>定时提醒执行参数</h4>
              <small
                >适用于该角色下所有已授权定时提醒的聊天，修改后即时生效。</small
              >
            </div>
          </div>
          <form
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
              <button
                type="submit"
                class="button secondary tiny"
                :disabled="configSaving"
              >
                <Save :size="14" />{{
                  configSaving ? "保存中…" : "保存提醒参数"
                }}
              </button>
            </div>
          </form>
        </section>

        <!-- Idle capability parameters -->
        <section v-if="selectedCapability === 'idle'" class="scope-card">
          <div class="scope-card-head">
            <div>
              <h4>主动发言节律与指引</h4>
              <small
                >控制闲置触发时长、时区、免打扰时段、每日次数上限及提示词指引。</small
              >
            </div>
          </div>
          <form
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
                <div class="weekday-pills">
                  <button
                    v-for="day in WEEKDAYS"
                    :key="day.value"
                    type="button"
                    class="weekday-pill"
                    :class="{ active: period.days.includes(day.value) }"
                    @click="toggleQuietDay(period, day.value)"
                  >
                    {{ day.label }}
                  </button>
                </div>
                <div class="quiet-times">
                  <input v-model="period.start" type="time" required />
                  <span>至</span>
                  <input v-model="period.end" type="time" required />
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
                rows="3"
                maxlength="4000"
                required
              ></textarea>
            </label>

            <div class="param-actions">
              <button
                type="submit"
                class="button secondary tiny"
                :disabled="configSaving"
              >
                <Save :size="14" />{{
                  configSaving ? "保存中…" : "保存主动发言参数"
                }}
              </button>
            </div>
          </form>
        </section>

        <!-- Chat Overrides Card -->
        <section class="scope-card">
          <div class="scope-card-head">
            <div>
              <h4>指定聊天覆盖</h4>
              <small
                >为特定群聊或私聊单独开启或明确拒绝（覆盖上方默认策略）。</small
              >
            </div>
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
              :disabled="!newOverrideChatId || Boolean(savingKey)"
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
              <div class="override-row-info">
                <strong>{{
                  chatNameById(rule.chatId, rule.chatDisplayName)
                }}</strong>
              </div>
              <div class="override-row-controls">
                <div class="preset-group compact">
                  <button
                    type="button"
                    class="preset-btn tone-deny"
                    :class="{ active: !rule.enabled }"
                    :disabled="Boolean(savingKey)"
                    @click="
                      applyPolicy(
                        selectedCapability,
                        'chat',
                        rule.chatId,
                        false,
                      )
                    "
                  >
                    明确拒绝
                  </button>
                  <button
                    type="button"
                    class="preset-btn tone-allow"
                    :class="{ active: rule.enabled }"
                    :disabled="Boolean(savingKey)"
                    @click="
                      applyPolicy(selectedCapability, 'chat', rule.chatId, true)
                    "
                  >
                    允许
                  </button>
                </div>
                <button
                  type="button"
                  class="button danger-ghost tiny"
                  :disabled="Boolean(savingKey)"
                  title="删除覆盖并恢复继承默认策略"
                  @click="revertChatOverride(rule)"
                >
                  <RotateCcw :size="13" />恢复继承
                </button>
              </div>
            </div>
          </div>

          <p class="inherit-footnote">
            <template v-if="inheritedMonitoredCount > 0">
              其余
              {{ inheritedMonitoredCount }} 个已监听聊天自动继承默认策略（{{
                defaultSummary(selectedCapability).label
              }}）。
            </template>
            <template v-else-if="!selectedChatOverrides.length">
              尚未添加指定聊天覆盖，所有聊天均按上方默认策略执行。
            </template>
          </p>
        </section>
      </div>
    </div>

    <!-- VIEW 2: Chat × Capability Effective Matrix -->
    <div v-else class="matrix-view">
      <div class="matrix-toolbar">
        <span class="matrix-legend">
          <span class="legend-chip is-override">实框 = 指定聊天覆盖</span>
          <span class="legend-chip is-inherited">虚框 = 继承默认</span>
          <span class="matrix-tip">点击单元格直接修改</span>
        </span>
        <label class="matrix-toggle">
          <input v-model="showAllChatsInMatrix" type="checkbox" />
          <span>显示未监听聊天</span>
        </label>
      </div>

      <div class="matrix-scroll">
        <table class="matrix-table">
          <thead>
            <tr>
              <th class="sticky-col">聊天范围 \ 互动能力</th>
              <th v-for="cap in CAPABILITIES" :key="cap.key">
                <div class="matrix-col-head">
                  <strong>{{ cap.shortLabel }}</strong>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr class="matrix-default-row">
              <th class="sticky-col">
                <strong>全部聊天（默认）</strong>
                <small>未覆盖聊天继承此行</small>
              </th>
              <td v-for="cap in CAPABILITIES" :key="cap.key">
                <button
                  type="button"
                  class="matrix-cell is-default"
                  :class="`tone-${matrixCellState(cap.key, null).tone}`"
                  :title="matrixCellState(cap.key, null).tooltip"
                  @click="openCellDialog(cap.key, 'all', null)"
                >
                  <span class="matrix-cell-label">{{
                    matrixCellState(cap.key, null).label
                  }}</span>
                </button>
              </td>
            </tr>

            <tr v-for="chat in matrixChats" :key="chat.id">
              <th class="sticky-col">
                <strong>{{ chatLabel(chat) }}</strong>
                <small>{{ chat.enabled ? "已监听" : "未监听" }}</small>
              </th>
              <td v-for="cap in CAPABILITIES" :key="cap.key">
                <button
                  type="button"
                  class="matrix-cell"
                  :class="[
                    `tone-${matrixCellState(cap.key, chat.id).tone}`,
                    {
                      'is-override': matrixCellState(cap.key, chat.id)
                        .isOverride,
                      'is-inherited': !matrixCellState(cap.key, chat.id)
                        .isOverride,
                    },
                  ]"
                  :title="matrixCellState(cap.key, chat.id).tooltip"
                  @click="openCellDialog(cap.key, 'chat', chat.id)"
                >
                  <span class="matrix-cell-label">{{
                    matrixCellState(cap.key, chat.id).label
                  }}</span>
                  <small
                    class="matrix-sub"
                    :class="{
                      'is-override': matrixCellState(cap.key, chat.id)
                        .isOverride,
                    }"
                  >
                    {{ matrixCellState(cap.key, chat.id).subLabel }}
                  </small>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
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
          class="button danger-ghost"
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
.policy-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.view-switcher {
  display: inline-flex;
  padding: 3px;
  border-radius: 12px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
  gap: 2px;
}
.view-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  color: var(--bubblepilot-muted);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 9px;
  cursor: pointer;
}
.view-tab.active {
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  box-shadow: var(--bubblepilot-shadow-soft);
}
.unlock-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-3) var(--bubblepilot-space-4);
  border-radius: var(--bubblepilot-radius-sm);
  border: 1px solid var(--bubblepilot-warning-line);
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
  margin-bottom: var(--bubblepilot-space-4);
}
.unlock-text {
  display: inline-flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  font-size: var(--bubblepilot-text-sm);
  font-weight: 500;
}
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
  gap: var(--bubblepilot-space-4);
  align-items: start;
}
.capability-rail {
  display: grid;
  gap: var(--bubblepilot-space-2);
}
.rail-item {
  display: grid;
  gap: 6px;
  text-align: left;
  padding: var(--bubblepilot-space-3);
  border-radius: var(--bubblepilot-radius-sm);
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font: inherit;
  cursor: pointer;
}
.rail-item.active {
  border-color: var(--bubblepilot-accent);
  background: var(--bubblepilot-info-bg);
}
.rail-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
}
.rail-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--bubblepilot-text-md);
}
.rail-item-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.override-count {
  color: var(--bubblepilot-accent);
  font-weight: 600;
}
.capability-stage {
  display: grid;
  gap: var(--bubblepilot-space-4);
}
.stage-head {
  display: grid;
  gap: 4px;
}
.stage-title-row {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.stage-title-row h3 {
  margin: 0;
  font-size: var(--bubblepilot-text-lg);
}
.stage-sub {
  margin: 0;
  font-size: var(--bubblepilot-text-md);
  color: var(--bubblepilot-text);
}
.stage-hint {
  margin: 0;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.scope-card {
  display: grid;
  gap: var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-4);
  border-radius: var(--bubblepilot-radius-sm);
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface-subtle);
}
.scope-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
}
.scope-card-head h4 {
  margin: 0 0 2px;
  font-size: var(--bubblepilot-text-md);
}
.scope-card-head small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
}
.preset-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-3);
}
.preset-group {
  display: inline-flex;
  padding: 3px;
  border-radius: 12px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface);
  gap: 3px;
}
.preset-group.compact {
  padding: 2px;
  border-radius: 10px;
}
.preset-btn {
  border: 0;
  background: transparent;
  color: var(--bubblepilot-muted);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  padding: 6px 14px;
  border-radius: 9px;
  cursor: pointer;
}
.preset-group.compact .preset-btn {
  padding: 4px 10px;
  font-size: var(--bubblepilot-text-xs);
}
.preset-btn.active.tone-allow {
  background: var(--bubblepilot-success-bg);
  color: var(--bubblepilot-success);
}
.preset-btn.active.tone-off {
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-text);
}
.preset-btn.active.tone-deny {
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
}
.saving-hint {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.mini-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
}
.mini-badge.tone-allow {
  background: var(--bubblepilot-success-bg);
  color: var(--bubblepilot-success);
}
.mini-badge.tone-off {
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-neutral);
}
.add-override-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.inline-select {
  min-width: 220px;
  flex: 1 1 220px;
}
.inline-select.narrow {
  min-width: 120px;
  flex: 0 0 auto;
}
.override-rows {
  display: grid;
  gap: var(--bubblepilot-space-2);
}
.override-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-3);
  border-radius: 12px;
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface);
}
.override-row-info {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.override-row-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.inherit-footnote {
  margin: 0;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.param-form {
  display: grid;
  gap: var(--bubblepilot-space-3);
}
.param-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--bubblepilot-space-3);
}
.param-grid.three-col {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.param-grid label,
.instruction-field {
  display: grid;
  gap: 6px;
  font-size: var(--bubblepilot-text-sm);
}
.param-grid span,
.instruction-field span {
  font-weight: 600;
  color: var(--bubblepilot-muted);
}
.quiet-periods-box {
  display: grid;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-3);
  border-radius: 12px;
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface);
}
.quiet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  color: var(--bubblepilot-muted);
}
.quiet-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
}
.weekday-pills {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
}
.weekday-pill {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
  color: var(--bubblepilot-muted);
  font: inherit;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  cursor: pointer;
}
.weekday-pill.active {
  border-color: var(--bubblepilot-accent);
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-accent);
}
.quiet-times {
  display: inline-flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.quiet-times input {
  width: auto;
}
.muted-note {
  margin: 0;
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.param-actions {
  display: flex;
  justify-content: flex-end;
}
.matrix-view {
  display: grid;
  gap: var(--bubblepilot-space-3);
}
.matrix-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
}
.matrix-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.legend-chip {
  padding: 2px 8px;
  border-radius: 8px;
  border: 1px solid var(--bubblepilot-line-strong);
}
.legend-chip.is-inherited {
  border-style: dashed;
}
.matrix-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.matrix-toggle input {
  width: auto;
}
.matrix-scroll {
  overflow-x: auto;
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface);
}
.matrix-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 600px;
}
.matrix-table th,
.matrix-table td {
  padding: var(--bubblepilot-space-2) var(--bubblepilot-space-3);
  border-bottom: 1px solid var(--bubblepilot-line);
  text-align: center;
}
.matrix-table th.sticky-col {
  text-align: left;
  min-width: 200px;
  background: var(--bubblepilot-surface);
}
.matrix-table th.sticky-col strong {
  display: block;
  font-size: var(--bubblepilot-text-sm);
}
.matrix-table th.sticky-col small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
}
.matrix-default-row th,
.matrix-default-row td {
  background: var(--bubblepilot-surface-subtle);
}
.matrix-cell {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 96px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font: inherit;
  cursor: pointer;
}
.matrix-cell.is-inherited {
  border-style: dashed;
}
.matrix-cell.tone-allow {
  border-color: var(--bubblepilot-success-line);
  background: var(--bubblepilot-success-bg);
  color: var(--bubblepilot-success);
}
.matrix-cell.tone-deny {
  border-color: var(--bubblepilot-danger-line);
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
}
.matrix-cell.tone-off {
  color: var(--bubblepilot-muted);
}
.matrix-cell-label {
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
}
.matrix-sub {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.matrix-sub.is-override {
  color: inherit;
  font-weight: 600;
}
.cell-editor {
  display: grid;
  gap: var(--bubblepilot-space-4);
}
.switch-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--bubblepilot-space-4);
}
.switch-row strong {
  display: block;
  margin-bottom: 4px;
}
.switch-row small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
}

@media (max-width: 900px) {
  .workbench {
    grid-template-columns: 1fr;
  }
  .param-grid,
  .param-grid.three-col {
    grid-template-columns: 1fr;
  }
}
</style>
