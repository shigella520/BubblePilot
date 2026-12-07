<script setup lang="ts">
import ModalShell from "../components/ModalShell.vue";
import { enumLabel } from "../utils/status-labels";
import LockedHint from "../components/LockedHint.vue";
import { confirmAction } from "../services/confirm";
import { formatDateTime, formatTime } from "../utils/format";
import StatusBadge from "../components/StatusBadge.vue";
import AdminFormDialog from "../components/AdminFormDialog.vue";
import SectionNavigation from "../components/SectionNavigation.vue";
import MemoryPanel from "../components/MemoryPanel.vue";
import MemoryHealthBadge from "../components/MemoryHealthBadge.vue";
import { ProgressPoller } from "../services/progress-poller";
import {
  chatHealth,
  isRepairable,
  memoryHealthPath,
  repairErrorMessage,
  repairNotice,
  type MemoryHealthView,
} from "../utils/memory-health";
import AdminDetailDialog from "../components/AdminDetailDialog.vue";
import {
  Download,
  FileJson2,
  Images,
  MessageCircle,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
  Wrench,
  X,
} from "@lucide/vue";
import { onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";

import CursorPagination from "../components/CursorPagination.vue";
import DismissibleMessage from "../components/DismissibleMessage.vue";
import { useCursorPager } from "../composables/useCursorPager";
import {
  apiAllPages,
  apiPageRequest,
  apiRequest,
  downloadFile,
  errorMessage,
  jsonBody,
} from "../services/api";
import { useSessionStore } from "../stores/session";

interface Chat {
  id: string;
  providerChatId: string;
  displayName: string | null;
  type: string;
  enabled: boolean;
  memoryAuthorized: boolean;
  messageCount: number;
  version: number;
  updatedAt: string;
}

const session = useSessionStore();
const memoryChat = ref<Chat | null>(null);
const memoryTrigger = ref<HTMLElement | null>(null);
function openChatMemory(chat: Chat, event: MouseEvent) {
  memoryTrigger.value =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  memoryChat.value = chat;
}

// Long-term retrieval health for every chat in one request (R1 / R8).
const memoryHealth = ref<MemoryHealthView | null>(null);
const memoryHealthFailed = ref(false);
const repairBusyIds = reactive(new Set<string>());
async function loadMemoryHealth() {
  try {
    memoryHealth.value = await apiRequest<MemoryHealthView>(memoryHealthPath);
    memoryHealthFailed.value = false;
  } catch {
    memoryHealthFailed.value = true;
  }
}
const memoryHealthPoller = new ProgressPoller({
  enabled: () => !document.hidden && chats.value.length > 0,
  load: () => apiRequest<MemoryHealthView>(memoryHealthPath),
  apply: (value) => {
    memoryHealth.value = value;
    memoryHealthFailed.value = false;
  },
  failed: () => {
    memoryHealthFailed.value = true;
  },
  intervalMs: 20_000,
});
function healthFor(chat: Chat) {
  return memoryHealthFailed.value && !memoryHealth.value
    ? null
    : chatHealth(memoryHealth.value, chat.id);
}
async function repairChatMemory(chat: Chat) {
  if (!session.sensitiveActive) return session.requestUnlock();
  if (repairBusyIds.has(chat.id)) return;
  repairBusyIds.add(chat.id);
  message.value = "";
  messageIsError.value = false;
  try {
    const result = await apiRequest<{
      action: "backfill" | "rebuild";
      jobIds: string[];
    }>(`/api/v1/chats/${chat.id}/memory/repair`, { method: "POST" });
    message.value = `「${chat.displayName || chat.providerChatId}」${repairNotice(result)}`;
  } catch (cause) {
    message.value = repairErrorMessage(cause);
    messageIsError.value = true;
  } finally {
    repairBusyIds.delete(chat.id);
    memoryHealthPoller.invalidate();
    await loadMemoryHealth();
  }
}

const quotedMessage = ref<MessageResult | null>(null);
const quoteOpen = ref(false);
const quoteBusy = ref(false);
const quoteError = ref("");
let quoteRequest = 0;
function closeQuote() {
  quoteRequest++;
  quoteOpen.value = false;
  quotedMessage.value = null;
  quoteBusy.value = false;
  quoteError.value = "";
}
async function openQuote(id: string) {
  const request = ++quoteRequest;
  quoteOpen.value = true;
  quoteBusy.value = true;
  quotedMessage.value = null;
  quoteError.value = "";
  try {
    const result = await apiRequest<MessageResult>(
      `/api/v1/messages/${encodeURIComponent(id)}`,
    );
    if (request === quoteRequest && session.sensitiveActive)
      quotedMessage.value = result;
  } catch (e) {
    if (request === quoteRequest) quoteError.value = errorMessage(e);
  } finally {
    if (request === quoteRequest) quoteBusy.value = false;
  }
}
function revisionLabel(value?: string) {
  return value === "retracted"
    ? "消息已撤回"
    : value === "partial"
      ? "部分内容已撤回，未确认的部分暂不展示"
      : value === "unresolved"
        ? "内容状态待确认"
        : "";
}
function quoteLabel(value: string) {
  return value === "retracted"
    ? "引用消息已撤回"
    : value === "unresolved"
      ? "引用目标部分待确认"
      : "引用消息不可用";
}
watch(
  () => session.sensitiveActive,
  (active) => {
    if (!active) closeQuote();
  },
);
onBeforeUnmount(closeQuote);

interface MessageResult {
  retractedBody?: string | null;
  revisionState?: "active" | "retracted" | "partial" | "unresolved";
  editedAt?: string | null;
  replyTo?: {
    status: string;
    archive_id?: string;
    sender_id?: string;
    text_preview?: string;
    truncated?: boolean;
  };
  id: string;
  chatId: string;
  providerChatId: string;
  chatDisplayName: string | null;
  senderId: string | null;
  sentAt: string;
  body: string | null;
  contentRedactedAt: string | null;
  contentType: string;
  isFromMe: boolean;
  reconciled?: boolean;
  attachments: Array<{
    providerAttachmentId: string;
    mimeType: string | null;
    fileName: string | null;
    sizeBytes: number | null;
  }>;
  linkPreview: {
    status: string;
    errorCode: string | null;
    items: Array<{
      source: "bluebubbles" | "open-graph";
      url: string;
      originalUrl: string | null;
      title: string | null;
      summary: string | null;
      siteName: string | null;
      imageAvailable: boolean;
      imageUrl: string | null;
      iconAvailable: boolean;
    }>;
  };
  linkPreviewDiagnostics: Array<{
    source: string;
    attempt: number;
    status: string;
    durationMs: number;
    httpStatus: number | null;
    code: string | null;
  }>;
  linkPreviewFetchedAt: string | null;
  executions: Array<{
    id: string;
    triggerName: string;
    workflowName: string;
    workflowVersion: number;
    correlationId: string;
    status: string;
    errorCode: string | null;
  }>;
}

type ImageSummaryStatus =
  | "not-created"
  | "pending"
  | "processing"
  | "succeeded"
  | "failed"
  | "unavailable"
  | "redacted";

interface MessageMediaDetail {
  messageId: string;
  contentRedactedAt: string | null;
  items: Array<{
    attachmentRef: string;
    sourceType: "attachment" | "link-preview";
    label: string;
    fileName: string | null;
    declaredMimeType: string | null;
    sizeBytes: number | null;
    summaryStatus: ImageSummaryStatus;
    resultOrigin?: "model" | "cache" | "legacy" | null;
    reusedAt?: string | null;
    providerAttemptCount?: number;
    summary: string | null;
    providerName: string | null;
    model: string | null;
    contractVersion: string | null;
    attemptCount: number;
    errorCode: string | null;
    durationMs: number | null;
    generatedAt: string | null;
    imageContentHash: string | null;
    routeTraces: Array<{
      id: string;
      routeId: string;
      routeName: string | null;
      routeVersion: number | null;
      phase: "standard" | "image-original" | "image-degraded";
      terminalStatus: "succeeded" | "failed";
      terminalCode: string | null;
      candidateDecisions: Array<{
        providerId: string;
        providerName: string | null;
        configuredPosition: number;
        reason: string;
        imageInputConfigured: boolean | null;
        imageInputProbe: string | null;
      }>;
    }>;
    previewUrl: string;
  }>;
}

interface ChatParticipant {
  senderId: string;
  realName: string | null;
  nickname: string | null;
  messageCount: number;
  lastSeenAt: string;
}

interface ChatParticipantSet {
  chatId: string;
  version: number;
  participants: ChatParticipant[];
}

interface ChatParticipantDraft extends Omit<
  ChatParticipant,
  "realName" | "nickname"
> {
  realName: string;
  nickname: string;
}
interface DataExportJob {
  id: string;
  scope: {
    chatId: string;
    sentFrom: string;
    sentTo: string;
    types: Array<"messages" | "executions">;
  };
  snapshotAt: string;
  messageCount: number;
  executionCount: number;
  recordCount: number;
  estimatedBytes: number;
  status: "awaiting-confirmation" | "ready" | "revoked" | "expired";
  expiresAt: string;
  downloadedAt: string | null;
  createdAt: string;
}

const busy = ref(false);
const message = ref("");
const messageIsError = ref(false);
const chatOptions = ref<Chat[]>([]);
const exportPreview = ref<DataExportJob | null>(null);
const exportConfirmed = ref(false);
const exportPreviewBusy = ref(false);
const exportConfirmBusy = ref(false);
const chatToggleBusyIds = reactive(new Set<string>());
const chatDeleteBusyIds = reactive(new Set<string>());
const participantChat = ref<Chat | null>(null);
const participantVersion = ref(0);
const participantDrafts = ref<ChatParticipantDraft[]>([]);
const participantBusy = ref(false);
const participantSaveBusy = ref(false);
const mediaMessage = ref<MessageResult | null>(null);
const mediaDetail = ref<MessageMediaDetail | null>(null);
const mediaBusy = ref(false);
const mediaError = ref("");
const failedMediaPreviews = reactive(new Set<string>());
const exportCancelBusyIds = reactive(new Set<string>());
const exportDownloadBusyIds = reactive(new Set<string>());
const form = reactive({
  chatId: "",
  q: "",
  senderId: "",
  sentFrom: "",
  sentTo: "",
});
const appliedSearch = reactive({ ...form });
const exportForm = reactive({
  chatId: "",
  sentFrom: localDateTime(new Date(Date.now() - 24 * 60 * 60 * 1_000)),
  sentTo: localDateTime(new Date()),
  includeMessages: true,
  includeExecutions: true,
});
const chatPager = useCursorPager<Chat>((cursor) => {
  const query = new URLSearchParams({ limit: "25" });
  if (cursor !== null) query.set("cursor", cursor);
  return apiPageRequest<Chat[]>(`/api/v1/chat-monitoring?${query}`);
});
const messagePager = useCursorPager<MessageResult>((cursor) => {
  const query = new URLSearchParams({ limit: "10" });
  if (appliedSearch.chatId) query.set("chatId", appliedSearch.chatId);
  if (appliedSearch.q) query.set("q", appliedSearch.q);
  if (appliedSearch.senderId) query.set("senderId", appliedSearch.senderId);
  if (appliedSearch.sentFrom) {
    query.set("sentFrom", new Date(appliedSearch.sentFrom).toISOString());
  }
  if (appliedSearch.sentTo) {
    query.set("sentTo", new Date(appliedSearch.sentTo).toISOString());
  }
  if (cursor !== null) query.set("cursor", cursor);
  return apiPageRequest<MessageResult[]>(`/api/v1/messages/search?${query}`);
});
const exportPager = useCursorPager<DataExportJob>((cursor) => {
  const query = new URLSearchParams({ limit: "10" });
  if (cursor !== null) query.set("cursor", cursor);
  return apiPageRequest<DataExportJob[]>(`/api/v1/exports?${query}`);
});
const chats = chatPager.items;
const messages = messagePager.items;
const exportJobs = exportPager.items;

function localDateTime(value: Date) {
  const offset = value.getTimezoneOffset() * 60_000;
  return new Date(value.getTime() - offset).toISOString().slice(0, 16);
}
function isLongMessage(body: string | null): boolean {
  return (body?.length ?? 0) > 600;
}
function messagePreview(body: string): string {
  return `${body.slice(0, 600)}…`;
}

function isImageAttachment(item: MessageResult["attachments"][number]) {
  if (item.mimeType?.toLowerCase().startsWith("image/")) return true;
  return /\.(?:jpe?g|png|webp|gif|heic|heif)$/iu.test(item.fileName ?? "");
}

function hasImageMedia(item: MessageResult): boolean {
  return (
    item.attachments.some(isImageAttachment) ||
    item.linkPreview.items.some((preview) => preview.imageUrl !== null)
  );
}

function imageSummaryStatusLabel(status: ImageSummaryStatus): string {
  return {
    "not-created": "未创建摘要任务",
    pending: "等待生成",
    processing: "生成中",
    succeeded: "摘要成功",
    failed: "摘要失败",
    unavailable: "原图不可用",
    redacted: "已按保留策略清理",
  }[status];
}

function imageSummaryStatusDescription(status: ImageSummaryStatus): string {
  return {
    "not-created": "这通常是功能上线前入库的历史图片，不会自动回填摘要。",
    pending: "任务已保存，正在等待后台 Worker 处理。",
    processing: "视觉 Provider 正在生成摘要。",
    succeeded: "摘要已保存，图片退出历史图片范围后会使用这段内容。",
    failed: "Provider 请求或摘要输出校验失败。",
    unavailable: "原始图片无法读取，因此不能生成可信摘要。",
    redacted: "图片和摘要已按消息保留策略清理。",
  }[status];
}

function formatMediaBytes(value: number | null): string {
  if (value === null) return "大小未知";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

function mediaRoutePhaseLabel(
  phase: MessageMediaDetail["items"][number]["routeTraces"][number]["phase"],
): string {
  return (
    {
      standard: "标准调用",
      "image-original": "原生图片调用",
      "image-degraded": "降级为纯文本",
    }[phase] ?? phase
  );
}

function mediaRouteReasonLabel(reason: string): string {
  return (
    {
      eligible: "符合调用条件",
      "provider-unavailable": "Provider 不可用",
      "provider-disabled": "Provider 已停用",
      "secret-missing": "缺少密钥",
      "image-capability-disabled": "未启用图片能力",
      "image-capability-unverified": "图片能力未验证",
      "web-search-unsupported": "能力不匹配",
      "health-cooldown": "Provider 冷却中",
      "health-unavailable": "健康状态暂不可用",
      "retry-not-eligible": "未进入本轮重试",
      "fallback-stopped": "Fallback 已停止",
      "probe-busy": "恢复探测占用",
      attempted: "已实际调用",
    }[reason] ?? reason
  );
}

function closeMessageMedia() {
  mediaMessage.value = null;
  mediaDetail.value = null;
  mediaError.value = "";
  failedMediaPreviews.clear();
}

async function loadMessageMedia() {
  if (mediaMessage.value === null) return;
  mediaBusy.value = true;
  mediaError.value = "";
  failedMediaPreviews.clear();
  try {
    mediaDetail.value = await apiRequest<MessageMediaDetail>(
      `/api/v1/messages/${encodeURIComponent(mediaMessage.value.id)}/media`,
    );
  } catch (cause) {
    mediaError.value = errorMessage(cause);
  } finally {
    mediaBusy.value = false;
  }
}

function openMessageMedia(item: MessageResult) {
  mediaMessage.value = item;
  mediaDetail.value = null;
  failedMediaPreviews.clear();
  void loadMessageMedia();
}

function handleMediaKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && mediaMessage.value !== null) {
    closeMessageMedia();
  }
}

async function loadChatOptions() {
  chatOptions.value = await apiAllPages<Chat>("/api/v1/chats?limit=100");
}

function updateMemoryAuthorization(state: {
  chatId: string;
  enabled: boolean;
}) {
  for (const list of [chats.value, chatOptions.value]) {
    for (const chat of list) {
      if (chat.id === state.chatId) chat.memoryAuthorized = state.enabled;
    }
  }
  memoryHealthPoller.invalidate();
  void loadMemoryHealth();
}
function closeChatMemory() {
  memoryChat.value = null;
  memoryHealthPoller.invalidate();
  void loadMemoryHealth();
}

async function loadChats(reset = false) {
  busy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    await Promise.all([
      reset ? chatPager.first() : chatPager.refresh(),
      loadChatOptions(),
      loadMemoryHealth(),
    ]);
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    busy.value = false;
  }
}

async function loadExports(reset = false): Promise<boolean> {
  try {
    await (reset ? exportPager.first() : exportPager.refresh());
    return true;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
    return false;
  }
}

async function toggleChat(chat: Chat) {
  if (!session.sensitiveActive || chatToggleBusyIds.has(chat.id)) return;
  chatToggleBusyIds.add(chat.id);
  message.value = "";
  messageIsError.value = false;
  try {
    const updated = await apiRequest<Chat>(
      `/api/v1/chat-monitoring/${chat.id}`,
      {
        method: "PATCH",
        body: jsonBody({
          enabled: !chat.enabled,
          expectedVersion: chat.version,
        }),
      },
    );
    chats.value = chats.value.map((candidate) =>
      candidate.id === updated.id ? updated : candidate,
    );
    chatOptions.value = updated.enabled
      ? [
          updated,
          ...chatOptions.value.filter(
            (candidate) => candidate.id !== updated.id,
          ),
        ]
      : chatOptions.value.filter((candidate) => candidate.id !== updated.id);
    message.value = `聊天「${updated.displayName || updated.providerChatId}」已${updated.enabled ? "启用" : "停用"}监听。`;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    chatToggleBusyIds.delete(chat.id);
  }
}

async function deleteChat(chat: Chat) {
  if (
    chat.enabled ||
    !session.sensitiveActive ||
    chatDeleteBusyIds.has(chat.id)
  ) {
    return;
  }
  const label = chat.displayName || chat.providerChatId;
  if (
    !(await confirmAction(
      `确认删除聊天「${label}」？历史消息和执行记录仍会保留。`,
    ))
  ) {
    return;
  }
  chatDeleteBusyIds.add(chat.id);
  message.value = "";
  messageIsError.value = false;
  try {
    await apiRequest<void>(
      `/api/v1/chats/${chat.id}?expectedVersion=${chat.version}`,
      { method: "DELETE" },
    );
    chats.value = chats.value.filter((candidate) => candidate.id !== chat.id);
    chatOptions.value = chatOptions.value.filter(
      (candidate) => candidate.id !== chat.id,
    );
    if (participantChat.value?.id === chat.id) {
      closeParticipantEditor();
    }
    message.value = `聊天「${label}」已删除，历史记录和引用仍会保留。`;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    chatDeleteBusyIds.delete(chat.id);
  }
}

function applyParticipantSet(value: ChatParticipantSet) {
  participantVersion.value = value.version;
  participantDrafts.value = value.participants.map((participant) => ({
    ...participant,
    realName: participant.realName ?? "",
    nickname: participant.nickname ?? "",
  }));
}

function closeParticipantEditor() {
  participantChat.value = null;
  participantVersion.value = 0;
  participantDrafts.value = [];
}

async function editParticipants(chat: Chat) {
  if (!session.authenticated || participantBusy.value) return;
  if (participantChat.value?.id === chat.id) {
    closeParticipantEditor();
    return;
  }
  participantBusy.value = true;
  participantChat.value = chat;
  participantDrafts.value = [];
  message.value = "";
  messageIsError.value = false;
  try {
    const updated = await apiRequest<ChatParticipantSet>(
      `/api/v1/chats/${chat.id}/participants`,
    );
    if (participantChat.value?.id === chat.id) applyParticipantSet(updated);
  } catch (cause) {
    closeParticipantEditor();
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    participantBusy.value = false;
  }
}

async function saveParticipants() {
  const chat = participantChat.value;
  if (chat === null || !session.authenticated || participantSaveBusy.value) {
    return;
  }
  participantSaveBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    const identities = participantDrafts.value.flatMap((participant) => {
      const realName = participant.realName.trim();
      const nickname = participant.nickname.trim();
      return realName.length === 0 && nickname.length === 0
        ? []
        : [
            {
              senderId: participant.senderId,
              realName: realName.length === 0 ? null : realName,
              nickname: nickname.length === 0 ? null : nickname,
            },
          ];
    });
    const updated = await apiRequest<ChatParticipantSet>(
      `/api/v1/chats/${chat.id}/participants`,
      {
        method: "PUT",
        body: jsonBody({
          expectedVersion: participantVersion.value,
          identities,
        }),
      },
    );
    if (participantChat.value?.id === chat.id) applyParticipantSet(updated);
    try {
      await Promise.all([chatPager.refresh(), loadChatOptions()]);
      const refreshed = chats.value.find((item) => item.id === chat.id);
      if (refreshed && participantChat.value?.id === chat.id)
        participantChat.value = refreshed;
      message.value = "成员映射已保存，聊天名称已更新。";
    } catch {
      message.value = "成员映射已保存，但聊天名称刷新失败，请点击刷新重试。";
      messageIsError.value = true;
    }
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    participantSaveBusy.value = false;
  }
}

/** True once a search has run; before that the list is not "empty". */
const searched = ref(false);
async function search() {
  if (!session.sensitiveActive) return;
  searched.value = true;
  busy.value = true;
  message.value = "";
  messageIsError.value = false;
  Object.assign(appliedSearch, form);
  try {
    await messagePager.first();
    if (!session.sensitiveActive) messagePager.clear();
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    busy.value = false;
  }
}

async function changePage(action: () => Promise<boolean>) {
  message.value = "";
  messageIsError.value = false;
  try {
    await action();
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  }
}

async function previewExport() {
  if (
    exportPreviewBusy.value ||
    (!exportForm.includeMessages && !exportForm.includeExecutions)
  )
    return;
  exportPreviewBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  exportConfirmed.value = false;
  try {
    exportPreview.value = await apiRequest<DataExportJob>(
      "/api/v1/exports/preview",
      {
        method: "POST",
        body: jsonBody({
          chatId: exportForm.chatId,
          sentFrom: new Date(exportForm.sentFrom).toISOString(),
          sentTo: new Date(exportForm.sentTo).toISOString(),
          types: [
            ...(exportForm.includeMessages ? ["messages"] : []),
            ...(exportForm.includeExecutions ? ["executions"] : []),
          ],
        }),
      },
    );
    const refreshed = await loadExports(true);
    message.value = refreshed
      ? "已冻结导出范围，请核对记录数后确认生成。"
      : "已冻结导出范围，但列表刷新失败，请稍后刷新。";
    messageIsError.value = !refreshed;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    exportPreviewBusy.value = false;
  }
}

async function confirmExport() {
  if (
    exportPreview.value === null ||
    !exportConfirmed.value ||
    !session.sensitiveActive ||
    exportConfirmBusy.value
  ) {
    return;
  }
  const preview = exportPreview.value;
  exportConfirmBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    exportPreview.value = await apiRequest<DataExportJob>(
      `/api/v1/exports/${preview.id}/confirm`,
      {
        method: "POST",
        body: jsonBody({
          expectedRecordCount: preview.recordCount,
          expectedSnapshotAt: preview.snapshotAt,
        }),
      },
    );
    const refreshed = await loadExports();
    message.value = refreshed
      ? "已确认导出，可在有效窗口内下载 JSONL。"
      : "已确认导出，但列表刷新失败，请稍后刷新。";
    messageIsError.value = !refreshed;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    exportConfirmBusy.value = false;
  }
}

async function cancelExport(job: DataExportJob) {
  if (!session.sensitiveActive || exportCancelBusyIds.has(job.id)) return;
  exportCancelBusyIds.add(job.id);
  message.value = "";
  messageIsError.value = false;
  try {
    const revoked = await apiRequest<DataExportJob>(
      `/api/v1/exports/${job.id}`,
      { method: "DELETE" },
    );
    if (exportPreview.value?.id === job.id) exportPreview.value = null;
    exportJobs.value = exportJobs.value.map((item) =>
      item.id === revoked.id ? revoked : item,
    );
    message.value = "已取消本次导出冻结。";
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    exportCancelBusyIds.delete(job.id);
  }
}

async function downloadExport(job: DataExportJob) {
  if (!session.sensitiveActive || exportDownloadBusyIds.has(job.id)) return;
  exportDownloadBusyIds.add(job.id);
  message.value = "";
  messageIsError.value = false;
  try {
    const file = await downloadFile(`/api/v1/exports/${job.id}/download`);
    const url = URL.createObjectURL(file.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = file.filename;
    anchor.click();
    URL.revokeObjectURL(url);
    const refreshed = await loadExports();
    message.value = refreshed
      ? "导出文件已开始下载。"
      : "导出文件已开始下载，但列表刷新失败，请稍后刷新。";
    messageIsError.value = !refreshed;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    exportDownloadBusyIds.delete(job.id);
  }
}

watch(
  () => session.sensitiveActive,
  (active) => {
    if (active) {
      void search();
      return;
    }
    messagePager.clear();
    exportPreview.value = null;
    exportConfirmed.value = false;
    closeMessageMedia();
  },
);
watch(
  () => session.authenticated,
  (authenticated) => {
    if (!authenticated) closeParticipantEditor();
  },
);

onMounted(() => {
  document.addEventListener("keydown", handleMediaKeydown);
  void Promise.all([loadChats(true), loadExports(true)]);
  memoryHealthPoller.start();
  // Already authorized when the page opens: show results right away.
  if (session.sensitiveActive) void search();
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", handleMediaKeydown);
  memoryHealthPoller.stop();
});
</script>

<template>
  <main class="page-container split-admin-page reveal">
    <aside class="admin-sidebar">
      <div>
        <p class="eyebrow">消息</p>
        <h1>消息</h1>
      </div>
      <SectionNavigation
        :items="[
          { id: 'monitoring', label: '监听范围', icon: SlidersHorizontal },
          { id: 'search', label: '消息搜索', icon: MessageCircle },
          { id: 'export', label: '数据导出', icon: FileJson2 },
        ]"
      />
      <div class="sidebar-note">
        监听变更只影响后续消息，不自动回填或删除历史。
      </div>
    </aside>
    <div class="admin-workspace">
      <section id="monitoring" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">监听</p>
            <h2>聊天监听配置</h2>
          </div>
          <button
            class="button secondary"
            type="button"
            @click="loadChats(false)"
          >
            <RefreshCw :size="16" />刷新
          </button>
        </div>
        <p class="panel-description">
          这里列出 Webhook
          已发现的聊天。启停操作需要敏感操作授权，并使用版本号防止并发覆盖。
          “长期检索”列显示每个聊天的索引状态，点击状态或“配置”可启用、停用并查看详情；启用后自动为全部历史建立索引。出现缺失、服务异常或需重建时可点击“修复”（需要敏感操作授权；归属重建会产生模型用量），进度见「AI
          服务 → 索引任务」。
        </p>
        <div class="table-shell">
          <table>
            <thead>
              <tr>
                <th>聊天</th>
                <th>类型</th>
                <th>已归档</th>
                <th>最后发现</th>
                <th>成员身份</th>
                <th>监听</th>
                <th>长期检索</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!chats.length">
                <td colspan="8" class="empty-cell">
                  <strong>尚未发现聊天</strong>
                  <span class="empty-help"
                    >聊天列表由 BlueBubbles Webhook 首次投递消息后创建；REST
                    连接验证成功并不代表 Webhook 已连通。</span
                  >
                  <RouterLink class="inline-link" to="/settings"
                    >前往设置检查 BlueBubbles 配置</RouterLink
                  >
                </td>
              </tr>
              <tr v-for="chat in chats" :key="chat.id">
                <td>
                  <strong>{{ chat.displayName || "未命名聊天" }}</strong
                  ><span class="keyline">{{ chat.providerChatId }}</span>
                </td>
                <td>{{ enumLabel("chatType", chat.type) }}</td>
                <td>{{ chat.messageCount }}</td>
                <td>{{ formatDateTime(chat.updatedAt) }}</td>
                <td>
                  <button
                    class="button secondary tiny"
                    type="button"
                    :disabled="
                      !session.authenticated ||
                      participantBusy ||
                      participantSaveBusy
                    "
                    :aria-busy="
                      participantBusy && participantChat?.id === chat.id
                    "
                    @click="editParticipants(chat)"
                  >
                    <Users :size="15" />
                    {{
                      participantBusy && participantChat?.id === chat.id
                        ? "读取中…"
                        : participantChat?.id === chat.id
                          ? "收起"
                          : "成员映射"
                    }}
                  </button>
                </td>
                <td>
                  <button
                    class="switch-button"
                    role="switch"
                    :aria-checked="chat.enabled"
                    :class="{ active: chat.enabled }"
                    type="button"
                    :disabled="
                      !session.sensitiveActive || chatToggleBusyIds.has(chat.id)
                    "
                    :aria-busy="chatToggleBusyIds.has(chat.id)"
                    @click="toggleChat(chat)"
                  >
                    <span></span
                    >{{
                      chatToggleBusyIds.has(chat.id)
                        ? "处理中…"
                        : chat.enabled
                          ? "已启用"
                          : "已停用"
                    }}
                  </button>
                </td>
                <td>
                  <div class="memory-health-cell">
                    <button
                      class="memory-health-trigger"
                      type="button"
                      :aria-label="`查看 ${chat.displayName || chat.providerChatId} 的长期检索`"
                      @click="openChatMemory(chat, $event)"
                    >
                      <MemoryHealthBadge :health="healthFor(chat)" />
                    </button>
                    <button
                      v-if="isRepairable(healthFor(chat))"
                      class="button tiny secondary"
                      type="button"
                      :disabled="repairBusyIds.has(chat.id)"
                      :aria-busy="repairBusyIds.has(chat.id)"
                      :title="
                        session.sensitiveActive
                          ? '修复该聊天的长期检索'
                          : '需要敏感操作授权，点击解锁'
                      "
                      @click="repairChatMemory(chat)"
                    >
                      <Wrench :size="14" />{{
                        repairBusyIds.has(chat.id) ? "修复中…" : "修复"
                      }}
                    </button>
                    <button
                      class="button secondary tiny"
                      type="button"
                      :aria-label="`配置 ${chat.displayName || chat.providerChatId} 的长期检索`"
                      @click="openChatMemory(chat, $event)"
                    >
                      配置
                    </button>
                  </div>
                </td>
                <td>
                  <div class="row-actions">
                    <button
                      class="button tiny danger-ghost"
                      type="button"
                      :disabled="
                        chat.enabled ||
                        !session.sensitiveActive ||
                        chatDeleteBusyIds.has(chat.id)
                      "
                      :aria-busy="chatDeleteBusyIds.has(chat.id)"
                      :title="
                        chat.enabled
                          ? '请先停用监听后再删除'
                          : '删除该聊天（历史记录仍会保留）'
                      "
                      @click="deleteChat(chat)"
                    >
                      <Trash2 :size="14" />
                      {{ chatDeleteBusyIds.has(chat.id) ? "删除中…" : "删除" }}
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <AdminFormDialog
          v-if="participantChat"
          title="聊天成员映射"
          :busy="participantSaveBusy || participantBusy"
          :saved-version="participantDrafts"
          :draft="participantDrafts"
          :sensitive-required="false"
          @close="closeParticipantEditor"
        >
          <div v-if="participantBusy" class="empty-panel">
            <Users :size="28" /><strong>正在读取历史成员…</strong>
          </div>
          <div v-else-if="participantDrafts.length === 0" class="empty-panel">
            <Users :size="28" /><strong>尚未发现可配置的成员</strong
            ><span>收到并归档非本人消息后，发送者 ID 会出现在这里。</span>
          </div>
          <div v-else class="table-shell participant-table">
            <table>
              <thead>
                <tr>
                  <th>发送者 ID</th>
                  <th>历史记录</th>
                  <th>本名</th>
                  <th>昵称</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="participant in participantDrafts"
                  :key="participant.senderId"
                >
                  <td>
                    <strong class="mono">{{ participant.senderId }}</strong>
                    <span class="keyline">
                      最后出现：{{ formatDateTime(participant.lastSeenAt) }}
                    </span>
                  </td>
                  <td>{{ participant.messageCount }} 条</td>
                  <td>
                    <input
                      v-model="participant.realName"
                      type="text"
                      maxlength="120"
                      autocomplete="off"
                      placeholder="例如：刘某"
                    />
                  </td>
                  <td>
                    <input
                      v-model="participant.nickname"
                      type="text"
                      maxlength="120"
                      autocomplete="off"
                      placeholder="例如：老大"
                    />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <template #actions>
            <button
              v-if="participantDrafts.length"
              class="button primary"
              type="button"
              :disabled="
                !session.authenticated || participantBusy || participantSaveBusy
              "
              :aria-busy="participantSaveBusy"
              @click="saveParticipants"
            >
              <Save :size="16" />{{
                participantSaveBusy ? "保存中…" : "保存成员映射"
              }}
            </button>
          </template>
        </AdminFormDialog>
        <CursorPagination
          :page="chatPager.pageNumber.value"
          :item-count="chats.length"
          :busy="chatPager.busy.value"
          :has-previous="chatPager.hasPrevious.value"
          :has-next="chatPager.hasNext.value"
          @previous="changePage(chatPager.previous)"
          @next="changePage(chatPager.next)"
        />
      </section>
      <AdminDetailDialog
        v-if="memoryChat"
        :title="`长期检索 · ${memoryChat.displayName || memoryChat.providerChatId}`"
        :return-focus="memoryTrigger"
        @close="closeChatMemory"
      >
        <MemoryPanel
          :key="memoryChat.id"
          :chat-id="memoryChat.id"
          :message-count="memoryChat.messageCount"
          @changed="updateMemoryAuthorization"
        />
      </AdminDetailDialog>
      <section id="search" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">归档搜索</p>
            <h2>消息搜索</h2>
          </div>
          <span class="state-badge">仅已监听范围</span>
        </div>
        <form class="filter-grid message-search-form" @submit.prevent="search">
          <label
            ><span>聊天</span
            ><select v-model="form.chatId">
              <option value="">全部已监听聊天</option>
              <option
                v-for="chat in chatOptions"
                :key="chat.id"
                :value="chat.id"
              >
                {{ chat.displayName || chat.providerChatId }}
              </option>
            </select></label
          >
          <label
            ><span>关键词</span
            ><input
              v-model.trim="form.q"
              type="search"
              maxlength="200"
              placeholder="正文包含…"
          /></label>
          <label
            ><span>发送者</span
            ><input
              v-model.trim="form.senderId"
              type="text"
              maxlength="500"
              placeholder="精确标识"
          /></label>
          <label
            ><span>开始时间</span
            ><input v-model="form.sentFrom" type="datetime-local"
          /></label>
          <label
            ><span>结束时间</span
            ><input v-model="form.sentTo" type="datetime-local"
          /></label>
          <div class="filter-actions">
            <button
              class="button primary"
              type="submit"
              :disabled="busy || !session.sensitiveActive"
            >
              <Search :size="17" />搜索
            </button>
          </div>
        </form>
        <div v-if="!session.sensitiveActive" class="empty-panel sensitive-mask">
          <Search :size="24" />
          <strong>消息正文已遮蔽</strong>
          <LockedHint reason="完成敏感操作授权后才能搜索和显示归档内容。" />
        </div>
        <div v-else class="message-results">
          <article v-for="item in messages" :key="item.id">
            <header>
              <div class="message-header-title">
                <strong>{{
                  item.chatDisplayName || item.providerChatId
                }}</strong>
                <span
                  v-if="item.reconciled"
                  class="table-status tone-info reconcile-tag"
                  title="BlueBubbles 漏推，由消息补录对账补入"
                  >补录</span
                >
              </div>
              <span>{{ formatDateTime(item.sentAt) }}</span>
            </header>
            <p
              v-if="item.editedAt && item.revisionState === 'active'"
              class="muted"
            >
              已编辑 · {{ formatDateTime(item.editedAt) }}
            </p>
            <blockquote
              v-if="item.replyTo && !item.contentRedactedAt"
              class="message-quote"
            >
              <template v-if="item.replyTo.status === 'available'">
                <strong>{{ item.replyTo.sender_id || "原消息" }}</strong>
                <p>
                  {{ item.replyTo.text_preview || "非文本消息"
                  }}{{ item.replyTo.truncated ? "…" : "" }}
                </p>
                <button
                  v-if="item.replyTo.archive_id"
                  class="button secondary"
                  type="button"
                  @click="openQuote(item.replyTo.archive_id)"
                >
                  查看原消息
                </button>
              </template>
              <span v-else>{{ quoteLabel(item.replyTo.status) }}</span>
            </blockquote>
            <p v-if="item.contentRedactedAt">【内容已按保留策略清理】</p>
            <div
              v-else-if="revisionLabel(item.revisionState)"
              class="message-revision-body"
            >
              <span class="message-revision-badge">{{
                revisionLabel(item.revisionState)
              }}</span>
              <template v-if="item.retractedBody != null">
                <p class="muted">撤回前留存正文 · 仅管理页可见</p>
                <template v-if="isLongMessage(item.retractedBody)">
                  <p class="message-body-collapsed">
                    {{ messagePreview(item.retractedBody) }}
                  </p>
                  <details class="message-body-details">
                    <summary>
                      展开留存正文（{{ item.retractedBody.length }} 字符）
                    </summary>
                    <p>{{ item.retractedBody }}</p>
                  </details>
                </template>
                <p v-else>{{ item.retractedBody || "【空正文】" }}</p>
              </template>
              <p
                v-else-if="
                  item.revisionState === 'retracted' ||
                  item.revisionState === 'partial'
                "
                class="muted"
              >
                原文未保留
              </p>
            </div>
            <template v-else-if="item.body && isLongMessage(item.body)">
              <p class="message-body-collapsed">
                {{ messagePreview(item.body) }}
              </p>
              <details class="message-body-details">
                <summary>展开全文（{{ item.body.length }} 字符）</summary>
                <p>{{ item.body }}</p>
              </details>
            </template>
            <p v-else>
              {{
                item.body || `【${enumLabel("contentType", item.contentType)}】`
              }}
            </p>
            <div
              v-if="item.linkPreview.status !== 'not-requested'"
              class="message-link-preview"
            >
              <header>
                <strong>链接卡片</strong>
                <span>{{ item.linkPreview.status }}</span>
              </header>
              <article
                v-for="preview in item.linkPreview.items"
                :key="preview.url"
              >
                <a
                  :href="preview.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {{ preview.title || preview.siteName || preview.url }}
                </a>
                <p v-if="preview.summary">{{ preview.summary }}</p>
                <small>
                  {{ preview.source }} · 图片{{
                    preview.imageAvailable ? "可用" : "无"
                  }}
                  · 图标{{ preview.iconAvailable ? "可用" : "无" }}
                </small>
              </article>
              <details v-if="item.linkPreviewDiagnostics.length">
                <summary>解析诊断</summary>
                <p
                  v-for="diagnostic in item.linkPreviewDiagnostics"
                  :key="`${diagnostic.source}-${diagnostic.attempt}`"
                >
                  {{ diagnostic.source }} #{{ diagnostic.attempt }} ·
                  {{ diagnostic.status }} · {{ diagnostic.durationMs }} ms
                  <span v-if="diagnostic.code"> · {{ diagnostic.code }}</span>
                </p>
              </details>
            </div>
            <footer>
              <span>{{
                item.isFromMe ? "我发送" : item.senderId || "未知发送者"
              }}</span>
              <div class="message-footer-actions">
                <button
                  v-if="hasImageMedia(item)"
                  class="button tiny secondary"
                  type="button"
                  @click="openMessageMedia(item)"
                >
                  <Images :size="14" />图片与 AI 摘要
                </button>
                <div v-if="item.executions.length" class="message-executions">
                  <RouterLink
                    v-for="execution in item.executions"
                    :key="execution.id"
                    class="execution-link"
                    :to="{
                      path: '/executions',
                      query: { executionId: execution.id },
                    }"
                  >
                    {{ execution.workflowName }} · v{{
                      execution.workflowVersion
                    }}
                    · {{ execution.status }}
                  </RouterLink>
                </div>
                <span v-else>未触发工作流</span>
              </div>
            </footer>
          </article>
          <div v-if="!messages.length" class="empty-panel">
            <MessageCircle :size="28" /><strong>{{
              searched ? "没有搜索结果" : "正在加载…"
            }}</strong
            ><span v-if="searched"
              >调整聊天、关键词、发送者或时间范围后重试。</span
            >
          </div>
        </div>
        <CursorPagination
          v-if="session.sensitiveActive"
          :page="messagePager.pageNumber.value"
          :item-count="messages.length"
          :busy="messagePager.busy.value"
          :has-previous="messagePager.hasPrevious.value"
          :has-next="messagePager.hasNext.value"
          @previous="changePage(messagePager.previous)"
          @next="changePage(messagePager.next)"
        />
      </section>
      <section id="export" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">数据导出</p>
            <h2>受控数据导出</h2>
          </div>
          <span class="state-badge">JSON Lines · 最长 31 天</span>
        </div>
        <p class="panel-description">
          导出必须限定单个已监听聊天和时间范围。系统先冻结范围并计算记录数，确认后提供十分钟下载窗口；文件不包含
          Secret、原始 Webhook Payload 或完整 AI Prompt。
        </p>
        <form class="filter-grid export-form" @submit.prevent="previewExport">
          <label
            ><span>聊天</span
            ><select v-model="exportForm.chatId" required>
              <option value="">请选择已监听聊天</option>
              <option
                v-for="chat in chatOptions"
                :key="chat.id"
                :value="chat.id"
              >
                {{ chat.displayName || chat.providerChatId }}
              </option>
            </select></label
          ><label
            ><span>开始时间</span
            ><input
              v-model="exportForm.sentFrom"
              type="datetime-local"
              required
          /></label>
          <label
            ><span>结束时间</span
            ><input v-model="exportForm.sentTo" type="datetime-local" required
          /></label>
          <fieldset class="export-types">
            <legend>数据类型</legend>
            <label class="checkbox-field"
              ><input
                v-model="exportForm.includeMessages"
                type="checkbox"
              /><span>消息正文与附件元数据</span></label
            ><label class="checkbox-field"
              ><input
                v-model="exportForm.includeExecutions"
                type="checkbox"
              /><span>执行摘要</span></label
            >
          </fieldset>
          <div class="filter-actions">
            <button
              class="button secondary"
              type="submit"
              :disabled="
                exportPreviewBusy ||
                !exportForm.chatId ||
                (!exportForm.includeMessages && !exportForm.includeExecutions)
              "
              :aria-busy="exportPreviewBusy"
            >
              <FileJson2 :size="17" />{{
                exportPreviewBusy ? "冻结中…" : "预览导出范围"
              }}
            </button>
          </div>
        </form>
        <article v-if="exportPreview" class="export-preview">
          <header>
            <div>
              <StatusBadge domain="dataExport" :status="exportPreview.status" />
              <h3>确认冻结范围</h3>
            </div>
            <button
              class="icon-button danger"
              type="button"
              :disabled="
                !session.sensitiveActive ||
                exportCancelBusyIds.has(exportPreview.id)
              "
              :aria-busy="exportCancelBusyIds.has(exportPreview.id)"
              aria-label="取消本次导出"
              @click="cancelExport(exportPreview)"
            >
              <X :size="16" />
            </button>
          </header>
          <div class="export-summary-grid">
            <div>
              <span>消息</span><strong>{{ exportPreview.messageCount }}</strong>
            </div>
            <div>
              <span>执行</span
              ><strong>{{ exportPreview.executionCount }}</strong>
            </div>
            <div>
              <span>总记录</span
              ><strong>{{ exportPreview.recordCount }}</strong>
            </div>
            <div>
              <span>预估大小</span
              ><strong
                >{{
                  Math.ceil(exportPreview.estimatedBytes / 1024)
                }}
                KiB</strong
              >
            </div>
          </div>
          <p>
            快照时间 {{ formatDateTime(exportPreview.snapshotAt) }} ·
            当前阶段有效至
            {{ formatTime(exportPreview.expiresAt) }}
          </p>
          <label
            v-if="exportPreview.status === 'awaiting-confirmation'"
            class="checkbox-field explicit-confirm"
            ><input v-model="exportConfirmed" type="checkbox" /><span
              >我确认以上聊天、时间范围、数据类型和记录数</span
            ></label
          >
          <div class="form-actions">
            <button
              v-if="exportPreview.status === 'awaiting-confirmation'"
              class="button primary"
              type="button"
              :disabled="
                !exportConfirmed ||
                !session.sensitiveActive ||
                exportConfirmBusy
              "
              :aria-busy="exportConfirmBusy"
              @click="confirmExport"
            >
              <FileJson2 :size="16" />{{
                exportConfirmBusy ? "生成中…" : "确认生成导出"
              }}
            </button>
            <button
              v-if="exportPreview.status === 'ready'"
              class="button primary"
              type="button"
              :disabled="
                !session.sensitiveActive ||
                exportDownloadBusyIds.has(exportPreview.id)
              "
              :aria-busy="exportDownloadBusyIds.has(exportPreview.id)"
              @click="downloadExport(exportPreview)"
            >
              <Download :size="16" />{{
                exportDownloadBusyIds.has(exportPreview.id)
                  ? "下载中…"
                  : "下载 JSONL"
              }}
            </button>
          </div>
        </article>
        <div class="table-shell">
          <table>
            <thead>
              <tr>
                <th>创建时间</th>
                <th>范围</th>
                <th>记录</th>
                <th>状态</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!exportJobs.length">
                <td colspan="5" class="empty-cell">暂无导出任务</td>
              </tr>
              <tr v-for="job in exportJobs" :key="job.id">
                <td>{{ formatDateTime(job.createdAt) }}</td>
                <td>
                  {{
                    job.scope.types
                      .map((type) => enumLabel("exportType", type))
                      .join("、")
                  }}
                  <span class="keyline"
                    >{{ formatDateTime(job.scope.sentFrom) }} —
                    {{ formatDateTime(job.scope.sentTo) }}</span
                  >
                </td>
                <td>{{ job.recordCount }}</td>
                <td>
                  <StatusBadge domain="dataExport" :status="job.status" />
                </td>
                <td>
                  <button
                    v-if="job.status === 'ready'"
                    class="button tiny secondary"
                    type="button"
                    :disabled="
                      !session.sensitiveActive ||
                      exportDownloadBusyIds.has(job.id)
                    "
                    :aria-busy="exportDownloadBusyIds.has(job.id)"
                    @click="downloadExport(job)"
                  >
                    <Download :size="14" />{{
                      exportDownloadBusyIds.has(job.id) ? "下载中…" : "下载"
                    }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <CursorPagination
          :page="exportPager.pageNumber.value"
          :item-count="exportJobs.length"
          :busy="exportPager.busy.value"
          :has-previous="exportPager.hasPrevious.value"
          :has-next="exportPager.hasNext.value"
          @previous="changePage(exportPager.previous)"
          @next="changePage(exportPager.next)"
        />
      </section>
    </div>
  </main>
  <AdminDetailDialog v-if="quoteOpen" title="引用消息详情" @close="closeQuote">
    <p v-if="quoteBusy">正在读取…</p>
    <p v-else-if="quoteError" role="alert">{{ quoteError }}</p>
    <template v-else-if="quotedMessage">
      <p class="muted">
        {{ quotedMessage.senderId || "未知发送者" }} ·
        {{ formatDateTime(quotedMessage.sentAt) }}
      </p>
      <p v-if="quotedMessage.contentRedactedAt">内容已按保留策略清理</p>
      <div
        v-else-if="revisionLabel(quotedMessage.revisionState)"
        class="message-revision-body"
      >
        <span class="message-revision-badge">{{
          revisionLabel(quotedMessage.revisionState)
        }}</span>
        <template v-if="quotedMessage.retractedBody != null">
          <p class="muted">撤回前留存正文 · 仅管理页可见</p>
          <p>{{ quotedMessage.retractedBody || "【空正文】" }}</p>
        </template>
        <p
          v-else-if="
            quotedMessage.revisionState === 'retracted' ||
            quotedMessage.revisionState === 'partial'
          "
          class="muted"
        >
          原文未保留
        </p>
      </div>
      <p v-else style="white-space: pre-wrap; overflow-wrap: anywhere">
        {{ quotedMessage.body || "非文本消息" }}
      </p>
    </template>
  </AdminDetailDialog>
  <Teleport to="body">
    <ModalShell
      v-if="mediaMessage"
      labelledby="message-media-title"
      @close="closeMessageMedia"
    >
      <section class="message-media-dialog">
        <header class="message-media-dialog-head">
          <div>
            <p class="card-kicker">图片归档</p>
            <h2 id="message-media-title">图片与 AI 摘要</h2>
            <span>
              {{ mediaMessage.chatDisplayName || mediaMessage.providerChatId }}
              · {{ formatDateTime(mediaMessage.sentAt) }}
            </span>
          </div>
          <div class="message-media-dialog-actions">
            <button
              class="icon-button"
              type="button"
              :disabled="mediaBusy"
              title="刷新摘要状态"
              aria-label="刷新摘要状态"
              @click="loadMessageMedia"
            >
              <RefreshCw :size="17" :class="{ 'button-spinner': mediaBusy }" />
            </button>
            <button
              class="icon-button"
              type="button"
              title="关闭"
              aria-label="关闭图片详情"
              @click="closeMessageMedia"
            >
              <X :size="18" />
            </button>
          </div>
        </header>
        <div class="message-media-dialog-body">
          <div v-if="mediaError" class="message-media-alert">
            {{ mediaError }}
          </div>
          <div v-if="mediaBusy && !mediaDetail" class="empty-panel compact">
            <RefreshCw :size="22" class="button-spinner" />
            <strong>正在读取图片状态</strong>
          </div>
          <div
            v-else-if="mediaDetail && !mediaDetail.items.length"
            class="empty-panel compact"
          >
            <Images :size="24" />
            <strong>没有可查看的图片</strong>
            <span>图片可能已经按消息保留策略清理。</span>
          </div>
          <div v-else-if="mediaDetail" class="message-media-grid">
            <article
              v-for="item in mediaDetail.items"
              :key="item.attachmentRef"
              class="message-media-item"
            >
              <div class="message-media-preview">
                <img
                  v-if="!failedMediaPreviews.has(item.attachmentRef)"
                  :src="item.previewUrl"
                  :alt="item.label"
                  @error="failedMediaPreviews.add(item.attachmentRef)"
                />
                <div v-else>
                  <Images :size="28" />
                  <span>原图预览不可用</span>
                </div>
              </div>
              <div class="message-media-copy">
                <header>
                  <div>
                    <span>{{ enumLabel("mediaSource", item.sourceType) }}</span>
                    <h3>{{ item.fileName || item.label }}</h3>
                  </div>
                  <span class="summary-state" :class="item.summaryStatus">{{
                    imageSummaryStatusLabel(item.summaryStatus)
                  }}</span>
                </header>
                <p class="message-media-meta">
                  {{ item.declaredMimeType || "图片类型未知" }} ·
                  {{ formatMediaBytes(item.sizeBytes) }}
                </p>
                <div v-if="item.summary" class="message-media-summary">
                  <span
                    >AI 摘要 ·
                    {{
                      item.resultOrigin === "cache"
                        ? "缓存复用"
                        : item.resultOrigin === "model"
                          ? "模型生成"
                          : "历史记录"
                    }}</span
                  >
                  <p>{{ item.summary }}</p>
                </div>
                <p v-else class="message-media-status-copy">
                  {{ imageSummaryStatusDescription(item.summaryStatus) }}
                </p>
                <dl class="message-media-diagnostics">
                  <div>
                    <dt>
                      {{
                        item.resultOrigin === "cache"
                          ? "原摘要 Provider"
                          : "Provider"
                      }}
                    </dt>
                    <dd>{{ item.providerName || "—" }}</dd>
                  </div>
                  <div>
                    <dt>
                      {{
                        item.resultOrigin === "cache" ? "原摘要模型" : "模型"
                      }}
                    </dt>
                    <dd>{{ item.model || "—" }}</dd>
                  </div>
                  <div>
                    <dt>耗时</dt>
                    <dd>
                      {{
                        item.durationMs === null ? "—" : `${item.durationMs} ms`
                      }}
                    </dd>
                  </div>
                  <div>
                    <dt>任务尝试</dt>
                    <dd>{{ item.attemptCount }}</dd>
                  </div>
                  <div>
                    <dt>模型调用次数</dt>
                    <dd>{{ item.providerAttemptCount ?? "—" }}</dd>
                  </div>
                  <div v-if="item.generatedAt">
                    <dt>
                      {{
                        item.resultOrigin === "cache"
                          ? "原始生成时间"
                          : "生成时间"
                      }}
                    </dt>
                    <dd>{{ formatDateTime(item.generatedAt) }}</dd>
                  </div>
                  <div v-if="item.reusedAt">
                    <dt>复用时间</dt>
                    <dd>{{ formatDateTime(item.reusedAt) }}</dd>
                  </div>
                </dl>
                <div
                  v-if="item.routeTraces.length"
                  class="message-media-route-traces"
                >
                  <strong>路由决策</strong>
                  <article v-for="trace in item.routeTraces" :key="trace.id">
                    <p>
                      {{ trace.routeName || "路由不可用" }} · v{{
                        trace.routeVersion ?? "—"
                      }}
                      · {{ mediaRoutePhaseLabel(trace.phase) }}
                    </p>
                    <span
                      v-for="(candidate, index) in trace.candidateDecisions"
                      :key="candidate.providerId + ':' + index"
                      class="message-media-route-candidate"
                    >
                      #{{ candidate.configuredPosition }}
                      {{ candidate.providerName || candidate.providerId }}：
                      {{ mediaRouteReasonLabel(candidate.reason) }}
                      <template v-if="candidate.imageInputConfigured !== null">
                        · 图片配置
                        {{ candidate.imageInputConfigured ? "开启" : "关闭" }}
                        / 探测 {{ candidate.imageInputProbe || "unknown" }}
                      </template>
                    </span>
                  </article>
                </div>
                <p v-else class="message-media-status-copy">
                  {{
                    item.resultOrigin === "cache"
                      ? "本次摘要来自同聊天图片的缓存复用。"
                      : item.resultOrigin === "model"
                        ? "当前任务暂无路由记录。"
                        : "历史任务未记录路由决策，不使用当前配置反推。"
                  }}
                </p>
                <code v-if="item.errorCode" class="message-media-error">{{
                  item.errorCode
                }}</code>
              </div>
            </article>
          </div>
        </div>
      </section>
    </ModalShell>
  </Teleport>
  <!-- Last in the template: a toast raised as a dialog closes (e.g. the member
    editor failing to load) must not be placed into that closing dialog. -->
  <DismissibleMessage
    v-if="message"
    :error="messageIsError"
    @close="message = ''"
    >{{ message }}</DismissibleMessage
  >
</template>

<style scoped>
.memory-health-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.memory-health-trigger {
  padding: 2px 4px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
}
.memory-health-trigger:hover {
  background: var(--bubblepilot-neutral-bg);
}
.memory-health-trigger:focus-visible {
  outline: 2px solid var(--bubblepilot-accent);
  outline-offset: 2px;
}
.message-quote,
.message-revision-body {
  margin: 12px 0;
  padding: 12px 16px;
  border-left: 3px solid;
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.message-quote {
  border-left-color: #95a7bd;
  background: #f1f4f8;
}
.message-revision-body {
  border-left-color: #d6cbb8;
  background: #f7f3ec;
}
.message-quote p {
  white-space: pre-wrap;
  margin: 6px 0;
}
.message-revision-body p {
  margin: 8px 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.message-revision-badge {
  display: inline-flex;
  padding: 3px 9px;
  border: 1px solid currentColor;
  border-radius: 999px;
  color: var(--bubblepilot-muted, #776d60);
  font-size: 12px;
  line-height: 1.5;
}
</style>
