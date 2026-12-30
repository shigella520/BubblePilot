<script setup lang="ts">
import {
  ArrowRight,
  Brain,
  Download,
  Ellipsis,
  Users,
  UserRound,
  History,
  KeyRound,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "@lucide/vue";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";

import AdminDetailDialog from "./AdminDetailDialog.vue";
import DismissibleMessage from "./DismissibleMessage.vue";
import RoleMemoryPicker from "./RoleMemoryPicker.vue";
import {
  chatType,
  chatTypes,
  scopeNames,
  typeNames,
  type ChatScope,
  type ChatType,
} from "../utils/authorization";
import LockedHint from "./LockedHint.vue";
import SensitiveUnlock from "./SensitiveUnlock.vue";
import ToggleSwitch from "./ToggleSwitch.vue";
import {
  apiAllPages,
  apiRequest,
  errorMessage,
  jsonBody,
} from "../services/api";
import { confirmAction } from "../services/confirm";
import { useSessionStore } from "../stores/session";
import { formatDateTime, formatDuration } from "../utils/format";

interface WorkflowOption {
  id: string;
  name: string;
  status: string;
  botNickname?: string | null;
}

interface AiRouteOption {
  id: string;
  name: string;
  enabled: boolean;
}

interface MonitoredChat {
  type: string;
  id: string;
  providerChatId: string;
  displayName: string | null;
  enabled: boolean;
}

interface RoleMemorySettings {
  workflowId: string;
  enabled: boolean;
  reflectionRouteId: string | null;
  botMemoryEnabled: boolean;
  chatMemoryEnabled: boolean;
  idleThresholdMinutes: number;
  minDeltaMessages: number;
  maxBatchMessages: number;
  chatMaxChars: number;
  botMaxChars: number;
  dailyBotReflectionHour: number;
  authorizedChatIds: string[];
  version: number;
}

interface RoleMemoryDocumentSummary {
  chatType?: ChatType | "unknown" | null;
  id: string;
  workflowId: string;
  scopeType: "bot" | "chat";
  chatId: string | null;
  chatDisplayName: string | null;
  providerChatId: string | null;
  activeVersionId: string | null;
  activeVersionNumber: number;
  contentHash: string;
  charCount: number;
  maxChars: number;
  lastReflectedMessageIndex: number;
  hasStagingNotes: boolean;
  lastReflectedAt: string | null;
  updatedAt: string;
}

interface RoleMemoryDocument extends RoleMemoryDocumentSummary {
  contentMarkdown: string;
  stagingNotes: string | null;
}

interface RoleMemoryVersion {
  id: string;
  documentId: string;
  versionNumber: number;
  status: "active" | "superseded";
  source: "reflection" | "manual" | "rollback" | "clear" | "member";
  contentMarkdown: string;
  charCount: number;
  changeReason: string;
  sourceFromMessageIndex: number | null;
  sourceToMessageIndex: number | null;
  evidenceMessageIndexes: number[];
  createdBy: string;
  createdAt: string;
}

interface RoleMemoryJob {
  id: string;
  scopeType: "bot" | "chat";
  chatId: string | null;
  chatDisplayName: string | null;
  triggerKind: "idle" | "burst_stage" | "daily_schedule" | "manual";
  status:
    | "queued"
    | "running"
    | "no_change"
    | "updated"
    | "staged"
    | "rejected"
    | "failed";
  rejectionCode: string | null;
  fromMessageIndex: number;
  toMessageIndex: number;
  inputMessageCount: number;
  changeReason: string | null;
  totalTokens: number | null;
  durationMs: number | null;
  errorCode: string | null;
  errorSummary: string | null;
  createdAt: string;
}

interface OverviewPayload {
  settings: RoleMemorySettings;
  documents: RoleMemoryDocumentSummary[];
  recentJobs: RoleMemoryJob[];
}

interface ReflectOutcome {
  jobId: string | null;
  status: string;
  reason: string;
  versionNumber?: number;
  rejectionCode?: string | null;
}

const props = defineProps<{
  workflows: readonly WorkflowOption[];
  aiRoutes: readonly AiRouteOption[];
}>();

const currentRoute = useRoute();
const session = useSessionStore();
const selectedWorkflowId = ref("");
const monitoredChats = ref<MonitoredChat[]>([]);
const chatsLoading = ref(true);
const chatsUnavailable = ref(false);
const policiesUnavailable = ref(false);
const overview = ref<OverviewPayload | null>(null);
const fullDocuments = ref<RoleMemoryDocument[]>([]);
const selectedDocumentId = ref("");

const loading = ref(false);
const docsLoading = ref(false);
const savingSettings = ref(false);
const reflecting = ref(false);
const feedback = ref("");
const feedbackError = ref(false);

const editOpen = ref(false);
const editContent = ref("");
const editReason = ref("");
const editBusy = ref(false);

const unlockOpen = ref(false);

const historyOpen = ref(false);
const historyLoading = ref(false);
const versions = ref<RoleMemoryVersion[]>([]);
const selectedVersionId = ref("");
const rollbackBusy = ref(false);

const form = reactive({
  enabled: false,
  reflectionRouteId: "",
  botMemoryEnabled: true,
  chatMemoryEnabled: true,
  idleThresholdMinutes: 60,
  minDeltaMessages: 10,
  maxBatchMessages: 200,
  chatMaxChars: 2000,
  botMaxChars: 800,
  dailyBotReflectionHour: 4,
  authorizedChatIds: [] as string[],
  version: 0,
});

interface RoleMemoryPolicyRule {
  chatScope: ChatScope;
  chatId: string | null;
  enabled: boolean;
}
const roleMemoryPolicies = ref<RoleMemoryPolicyRule[]>([]);
const authorizationLink = computed(() => ({
  path: "/permissions",
  query: {
    tab: "interaction",
    workflowId: selectedWorkflowId.value,
    capability: "role-memory",
  },
}));
const authorizedIds = computed(
  () => new Set(overview.value?.settings.authorizedChatIds ?? []),
);
const chatIndex = computed(
  () => new Map(monitoredChats.value.map((chat) => [chat.id, chat])),
);

function documentChatType(doc: RoleMemoryDocumentSummary) {
  return chatType(
    doc.chatType ?? (doc.chatId && chatIndex.value.get(doc.chatId)?.type),
  );
}
function isAuthorized(doc: RoleMemoryDocumentSummary) {
  return (
    doc.scopeType === "bot" ||
    Boolean(doc.chatId && authorizedIds.value.has(doc.chatId))
  );
}

const memoryItems = computed(() =>
  (overview.value?.documents ?? []).map((doc) => ({
    id: doc.id,
    label: docLabel(doc),
    type: doc.scopeType === "bot" ? ("bot" as const) : documentChatType(doc),
    empty:
      doc.scopeType === "chat" &&
      doc.activeVersionNumber === 0 &&
      doc.charCount === 0,
    authorized: isAuthorized(doc),
    updatedAt: doc.updatedAt,
    charCount: doc.charCount,
  })),
);

const scopeSummary = computed(() => {
  const defaults = roleMemoryPolicies.value.filter(
    (rule) => rule.chatScope !== "chat",
  );
  const global = defaults.find((rule) => rule.chatScope === "all");
  const docs = new Map(
    overview.value?.documents.map((doc) => [doc.chatId, doc]),
  );
  const chats = Array.from(authorizedIds.value, (id) => {
    const chat = chatIndex.value.get(id);
    const doc = docs.get(id);
    return {
      id,
      type: chatType(chat?.type ?? doc?.chatType),
      name:
        doc?.chatDisplayName ||
        chat?.displayName ||
        chat?.providerChatId ||
        doc?.providerChatId ||
        "未命名聊天",
    };
  });
  return [...chatTypes, "unknown" as const]
    .map((type) => {
      const own = defaults.find((rule) => rule.chatScope === type);
      return {
        type,
        enabled: Boolean((own ?? global)?.enabled),
        inherited: !own,
        chats: chats.filter((chat) => chat.type === type),
      };
    })
    .filter((row) => row.type !== "unknown" || row.chats.length);
});
const showAllJobs = ref(false);
const moreMenu = ref<HTMLDetailsElement | null>(null);
function closeMenu() {
  if (moreMenu.value) moreMenu.value.open = false;
}
function closeOnBlur(event: FocusEvent) {
  if (!moreMenu.value?.contains(event.relatedTarget as Node | null))
    closeMenu();
}

const activeDocumentSummary = computed(() => {
  const summaries = overview.value?.documents ?? [];
  return (
    summaries.find((doc) => doc.id === selectedDocumentId.value) ??
    summaries[0] ??
    null
  );
});

const visibleJobs = computed(() => {
  const doc = activeDocumentSummary.value;
  const jobs = overview.value?.recentJobs ?? [];
  if (showAllJobs.value || !doc) return jobs;
  return jobs.filter(
    (job) =>
      job.scopeType === doc.scopeType &&
      (doc.scopeType === "bot" || doc.chatId === job.chatId),
  );
});
const capacity = computed(() =>
  activeDocumentSummary.value ? charPercent(activeDocumentSummary.value) : 0,
);
watch(selectedDocumentId, () => {
  showAllJobs.value = false;
  closeMenu();
});

const activeFullDocument = computed(() => {
  if (!session.sensitiveActive) return null;
  const id = activeDocumentSummary.value?.id;
  if (!id) return null;
  return fullDocuments.value.find((doc) => doc.id === id) ?? null;
});

const selectedHistoryVersion = computed(
  () =>
    versions.value.find((item) => item.id === selectedVersionId.value) ?? null,
);

function setFeedback(text: string, isError = false) {
  feedback.value = text;
  feedbackError.value = isError;
}

function docLabel(doc: RoleMemoryDocumentSummary): string {
  if (doc.scopeType === "bot") return "BOT 全局记忆";
  return (
    doc.chatDisplayName ||
    (doc.chatId && chatIndex.value.get(doc.chatId)?.displayName) ||
    doc.providerChatId ||
    "单聊天记忆"
  );
}

function jobStatusLabel(status: RoleMemoryJob["status"]): string {
  switch (status) {
    case "no_change":
      return "无变化";
    case "updated":
      return "已更新";
    case "staged":
      return "热聊暂存";
    case "rejected":
      return "护栏拦截";
    case "failed":
      return "调用失败";
    case "running":
      return "运行中";
    case "queued":
      return "排队中";
  }
}

function jobStatusTone(status: RoleMemoryJob["status"]): string {
  if (status === "updated") return "tone-success";
  if (status === "rejected") return "tone-warning";
  if (status === "failed") return "tone-danger";
  if (status === "staged" || status === "running") return "tone-info";
  return "tone-neutral";
}

function triggerLabel(kind: RoleMemoryJob["triggerKind"]): string {
  switch (kind) {
    case "idle":
      return "闲置触发";
    case "burst_stage":
      return "热聊暂存";
    case "daily_schedule":
      return "每日汇总";
    case "manual":
      return "手动触发";
  }
}

function sourceLabel(source: RoleMemoryVersion["source"]): string {
  switch (source) {
    case "reflection":
      return "自动反思";
    case "member":
      return "成员本人维护";
    case "manual":
      return "手动编辑";
    case "rollback":
      return "版本回滚";
    case "clear":
      return "清空重置";
  }
}

function rejectionCodeLabel(code: string | null): string {
  switch (code) {
    case "cross_chat_leak":
      return "跨群防泄露拦截";
    case "over_limit":
      return "超出字数上限";
    case "lock_violated":
      return "触发锁定区保护";
    case "injection_guard":
      return "反注入拦截";
    case "shrink_guard":
      return "异常缩水拦截";
    case "invalid_schema":
      return "输出格式不合法";
    case "invalid_evidence":
      return "证据消息序号越界";
    default:
      return code || "";
  }
}

function charPercent(doc: RoleMemoryDocumentSummary): number {
  if (doc.maxChars <= 0) return 0;
  return Math.min(100, Math.round((doc.charCount / doc.maxChars) * 100));
}

function applySettingsToForm(settings: RoleMemorySettings) {
  form.enabled = settings.enabled;
  form.reflectionRouteId = settings.reflectionRouteId ?? "";
  form.botMemoryEnabled = settings.botMemoryEnabled;
  form.chatMemoryEnabled = settings.chatMemoryEnabled;
  form.idleThresholdMinutes = settings.idleThresholdMinutes;
  form.minDeltaMessages = settings.minDeltaMessages;
  form.maxBatchMessages = settings.maxBatchMessages;
  form.chatMaxChars = settings.chatMaxChars;
  form.botMaxChars = settings.botMaxChars;
  form.dailyBotReflectionHour = settings.dailyBotReflectionHour;
  form.authorizedChatIds = [...settings.authorizedChatIds];
  form.version = settings.version;
}

function refreshOverview() {
  void loadOverview();
  void loadChats();
}

async function loadChats() {
  chatsLoading.value = true;
  try {
    monitoredChats.value = await apiAllPages<MonitoredChat>(
      "/api/v1/chat-monitoring?limit=100",
    );
    chatsUnavailable.value = false;
  } catch {
    chatsUnavailable.value = true;
  } finally {
    chatsLoading.value = false;
  }
}

async function loadOverview() {
  if (!selectedWorkflowId.value) return;
  loading.value = true;
  policiesUnavailable.value = true;
  try {
    const [data, policies] = await Promise.all([
      apiRequest<OverviewPayload>(
        `/api/v1/role-memory/workflows/${encodeURIComponent(selectedWorkflowId.value)}`,
      ),
      apiRequest<RoleMemoryPolicyRule[]>(
        `/api/v1/interaction-policies?workflowId=${encodeURIComponent(selectedWorkflowId.value)}&capability=role-memory`,
      ).catch(() => null),
    ]);
    overview.value = data;
    policiesUnavailable.value = policies === null;
    roleMemoryPolicies.value = policies ?? [];
    applySettingsToForm(data.settings);
    if (
      !data.documents.some((doc) => doc.id === selectedDocumentId.value) &&
      data.documents[0]
    ) {
      selectedDocumentId.value = (
        data.documents.find((doc) => doc.scopeType === "bot") ??
        data.documents[0]
      ).id;
    }
    if (session.sensitiveActive) {
      await loadFullDocuments();
    } else {
      fullDocuments.value = [];
    }
  } catch (cause) {
    setFeedback(errorMessage(cause), true);
  } finally {
    loading.value = false;
  }
}

async function loadFullDocuments() {
  if (!selectedWorkflowId.value || !session.sensitiveActive) {
    fullDocuments.value = [];
    return;
  }
  docsLoading.value = true;
  try {
    const workflowId = selectedWorkflowId.value;
    const docs = await apiRequest<RoleMemoryDocument[]>(
      `/api/v1/role-memory/workflows/${encodeURIComponent(workflowId)}/documents`,
      { cache: "no-store" },
    );
    if (session.sensitiveActive && workflowId === selectedWorkflowId.value)
      fullDocuments.value = docs;
  } catch (cause) {
    fullDocuments.value = [];
    setFeedback(errorMessage(cause), true);
  } finally {
    docsLoading.value = false;
  }
}

async function saveSettings() {
  if (!selectedWorkflowId.value || !session.sensitiveActive) return;
  savingSettings.value = true;
  try {
    const saved = await apiRequest<RoleMemorySettings>(
      `/api/v1/role-memory/workflows/${encodeURIComponent(selectedWorkflowId.value)}/settings`,
      {
        method: "PUT",
        body: jsonBody({
          enabled: form.enabled,
          reflectionRouteId: form.reflectionRouteId || null,
          botMemoryEnabled: form.botMemoryEnabled,
          chatMemoryEnabled: form.chatMemoryEnabled,
          idleThresholdMinutes: Number(form.idleThresholdMinutes),
          minDeltaMessages: Number(form.minDeltaMessages),
          maxBatchMessages: Number(form.maxBatchMessages),
          chatMaxChars: Number(form.chatMaxChars),
          botMaxChars: Number(form.botMaxChars),
          dailyBotReflectionHour: Number(form.dailyBotReflectionHour),
          authorizedChatIds: form.authorizedChatIds,
          expectedVersion: form.version,
        }),
      },
    );
    applySettingsToForm(saved);
    setFeedback("角色结构化记忆配置已保存。");
    await loadOverview();
  } catch (cause) {
    setFeedback(errorMessage(cause), true);
  } finally {
    savingSettings.value = false;
  }
}

function openEdit() {
  const doc = activeFullDocument.value;
  if (!doc) return;
  editContent.value = doc.contentMarkdown;
  editReason.value = "管理员手动修订";
  editOpen.value = true;
}

async function submitEdit() {
  const doc = activeFullDocument.value;
  if (!doc || editBusy.value) return;
  editBusy.value = true;
  try {
    await apiRequest(
      `/api/v1/role-memory/documents/${encodeURIComponent(doc.id)}`,
      {
        method: "PUT",
        body: jsonBody({
          contentMarkdown: editContent.value,
          changeReason: editReason.value.trim() || "管理员手动修订",
          expectedVersionNumber: doc.activeVersionNumber,
        }),
      },
    );
    editOpen.value = false;
    setFeedback("记忆内容已更新并生成新版本。");
    await loadOverview();
  } catch (cause) {
    setFeedback(errorMessage(cause), true);
  } finally {
    editBusy.value = false;
  }
}

async function openHistory() {
  const doc = activeDocumentSummary.value;
  if (!doc || !session.sensitiveActive) return;
  historyOpen.value = true;
  historyLoading.value = true;
  versions.value = [];
  selectedVersionId.value = "";
  try {
    const history = await apiRequest<RoleMemoryVersion[]>(
      `/api/v1/role-memory/documents/${encodeURIComponent(doc.id)}/versions`,
      { cache: "no-store" },
    );
    if (!session.sensitiveActive || doc.id !== activeDocumentSummary.value?.id)
      return;
    versions.value = history;
    selectedVersionId.value = versions.value[0]?.id ?? "";
  } catch (cause) {
    setFeedback(errorMessage(cause), true);
  } finally {
    historyLoading.value = false;
  }
}

async function rollbackTo(version: RoleMemoryVersion) {
  const doc = activeDocumentSummary.value;
  if (!doc || rollbackBusy.value) return;
  if (
    !(await confirmAction(
      `确认将「${docLabel(doc)}」回滚到 v${version.versionNumber}？回滚会生成新版本并保留历史记录。`,
    ))
  ) {
    return;
  }
  rollbackBusy.value = true;
  try {
    await apiRequest(
      `/api/v1/role-memory/documents/${encodeURIComponent(doc.id)}/rollback`,
      {
        method: "POST",
        body: jsonBody({ targetVersionId: version.id }),
      },
    );
    historyOpen.value = false;
    setFeedback(`已回滚至 v${version.versionNumber}。`);
    await loadOverview();
  } catch (cause) {
    setFeedback(errorMessage(cause), true);
  } finally {
    rollbackBusy.value = false;
  }
}

async function clearActiveDocument() {
  const doc = activeDocumentSummary.value;
  if (!doc || !session.sensitiveActive) return;
  if (
    !(await confirmAction(
      `确认清空「${docLabel(doc)}」的当前正文与暂存笔记？历史版本仍保留，可随时回滚。`,
    ))
  ) {
    return;
  }
  try {
    await apiRequest(
      `/api/v1/role-memory/documents/${encodeURIComponent(doc.id)}/clear`,
      { method: "POST" },
    );
    setFeedback(`已清空「${docLabel(doc)}」。`);
    await loadOverview();
  } catch (cause) {
    setFeedback(errorMessage(cause), true);
  }
}

function exportActiveMarkdown() {
  const doc = activeFullDocument.value;
  if (!doc) return;
  const blob = new Blob([doc.contentMarkdown], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const slug =
    doc.scopeType === "bot"
      ? "BOT_MEMORY"
      : `CHAT_MEMORY_${(doc.chatDisplayName || doc.chatId || "chat").replace(/[^\w\u4e00-\u9fff-]+/gu, "_")}`;
  link.href = url;
  link.download = `${slug}_v${doc.activeVersionNumber}.md`;
  link.click();
  URL.revokeObjectURL(url);
}

async function triggerReflectNow() {
  const doc = activeDocumentSummary.value;
  if (
    !doc ||
    !isAuthorized(doc) ||
    !selectedWorkflowId.value ||
    !session.sensitiveActive
  )
    return;
  reflecting.value = true;
  try {
    const result = await apiRequest<ReflectOutcome>(
      `/api/v1/role-memory/workflows/${encodeURIComponent(selectedWorkflowId.value)}/reflect`,
      {
        method: "POST",
        body: jsonBody({
          scopeType: doc.scopeType,
          chatId: doc.chatId,
        }),
      },
    );
    const isErr = result.status === "failed" || result.status === "rejected";
    const rejectionHint = result.rejectionCode
      ? ` · ${rejectionCodeLabel(result.rejectionCode)}`
      : "";
    setFeedback(
      `反思完成（${result.status}${rejectionHint}）：${result.reason}`,
      isErr,
    );
    await loadOverview();
  } catch (cause) {
    setFeedback(errorMessage(cause), true);
  } finally {
    reflecting.value = false;
  }
}

watch(
  () => props.workflows,
  (items) => {
    if (!selectedWorkflowId.value && items.length > 0) {
      const preferred =
        items.find((item) => item.id === currentRoute.query.workflowId) ??
        items.find((item) => item.status === "active") ??
        items[0];
      if (preferred) selectedWorkflowId.value = preferred.id;
    }
  },
  { immediate: true },
);

watch(selectedWorkflowId, () => {
  selectedDocumentId.value = "";
  overview.value = null;
  fullDocuments.value = [];
  void loadOverview();
});

watch(
  () => session.sensitiveActive,
  (active) => {
    if (active) {
      unlockOpen.value = false;
      void loadFullDocuments();
    } else {
      fullDocuments.value = [];
      editOpen.value = false;
      historyOpen.value = false;
      versions.value = [];
      editContent.value = "";
    }
  },
);

onMounted(() => {
  void loadChats();
  if (selectedWorkflowId.value) {
    void loadOverview();
  }
});
</script>

<template>
  <section class="admin-panel role-memory-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">核心记忆与闲置反思</p>
        <h2><Brain :size="20" class="inline-icon" />角色记忆</h2>
        <p class="panel-description">
          按 Bot 角色维护「全局自我认知」与「本群人物与约定」两份有字数上限的
          Markdown
          记忆，自动冻结注入对话前缀以兼顾贯穿会话与上下文缓存；闲置与每日定时全自动反思，靠程序硬护栏与版本回滚兜底。
        </p>
      </div>
      <div class="panel-head-actions">
        <label class="workflow-picker">
          <span>目标工作流</span>
          <select v-model="selectedWorkflowId" :disabled="loading">
            <option value="" disabled>选择工作流</option>
            <option v-for="wf in workflows" :key="wf.id" :value="wf.id">
              {{ wf.name }}{{ wf.botNickname ? ` · ${wf.botNickname}` : "" }}
            </option>
          </select>
        </label>
        <button
          class="button secondary"
          type="button"
          :disabled="!selectedWorkflowId || loading || chatsLoading"
          @click="refreshOverview"
        >
          <RefreshCw :size="16" :class="{ 'button-spinner': loading }" />刷新
        </button>
      </div>
    </div>

    <DismissibleMessage
      v-if="feedback"
      :error="feedbackError"
      @close="feedback = ''"
      >{{ feedback }}</DismissibleMessage
    >

    <div v-if="!workflows.length" class="empty-panel compact">
      暂无工作流，请先创建并保存一个工作流后再配置角色记忆。
    </div>

    <template v-else-if="selectedWorkflowId">
      <form class="role-memory-settings-card" @submit.prevent="saveSettings">
        <div class="settings-row-head">
          <div class="toggle-row toggle-row-primary">
            <div class="toggle-copy">
              <strong>启用角色结构化记忆</strong>
              <small
                >开启后在授权聊天的对话前缀自动注入并按策略后台反思。</small
              >
            </div>
            <ToggleSwitch
              v-model="form.enabled"
              label="启用角色结构化记忆"
              :disabled="!session.sensitiveActive || savingSettings"
            />
          </div>
        </div>

        <div class="settings-grid">
          <label>
            <span>反思专用 AI 路由</span>
            <select
              v-model="form.reflectionRouteId"
              :disabled="!session.sensitiveActive || savingSettings"
            >
              <option value="">请选择一条 AI 路由</option>
              <option
                v-for="route in aiRoutes"
                :key="route.id"
                :value="route.id"
              >
                {{ route.name }}{{ route.enabled ? "" : "（已停用）" }}
              </option>
            </select>
            <small
              v-if="form.enabled && !form.reflectionRouteId"
              class="field-warning"
            >
              启用角色结构化记忆前，请先选择一条反思专用 AI 路由。
            </small>
            <small v-else
              >建议使用便宜、响应快的路由；与主聊天缓存完全隔离。</small
            >
          </label>

          <div class="scope-toggles">
            <div class="toggle-row">
              <div class="toggle-copy">
                <strong>全局自我认知（BOT_MEMORY）</strong>
                <small
                  >跨群共享的通用沟通原则，每日低频汇总并防跨群泄露。</small
                >
              </div>
              <ToggleSwitch
                v-model="form.botMemoryEnabled"
                label="全局自我认知（BOT_MEMORY）"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </div>
            <div class="toggle-row">
              <div class="toggle-copy">
                <strong>单聊天记忆（CHAT_MEMORY）</strong>
                <small
                  >按聊天隔离。成员可在对话中查询、新增、更正和移除本人可核实的偏好。锁定条目、群约定和跨成员修改须在后台处理。</small
                >
              </div>
              <ToggleSwitch
                v-model="form.chatMemoryEnabled"
                label="单聊天记忆（CHAT_MEMORY）"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </div>
          </div>
        </div>

        <section class="authorized-chats-block" aria-label="生效聊天范围">
          <div class="authorized-chats-head">
            <strong><ShieldCheck :size="15" />生效聊天范围</strong>
            <RouterLink :to="authorizationLink"
              >调整授权范围<ArrowRight :size="14"
            /></RouterLink>
          </div>
          <p v-if="loading || chatsLoading" class="muted" role="status">
            正在读取授权范围…
          </p>
          <p
            v-else-if="chatsUnavailable || policiesUnavailable"
            class="muted"
            role="status"
          >
            暂时无法确认生效范围，请刷新重试。
          </p>
          <template v-else>
            <div class="scope-grid">
              <div
                v-for="row in scopeSummary"
                :key="row.type"
                class="scope-summary"
              >
                <strong v-if="row.type !== 'unknown'"
                  ><component
                    :is="row.type === 'group' ? Users : UserRound"
                    :size="14"
                  />{{ scopeNames[row.type] }}</strong
                >
                <strong v-else>其他聊天</strong>
                <span :class="{ allowed: row.enabled }">{{
                  row.enabled ? "允许" : "关闭"
                }}</span>
                <small v-if="row.inherited">继承全局</small>
                <b>{{ row.chats.length }} 个生效</b>
              </div>
            </div>
            <details v-if="authorizedIds.size" class="scope-list">
              <summary>查看 {{ authorizedIds.size }} 个已授权聊天</summary>
              <template v-for="row in scopeSummary" :key="row.type">
                <ul
                  v-if="row.chats.length"
                  class="chat-chip-list"
                  :aria-label="typeNames[row.type]"
                >
                  <li class="group-name">{{ typeNames[row.type] }}</li>
                  <li
                    v-for="chat in row.chats"
                    :key="chat.id"
                    :title="chat.name"
                  >
                    {{ chat.name }}
                  </li>
                </ul>
              </template>
            </details>
            <p v-else class="muted">
              在「互动能力授权」中为已监听聊天开启角色记忆。
            </p>
          </template>
        </section>

        <details class="advanced-params">
          <summary>
            高级参数（单聊上限 {{ form.chatMaxChars }} 字 / 反思软目标
            {{ Math.floor(form.chatMaxChars * 0.85) }} 字）
          </summary>
          <div class="advanced-grid">
            <label>
              <span>单聊闲置反思时长（分钟）</span>
              <input
                v-model.number="form.idleThresholdMinutes"
                type="number"
                min="15"
                max="720"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </label>
            <label>
              <span>触发反思最小增量消息数</span>
              <input
                v-model.number="form.minDeltaMessages"
                type="number"
                min="3"
                max="100"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </label>
            <label>
              <span>热聊暂存切片上限（条）</span>
              <input
                v-model.number="form.maxBatchMessages"
                type="number"
                min="50"
                max="500"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </label>
            <label>
              <span>每日全局汇总整点（0–23）</span>
              <input
                v-model.number="form.dailyBotReflectionHour"
                type="number"
                min="0"
                max="23"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </label>
            <label>
              <span>
                单聊天字数上限（CHAT_MEMORY，软目标约
                {{ Math.floor(form.chatMaxChars * 0.85) }} 字）
              </span>
              <input
                v-model.number="form.chatMaxChars"
                type="number"
                min="500"
                max="4000"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </label>
            <label>
              <span>
                全局字数上限（BOT_MEMORY，软目标约
                {{ Math.floor(form.botMaxChars * 0.85) }} 字）
              </span>
              <input
                v-model.number="form.botMaxChars"
                type="number"
                min="300"
                max="1500"
                :disabled="!session.sensitiveActive || savingSettings"
              />
            </label>
          </div>
        </details>

        <div class="settings-footer">
          <div v-if="!session.sensitiveActive" class="unlock-inline-row">
            <LockedHint
              reason="完成敏感操作授权后才能保存配置、查看记忆正文或触发反思。"
            />
            <button
              class="button secondary tiny"
              type="button"
              @click="unlockOpen = true"
            >
              <KeyRound :size="14" />解锁敏感操作
            </button>
          </div>
          <button
            class="button primary"
            type="submit"
            :disabled="
              !session.sensitiveActive ||
              savingSettings ||
              (form.enabled && !form.reflectionRouteId)
            "
          >
            <Save :size="15" />{{ savingSettings ? "保存中…" : "保存配置" }}
          </button>
        </div>
      </form>

      <section class="role-memory-docs-card">
        <header class="docs-header">
          <h3>记忆本管理</h3>
          <span
            >{{ memoryItems.length }} 个记忆本 ·
            {{ memoryItems.filter((item) => item.charCount > 0).length }}
            个已有内容</span
          >
        </header>
        <div v-if="activeDocumentSummary" class="memory-layout">
          <RoleMemoryPicker
            :key="selectedWorkflowId"
            :items="memoryItems"
            :selected="activeDocumentSummary.id"
            @select="selectedDocumentId = $event"
          />
          <article class="reader">
            <header class="doc-title">
              <h4>{{ docLabel(activeDocumentSummary) }}</h4>
              <span
                v-if="activeDocumentSummary.scopeType === 'chat'"
                class="stat-pill"
                :class="{ allowed: isAuthorized(activeDocumentSummary) }"
                >{{
                  isAuthorized(activeDocumentSummary) ? "已授权" : "未授权"
                }}</span
              >
              <RouterLink
                v-if="!isAuthorized(activeDocumentSummary)"
                :to="authorizationLink"
                >调整授权范围 <ArrowRight :size="14"
              /></RouterLink>
            </header>
            <p class="doc-meta">
              <template v-if="activeDocumentSummary.scopeType === 'chat'"
                >{{ typeNames[documentChatType(activeDocumentSummary)] }} ·
              </template>
              v{{ activeDocumentSummary.activeVersionNumber }} ·
              {{ formatDateTime(activeDocumentSummary.updatedAt) }} 更新
              <span
                v-if="activeDocumentSummary.hasStagingNotes"
                class="stat-pill"
                >含热聊暂存笔记</span
              >
            </p>
            <p
              v-if="!isAuthorized(activeDocumentSummary)"
              class="scope-warning"
            >
              保留已有记忆，暂停自动注入与反思。
            </p>
            <div class="capacity">
              <span
                >{{ activeDocumentSummary.charCount }} /
                {{ activeDocumentSummary.maxChars }} 字</span
              >
              <div class="char-meter" aria-hidden="true">
                <div
                  class="char-meter-fill"
                  :class="{ warm: capacity >= 85, full: capacity >= 95 }"
                  :style="{ width: capacity + '%' }"
                ></div>
              </div>
              <span>{{ capacity }}%</span>
            </div>

            <div v-if="!session.sensitiveActive" class="docs-locked-box">
              <LockedHint
                reason="记忆正文属于敏感数据，请先解锁再查看、编辑或回滚。"
              />
              <button
                class="button primary tiny"
                type="button"
                @click="unlockOpen = true"
              >
                <KeyRound :size="14" />解锁查看正文
              </button>
            </div>
            <template v-else>
              <div class="doc-actions">
                <button
                  class="button primary tiny"
                  type="button"
                  :disabled="!activeFullDocument || docsLoading"
                  @click="openEdit"
                >
                  <Pencil :size="14" />编辑记忆
                </button>
                <button
                  class="button secondary tiny"
                  type="button"
                  @click="openHistory"
                >
                  <History :size="14" />历史版本
                </button>
                <button
                  class="button secondary tiny"
                  type="button"
                  :disabled="
                    reflecting ||
                    !form.reflectionRouteId ||
                    !isAuthorized(activeDocumentSummary)
                  "
                  @click="triggerReflectNow"
                >
                  <Sparkles :size="14" />{{
                    reflecting ? "反思中…" : "立即反思"
                  }}
                </button>
                <details
                  ref="moreMenu"
                  class="more-menu"
                  @focusout="closeOnBlur"
                  @keydown.esc="closeMenu"
                >
                  <summary
                    class="button secondary tiny"
                    aria-label="更多记忆本操作"
                    title="更多操作"
                  >
                    <Ellipsis :size="16" />
                  </summary>
                  <div @mousedown.prevent @click="closeMenu">
                    <button
                      type="button"
                      :disabled="!activeFullDocument?.contentMarkdown"
                      @click="exportActiveMarkdown"
                    >
                      <Download :size="14" />导出 Markdown
                    </button>
                    <button
                      type="button"
                      class="clear"
                      :disabled="
                        !activeDocumentSummary.charCount &&
                        !activeDocumentSummary.hasStagingNotes
                      "
                      @click="clearActiveDocument"
                    >
                      <Trash2 :size="14" />清空记忆
                    </button>
                  </div>
                </details>
              </div>
              <p v-if="docsLoading" class="muted">正在读取记忆正文…</p>
              <p v-else-if="!activeFullDocument" class="muted">
                暂时无法读取正文，请刷新重试。
              </p>
              <pre
                v-else-if="activeFullDocument.contentMarkdown"
                class="memory-markdown-preview"
                >{{ activeFullDocument.contentMarkdown }}</pre>
              <div v-else class="empty-memory">
                <Brain :size="24" /><strong>还没有记忆内容</strong>
                <span>{{
                  isAuthorized(activeDocumentSummary)
                    ? "可手动编辑初始内容，或等待角色按配置自动反思。"
                    : "重新授权后可继续积累记忆。"
                }}</span>
              </div>
            </template>

            <details
              :key="activeDocumentSummary.id"
              class="reflection-jobs-card"
            >
              <summary>
                近期反思记录（{{ visibleJobs.length }}）<span
                  v-if="visibleJobs[0]"
                  class="muted"
                  >{{ jobStatusLabel(visibleJobs[0].status) }} ·
                  {{ formatDateTime(visibleJobs[0].createdAt) }}</span
                >
              </summary>
              <div class="job-filters">
                <span class="muted"
                  >上次反思
                  {{ formatDateTime(activeDocumentSummary.lastReflectedAt)
                  }}<template v-if="activeDocumentSummary.scopeType === 'chat'">
                    · 游标 #{{
                      activeDocumentSummary.lastReflectedMessageIndex
                    }}</template
                  ></span
                >
                <label
                  ><input
                    v-model="showAllJobs"
                    type="checkbox"
                  />全部记忆本</label
                >
              </div>
              <div v-if="visibleJobs.length" class="jobs-list">
                <article
                  v-for="job in visibleJobs"
                  :key="job.id"
                  class="job-item"
                >
                  <div class="job-head">
                    <strong>
                      {{
                        job.scopeType === "bot"
                          ? "全局自我认知"
                          : job.chatDisplayName || "单聊天记忆"
                      }}
                    </strong>
                    <span
                      class="table-status"
                      :class="jobStatusTone(job.status)"
                    >
                      {{ jobStatusLabel(job.status) }}
                    </span>
                    <span class="muted">{{
                      triggerLabel(job.triggerKind)
                    }}</span>
                    <span class="muted">{{
                      formatDateTime(job.createdAt)
                    }}</span>
                  </div>
                  <p class="job-detail">
                    <template v-if="job.scopeType === 'chat'">
                      消息 #{{ job.fromMessageIndex }} → #{{
                        job.toMessageIndex
                      }}（{{ job.inputMessageCount }}
                      条） ·
                    </template>
                    <template v-else>
                      汇总 {{ job.inputMessageCount }} 条聊天变更 ·
                    </template>
                    耗时 {{ formatDuration(job.durationMs) }}
                    <template v-if="job.totalTokens !== null">
                      · {{ job.totalTokens }} tokens
                    </template>
                    <template v-if="job.rejectionCode">
                      · 拦截：{{ rejectionCodeLabel(job.rejectionCode) }}（{{
                        job.rejectionCode
                      }}）
                    </template>
                    <template v-if="job.errorCode">
                      · 错误 {{ job.errorCode }}
                    </template>
                  </p>
                  <p
                    v-if="job.changeReason || job.errorSummary"
                    class="job-reason"
                  >
                    {{ job.changeReason || job.errorSummary }}
                  </p>
                </article>
              </div>
              <p v-else class="muted">暂无反思运行记录。</p>
            </details>
          </article>
        </div>
        <p v-else class="empty-panel compact">
          {{
            loading
              ? "正在加载记忆本…"
              : "请先确认聊天授权范围，保存角色记忆配置后初始化记忆本。"
          }}
        </p>
      </section>
    </template>

    <AdminDetailDialog
      v-if="unlockOpen && !session.sensitiveActive"
      title="解锁敏感操作"
      size="md"
      @close="unlockOpen = false"
    >
      <SensitiveUnlock @verified="unlockOpen = false" />
    </AdminDetailDialog>

    <AdminDetailDialog
      v-if="editOpen && activeFullDocument"
      :title="`编辑 ${docLabel(activeFullDocument)}`"
      @close="editOpen = false"
    >
      <div class="edit-memory-form">
        <p class="muted">
          提示：在条目中加入 <code>[锁定]</code> 或使用
          <code>&lt;!-- lock:start --&gt; ... &lt;!-- lock:end --&gt;</code>
          包裹关键内容，自动反思将严格保留，不允许改写或删除。
        </p>
        <label>
          <span>
            Markdown 正文（{{ editContent.trim().length }} /
            {{ activeFullDocument.maxChars }} 字符）
          </span>
          <textarea
            v-model="editContent"
            rows="14"
            spellcheck="false"
            :disabled="editBusy"
          ></textarea>
        </label>
        <label>
          <span>变更说明</span>
          <input
            v-model="editReason"
            type="text"
            maxlength="300"
            :disabled="editBusy"
          />
        </label>
        <div class="form-actions">
          <button
            class="button secondary"
            type="button"
            :disabled="editBusy"
            @click="editOpen = false"
          >
            取消
          </button>
          <button
            class="button primary"
            type="button"
            :disabled="
              editBusy ||
              editContent.trim().length > activeFullDocument.maxChars
            "
            @click="submitEdit"
          >
            <Save :size="15" />{{ editBusy ? "保存中…" : "保存新版本" }}
          </button>
        </div>
      </div>
    </AdminDetailDialog>

    <AdminDetailDialog
      v-if="historyOpen && activeDocumentSummary"
      :title="`版本历史 · ${docLabel(activeDocumentSummary)}`"
      @close="historyOpen = false"
    >
      <p v-if="historyLoading">正在读取历史版本…</p>
      <div v-else-if="!versions.length" class="empty-panel compact">
        暂无历史版本记录。
      </div>
      <div v-else class="version-history-layout">
        <div class="version-list">
          <button
            v-for="ver in versions"
            :key="ver.id"
            type="button"
            class="version-item"
            :class="{ selected: ver.id === selectedVersionId }"
            @click="selectedVersionId = ver.id"
          >
            <div>
              <strong>v{{ ver.versionNumber }}</strong>
              <span
                v-if="ver.status === 'active'"
                class="table-status tone-success"
                >当前生效</span
              >
              <span class="muted">{{ sourceLabel(ver.source) }}</span>
            </div>
            <small
              >{{ formatDateTime(ver.createdAt) }} ·
              {{ ver.charCount }} 字</small
            >
            <p class="version-reason">{{ ver.changeReason || "—" }}</p>
          </button>
        </div>
        <div v-if="selectedHistoryVersion" class="version-preview">
          <div class="version-preview-head">
            <div>
              <strong>v{{ selectedHistoryVersion.versionNumber }}</strong>
              <span class="muted">
                · {{ sourceLabel(selectedHistoryVersion.source) }} ·
                {{ selectedHistoryVersion.createdBy }}
              </span>
            </div>
            <button
              v-if="selectedHistoryVersion.status !== 'active'"
              class="button tiny primary"
              type="button"
              :disabled="rollbackBusy"
              @click="rollbackTo(selectedHistoryVersion)"
            >
              <RotateCcw :size="13" />{{
                rollbackBusy ? "回滚中…" : "回滚到此版本"
              }}
            </button>
          </div>
          <p
            v-if="selectedHistoryVersion.evidenceMessageIndexes.length"
            class="muted"
          >
            证据消息序号：{{
              selectedHistoryVersion.evidenceMessageIndexes
                .map((n) => `#${n}`)
                .join("、")
            }}
          </p>
          <pre class="memory-markdown-preview">{{
            selectedHistoryVersion.contentMarkdown || "（空内容）"
          }}</pre>
        </div>
      </div>
    </AdminDetailDialog>
  </section>
</template>

<style scoped>
.role-memory-panel {
  display: grid;
  gap: var(--bubblepilot-space-4);
  min-width: 0;
}
.authorized-chats-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
}
.muted {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
  line-height: 1.5;
}
.inline-icon {
  vertical-align: -3px;
  margin-right: 6px;
}
.panel-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--bubblepilot-space-2);
  max-width: 100%;
  min-width: 0;
}
.workflow-picker {
  display: grid;
  gap: 4px;
  flex: 1 1 200px;
  min-width: 0;
  max-width: 100%;
}
.workflow-picker select {
  width: 100%;
  max-width: 100%;
}
.workflow-picker span {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.role-memory-settings-card {
  padding: var(--bubblepilot-space-4);
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface-subtle);
  min-width: 0;
}
.settings-row-head {
  margin-bottom: var(--bubblepilot-space-3);
}
.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
  padding: 10px 12px;
  border: 1px solid var(--bubblepilot-line);
  border-radius: 12px;
  background: var(--bubblepilot-surface);
  min-width: 0;
}
.toggle-row-primary {
  border-color: var(--bubblepilot-line-strong);
}
.toggle-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.toggle-copy strong {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-text);
}
.toggle-copy small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
  line-height: 1.45;
}
.settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: var(--bubblepilot-space-3);
  margin-bottom: var(--bubblepilot-space-3);
}
.settings-grid label,
.advanced-grid label,
.edit-memory-form label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.settings-grid small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
  line-height: 1.45;
}
.field-warning {
  color: var(--bubblepilot-warning);
}
.scope-toggles {
  display: grid;
  gap: var(--bubblepilot-space-2);
  align-content: start;
  min-width: 0;
}
.unlock-inline-row,
.docs-locked-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
  min-width: 0;
}
.docs-locked-box {
  padding: var(--bubblepilot-space-3);
  border: 1px dashed var(--bubblepilot-line-strong);
  border-radius: 12px;
  background: var(--bubblepilot-surface);
}
.authorized-chats-block {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-3);
  margin-bottom: var(--bubblepilot-space-3);
  background: var(--bubblepilot-surface);
  border-radius: var(--bubblepilot-radius-sm);
  font-size: var(--bubblepilot-text-sm);
}
.authorized-chats-head strong,
.authorized-chats-head a,
.scope-summary,
.chat-chip-list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.authorized-chats-head a,
.doc-title a {
  font-weight: 600;
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 75%,
    var(--bubblepilot-text)
  );
  min-height: 30px;
}
.authorized-chats-head a:hover {
  text-decoration: underline;
}
.authorized-chats-block p,
.chat-chip-list {
  margin: 0;
  color: var(--bubblepilot-neutral);
}
.chat-chip-list {
  list-style: none;
  padding: 0;
  max-height: 9rem;
  overflow: auto;
}
.chat-chip-list li,
.scope-summary span {
  padding: var(--bubblepilot-space-1) var(--bubblepilot-space-2);
  background: var(--bubblepilot-surface-subtle);
  border-radius: var(--bubblepilot-radius-sm);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.chat-chip-list li {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.scope-summary span {
  background: var(--bubblepilot-neutral-bg);
  font-weight: 600;
}
.scope-summary .allowed,
.stat-pill.allowed {
  color: color-mix(
    in srgb,
    var(--bubblepilot-success) 65%,
    var(--bubblepilot-text)
  );
  background: var(--bubblepilot-success-bg);
}
.advanced-params {
  margin-bottom: var(--bubblepilot-space-3);
}
.advanced-params summary {
  cursor: pointer;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.advanced-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: var(--bubblepilot-space-3);
  margin-top: var(--bubblepilot-space-3);
}
.settings-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
}
.scope-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: var(--bubblepilot-space-2);
}
.scope-summary {
  border-radius: 12px;
  padding: var(--bubblepilot-space-2);
  background: var(--bubblepilot-surface-subtle);
}
.scope-summary strong {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-1);
}
.scope-summary b {
  margin-left: auto;
}
.scope-summary small,
.scope-list summary {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
}
.scope-list summary {
  cursor: pointer;
  font-size: var(--bubblepilot-text-sm);
  padding: var(--bubblepilot-space-1) 0;
}
.scope-list ul {
  margin-top: var(--bubblepilot-space-2);
}
.scope-list .group-name {
  background: transparent;
  font-weight: 600;
}
.role-memory-docs-card {
  background: var(--bubblepilot-surface);
  border-radius: var(--bubblepilot-radius-sm);
  padding: var(--bubblepilot-space-4);
  min-width: 0;
  border: 1px solid var(--bubblepilot-line);
}
.docs-header,
.doc-title,
.capacity,
.doc-actions,
.doc-title a,
.job-filters,
.job-filters label,
.more-menu button {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  flex-wrap: wrap;
}
.docs-header,
.job-filters {
  justify-content: space-between;
}
.docs-header {
  padding-bottom: var(--bubblepilot-space-3);
  border-bottom: 1px solid var(--bubblepilot-line);
  margin-bottom: var(--bubblepilot-space-4);
}
.docs-header h3,
.doc-title h4 {
  margin: 0;
  font-size: var(--bubblepilot-text-lg);
  overflow-wrap: anywhere;
}
.docs-header span,
.doc-meta,
.capacity,
.job-filters label,
.doc-title a,
.scope-warning,
.empty-memory {
  font-size: var(--bubblepilot-text-sm);
}
.docs-header span,
.doc-meta,
.capacity,
.job-filters label,
.empty-memory {
  color: var(--bubblepilot-muted);
}
.memory-layout {
  display: grid;
  grid-template-columns: clamp(240px, 24%, 280px) minmax(0, 1fr);
  gap: var(--bubblepilot-space-4);
}
.reader {
  min-width: 0;
  container-type: inline-size;
}
.doc-meta {
  margin: var(--bubblepilot-space-1) 0 0;
  line-height: 1.7;
}
.scope-warning {
  color: var(--bubblepilot-warning);
  margin: var(--bubblepilot-space-2) 0;
}
.capacity {
  margin: var(--bubblepilot-space-3) 0;
  font-variant-numeric: tabular-nums;
}
.doc-actions {
  margin-bottom: var(--bubblepilot-space-4);
}
.doc-actions .button {
  font-size: var(--bubblepilot-text-sm);
  min-height: 36px;
}
.more-menu {
  position: relative;
}
.more-menu summary {
  list-style: none;
  cursor: pointer;
}
.more-menu summary::-webkit-details-marker {
  display: none;
}
.more-menu > div {
  position: absolute;
  z-index: 3;
  top: calc(100% + var(--bubblepilot-space-1));
  right: 0;
  background: var(--bubblepilot-surface);
  border: 1px solid var(--bubblepilot-line);
  padding: var(--bubblepilot-space-1);
  border-radius: var(--bubblepilot-radius-sm);
  box-shadow: var(--bubblepilot-shadow-soft);
}
.more-menu button {
  background: transparent;
  font-size: var(--bubblepilot-text-sm);
  flex-wrap: nowrap;
  white-space: nowrap;
  min-height: 38px;
  cursor: pointer;
  width: 100%;
  border-radius: 10px;
  padding-inline: var(--bubblepilot-space-3);
  color: var(--bubblepilot-text);
}
.more-menu .clear {
  color: var(--bubblepilot-danger);
}
.more-menu button:hover {
  background: var(--bubblepilot-surface-subtle);
}
.more-menu button:disabled {
  opacity: 0.5;
  cursor: default;
}
.reader .memory-markdown-preview {
  padding: var(--bubblepilot-space-4);
  background: var(--bubblepilot-surface-subtle);
  border: 0;
  min-height: 160px;
  max-height: 58dvh;
  overflow: auto;
  line-height: 1.85;
}
.empty-memory {
  display: grid;
  gap: var(--bubblepilot-space-2);
  justify-items: center;
  text-align: center;
  background: var(--bubblepilot-surface-subtle);
  border-radius: var(--bubblepilot-radius-sm);
  padding: var(--bubblepilot-space-6) var(--bubblepilot-space-3);
}
.empty-memory strong {
  color: var(--bubblepilot-text);
  font-size: var(--bubblepilot-text-md);
}
.reflection-jobs-card {
  margin-top: var(--bubblepilot-space-4);
  padding-top: var(--bubblepilot-space-3);
  border-top: 1px solid var(--bubblepilot-line);
}
.reflection-jobs-card summary span {
  display: inline-block;
  font-weight: 400;
}
.job-filters {
  margin-top: var(--bubblepilot-space-3);
}
.job-filters label {
  cursor: pointer;
}
@container (max-width:385px) {
  .doc-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .doc-actions .button {
    padding: 0 var(--bubblepilot-space-1);
    width: 100%;
    min-height: 40px;
  }
}
@media (max-width: 860px) {
  .memory-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .role-memory-docs-card {
    padding: var(--bubblepilot-space-3);
  }
}

.stat-pill {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--bubblepilot-neutral-bg);
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-text);
}
.char-meter {
  height: 5px;
  border-radius: 999px;
  background: var(--bubblepilot-neutral-bg);
  overflow: hidden;
  flex: 1;
}
.char-meter-fill {
  height: 100%;
  background: var(--bubblepilot-accent);
  transition: width 0.2s ease;
}
.char-meter-fill.warm {
  background: var(--bubblepilot-warm);
}
.char-meter-fill.full {
  background: var(--bubblepilot-danger);
}
.memory-markdown-preview {
  margin: 0;
  padding: var(--bubblepilot-space-3);
  border: 1px solid var(--bubblepilot-line);
  border-radius: 12px;
  background: var(--bubblepilot-surface);
  font-family: var(--bubblepilot-font);
  font-size: var(--bubblepilot-text-md);
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.reflection-jobs-card summary {
  cursor: pointer;
  font-weight: 600;
  font-size: var(--bubblepilot-text-sm);
}
.jobs-list {
  display: grid;
  gap: 10px;
  margin-top: var(--bubblepilot-space-3);
}
.job-item {
  padding: 10px 12px;
  border: 1px solid var(--bubblepilot-line);
  border-radius: 10px;
  background: var(--bubblepilot-surface);
}
.job-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--bubblepilot-text-sm);
}
.job-detail,
.job-reason {
  margin: 4px 0 0;
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
  overflow-wrap: anywhere;
}
.edit-memory-form {
  display: grid;
  gap: var(--bubblepilot-space-3);
}
.edit-memory-form textarea {
  font-family: var(--bubblepilot-font-mono);
  font-size: var(--bubblepilot-text-sm);
  line-height: 1.55;
}
.version-history-layout {
  display: grid;
  grid-template-columns: minmax(200px, 280px) minmax(0, 1fr);
  gap: var(--bubblepilot-space-3);
}
.version-list {
  display: grid;
  gap: 8px;
  align-content: start;
  max-height: 460px;
  overflow-y: auto;
}
.version-item {
  display: grid;
  gap: 4px;
  padding: 10px;
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: 10px;
  background: var(--bubblepilot-surface);
  text-align: left;
  cursor: pointer;
}
.version-item.selected {
  border-color: var(--bubblepilot-accent);
  background: var(--bubblepilot-info-bg);
}
.version-reason {
  margin: 0;
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
  overflow-wrap: anywhere;
}
.version-preview {
  display: grid;
  gap: var(--bubblepilot-space-2);
  align-content: start;
  min-width: 0;
}
.version-preview-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
@media (max-width: 720px) {
  .version-history-layout {
    grid-template-columns: 1fr;
  }
}
</style>
