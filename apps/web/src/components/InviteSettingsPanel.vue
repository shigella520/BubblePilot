<script setup lang="ts">
import {
  Ban,
  Check,
  Copy,
  Download,
  ExternalLink,
  Clock3,
  History,
  Image as ImageIcon,
  LockKeyhole,
  Settings2,
  UserRoundPlus,
  QrCode,
  RefreshCw,
  RotateCw,
  Save,
  Trash2,
  Upload,
  X,
} from "@lucide/vue";
import { computed, onMounted, reactive, ref, watch } from "vue";

import { useAsyncFeedback } from "../composables/useAsyncFeedback";
import { apiRequest, errorMessage, jsonBody } from "../services/api";
import { useSessionStore } from "../stores/session";
import { confirmAction } from "../services/confirm";
import ModalShell from "./ModalShell.vue";
import {
  renderInviteCardBlob,
  renderInviteCardPng,
} from "../utils/invite-card-canvas";
import { renderQrSvg } from "../utils/qr-svg";
import DismissibleMessage from "./DismissibleMessage.vue";

interface InviteSettingsView {
  enabled: boolean;
  publicBaseUrl: string | null;
  botImessageAddress: string | null;
  botDisplayName: string;
  vcardName: string | null;
  botTagline: string;
  botAvatarDataUrl: string | null;
  privacyNotice: string;
  welcomeMessageTemplate: string;
  brandFooterText: string;
  brandFooterUrl: string | null;
  defaultExpiryHours: number;
  version: number;
  updatedAt: string;
}

type InviteStatus = "pending" | "activated" | "revoked" | "expired";
type WelcomeDeliveryStatus =
  "pending" | "sending" | "confirmed" | "failed" | "unknown";

interface InviteRecordView {
  id: string;
  label: string | null;
  status: InviteStatus;
  inviteUrl: string | null;
  activationCodeHint: string;
  workflowId: string;
  workflowName: string | null;
  workflowBotNickname: string | null;
  triggerId: string | null;
  triggerName: string | null;
  enableLongTermMemory: boolean;
  inviteeName: string | null;
  inviteeClaimedAt: string | null;
  expiresAt: string;
  activatedAt: string | null;
  activatedChatId: string | null;
  activatedChatName: string | null;
  welcomeDeliveryStatus: WelcomeDeliveryStatus;
  welcomeErrorCode: string | null;
  welcomeSentAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface WorkflowOption {
  id: string;
  name: string;
  status?: string;
  botNickname?: string | null;
}

interface TriggerOption {
  id: string;
  name: string;
  workflowId: string;
}

const session = useSessionStore();
const busy = ref(false);
const saveBusy = ref(false);
const createBusy = ref(false);
const actionBusyId = ref<string | null>(null);
const loadError = ref("");
const { message, messageIsError, clear, showError, run } = useAsyncFeedback();

const configuring = ref(false);
const listError = ref("");
const optionsError = ref("");
const listBusy = ref(false);
let listRequest = 0;
const settings = ref<InviteSettingsView | null>(null);
const invites = ref<InviteRecordView[]>([]);
const workflows = ref<WorkflowOption[]>([]);
const triggers = ref<TriggerOption[]>([]);
const statusFilter = ref<"" | InviteStatus>("");
const copiedKey = ref<string | null>(null);
const copiedImageKey = ref<string | null>(null);
const copyImageBusy = ref(false);
const qrInvite = ref<InviteRecordView | null>(null);

const settingsForm = reactive({
  enabled: false,
  publicBaseUrl: "",
  botImessageAddress: "",
  botDisplayName: "BubblePilot 助理",
  vcardName: "",
  botTagline: "一个住在你 iMessage 里的私人助理",
  botAvatarDataUrl: null as string | null,
  privacyNotice: "",
  welcomeMessageTemplate: "",
  brandFooterText: "Powered by BubblePilot",
  brandFooterUrl: "",
  defaultExpiryHours: 72,
});

const createForm = reactive({
  label: "",
  workflowId: "",
  triggerId: "",
  enableLongTermMemory: true,
  expiresInHours: 72,
});

const filteredTriggers = computed(() =>
  triggers.value.filter((t) => t.workflowId === createForm.workflowId),
);

const selectedWorkflow = computed(() =>
  workflows.value.find((w) => w.id === createForm.workflowId),
);

const selectedRoleName = computed(
  () =>
    selectedWorkflow.value?.botNickname?.trim() ||
    settings.value?.botDisplayName ||
    "助理",
);

const effectiveVCardPreviewName = computed(
  () => settings.value?.vcardName?.trim() || selectedRoleName.value,
);

watch(
  () => createForm.workflowId,
  () => {
    const first = filteredTriggers.value[0];
    createForm.triggerId = first ? first.id : "";
  },
);

const ready = computed(() =>
  Boolean(
    settings.value?.enabled &&
    settings.value.publicBaseUrl &&
    settings.value.botImessageAddress,
  ),
);
const canCreateInvite = computed(
  () =>
    session.sensitiveActive &&
    ready.value &&
    Boolean(createForm.workflowId) &&
    !saveBusy.value &&
    !busy.value,
);
const welcomePreview = computed(() =>
  settingsForm.welcomeMessageTemplate
    .replaceAll("{{name}}", "小禾")
    .replaceAll("{{botName}}", settingsForm.botDisplayName.trim() || "助理")
    .trim(),
);

const qrSrc = computed(() => {
  const url = qrInvite.value?.inviteUrl;
  if (!url) return null;
  try {
    return (
      "data:image/svg+xml;charset=utf-8," + encodeURIComponent(renderQrSvg(url))
    );
  } catch {
    return null;
  }
});

function applySettings(value: InviteSettingsView) {
  settings.value = value;
  settingsForm.enabled = value.enabled;
  settingsForm.publicBaseUrl = value.publicBaseUrl ?? "";
  settingsForm.botImessageAddress = value.botImessageAddress ?? "";
  settingsForm.botDisplayName = value.botDisplayName;
  settingsForm.vcardName = value.vcardName ?? "";
  settingsForm.botTagline = value.botTagline;
  settingsForm.botAvatarDataUrl = value.botAvatarDataUrl;
  settingsForm.privacyNotice = value.privacyNotice;
  settingsForm.welcomeMessageTemplate = value.welcomeMessageTemplate;
  settingsForm.brandFooterText = value.brandFooterText;
  settingsForm.brandFooterUrl = value.brandFooterUrl ?? "";
  settingsForm.defaultExpiryHours = value.defaultExpiryHours;
  createForm.expiresInHours = value.defaultExpiryHours;
}

async function loadInvitesOnly() {
  const qs = statusFilter.value
    ? `?status=${statusFilter.value}&limit=50`
    : "?limit=50";
  const request = ++listRequest;
  listBusy.value = true;
  listError.value = "";
  try {
    const rows = await apiRequest<InviteRecordView[]>(`/api/v1/invites${qs}`);
    if (request === listRequest) invites.value = rows;
  } catch (cause) {
    if (request === listRequest) listError.value = errorMessage(cause);
  } finally {
    if (request === listRequest) listBusy.value = false;
  }
}

async function loadOptions() {
  optionsError.value = "";
  try {
    const [loadedWorkflows, loadedTriggers] = await Promise.all([
      apiRequest<WorkflowOption[]>("/api/v1/workflows"),
      apiRequest<TriggerOption[]>("/api/v1/triggers"),
    ]);
    workflows.value = loadedWorkflows;
    triggers.value = loadedTriggers;
    createForm.workflowId = loadedWorkflows[0]?.id ?? "";
  } catch (cause) {
    optionsError.value = errorMessage(cause);
  }
}

async function load() {
  if (busy.value) return;
  busy.value = true;
  clear();
  loadError.value = "";
  try {
    applySettings(
      await apiRequest<InviteSettingsView>("/api/v1/invites/settings"),
    );
    configuring.value = !ready.value;
    await Promise.all([loadOptions(), loadInvitesOnly()]);
  } catch (e) {
    loadError.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

function saveSettings() {
  if (!settings.value || !session.sensitiveActive) return;
  const expectedVersion = settings.value.version;
  return run(
    saveBusy,
    async () => {
      const updated = await apiRequest<InviteSettingsView>(
        "/api/v1/invites/settings",
        {
          method: "PUT",
          body: jsonBody({
            enabled: settingsForm.enabled,
            publicBaseUrl: settingsForm.publicBaseUrl.trim() || null,
            botImessageAddress: settingsForm.botImessageAddress.trim() || null,
            botDisplayName: settingsForm.botDisplayName.trim(),
            vcardName: settingsForm.vcardName.trim() || null,
            botTagline: settingsForm.botTagline.trim(),
            botAvatarDataUrl: settingsForm.botAvatarDataUrl,
            privacyNotice: settingsForm.privacyNotice.trim(),
            welcomeMessageTemplate: settingsForm.welcomeMessageTemplate.trim(),
            brandFooterText: settingsForm.brandFooterText.trim(),
            brandFooterUrl: settingsForm.brandFooterUrl.trim() || null,
            defaultExpiryHours: Number(settingsForm.defaultExpiryHours),
            expectedVersion,
          }),
        },
      );
      applySettings(updated);
      configuring.value = !ready.value;
      await loadInvitesOnly();
    },
    { successMessage: "邀请引导配置已保存。" },
  );
}

function createInvite() {
  if (!canCreateInvite.value) return;
  return run(createBusy, async () => {
    const created = await apiRequest<InviteRecordView>("/api/v1/invites", {
      method: "POST",
      body: jsonBody({
        label: createForm.label.trim() || null,
        workflowId: createForm.workflowId,
        triggerId: createForm.triggerId || null,
        enableLongTermMemory: createForm.enableLongTermMemory,
        expiresInHours: Number(createForm.expiresInHours),
      }),
    });
    createForm.label = "";
    if (created.inviteUrl) qrInvite.value = created;
    else showError("邀请已生成，但链接不可用。请检查公开访问域名。");
    await loadInvitesOnly();
  });
}

async function revokeInvite(item: InviteRecordView) {
  if (!session.sensitiveActive || actionBusyId.value) return;
  const active = item.status === "activated";
  const confirmed = await confirmAction(
    active
      ? "将关闭该私聊的监听，并移除本次邀请添加的触发器白名单。此操作无法撤销。"
      : "撤销后，已发出的链接和二维码将立即失效。",
    {
      title: `撤销「${item.label || "未命名邀请"}」？`,
      confirmText: active ? "停用并撤销" : "撤销邀请",
      danger: true,
    },
  );
  if (!confirmed) return;
  if (!session.sensitiveActive || actionBusyId.value) return;
  actionBusyId.value = item.id;
  clear();
  try {
    await apiRequest<InviteRecordView>(`/api/v1/invites/${item.id}/revoke`, {
      method: "POST",
    });
    if (qrInvite.value?.id === item.id) qrInvite.value = null;
    await loadInvitesOnly();
  } catch (e) {
    showError(e);
  } finally {
    actionBusyId.value = null;
  }
}

async function deleteInvite(item: InviteRecordView) {
  if (!session.sensitiveActive || actionBusyId.value) return;
  const confirmed = await confirmAction(
    "删除后该邀请记录将从列表移除，相关审计日志仍会保留。此操作无法撤销。",
    {
      title: `删除「${item.label || "未命名邀请"}」？`,
      confirmText: "删除记录",
      danger: true,
    },
  );
  if (!confirmed) return;
  if (!session.sensitiveActive || actionBusyId.value) return;
  actionBusyId.value = item.id;
  clear();
  try {
    await apiRequest<{ deleted: true; id: string }>(
      `/api/v1/invites/${item.id}`,
      { method: "DELETE" },
    );
    if (qrInvite.value?.id === item.id) qrInvite.value = null;
    await loadInvitesOnly();
  } catch (e) {
    showError(e);
  } finally {
    actionBusyId.value = null;
  }
}

async function retryWelcome(item: InviteRecordView) {
  if (!session.sensitiveActive || actionBusyId.value) return;
  actionBusyId.value = item.id;
  clear();
  try {
    await apiRequest<InviteRecordView>(
      `/api/v1/invites/${item.id}/retry-welcome`,
      { method: "POST" },
    );
    await loadInvitesOnly();
  } catch (e) {
    showError(e);
  } finally {
    actionBusyId.value = null;
  }
}

async function copyText(item: InviteRecordView) {
  if (!item.inviteUrl) return;
  try {
    await navigator.clipboard.writeText(item.inviteUrl);
  } catch {
    qrInvite.value = item;
    showError("浏览器无法自动复制，请选中二维码下方的链接手动复制。");
    return;
  }
  const key = item.id;
  copiedKey.value = key;
  setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = null;
  }, 1600);
}

function buildInviteCardInput(item: InviteRecordView, qr: string) {
  const roleName =
    item.workflowBotNickname?.trim() ||
    settings.value?.botDisplayName ||
    "助理";
  const safeRole = roleName
    .replaceAll(/[/\\:*?"<>|\s]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  return {
    filename: `bubblepilot-invite-${safeRole || item.id.slice(0, 8)}.png`,
    input: {
      qrSrc: qr,
      iconSrc: settings.value?.botAvatarDataUrl || "/invite/brand-icon.png",
      isCustomAvatar: Boolean(settings.value?.botAvatarDataUrl),
      roleName,
      tagline:
        settings.value?.botTagline || "一个住在你 iMessage 里的私人 AI 助理",
      expiresText: `${formatTime(item.expiresAt)} 前有效`,
      brandFooterText:
        settings.value?.brandFooterText || "Powered by BubblePilot",
    },
  };
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

async function copyQrCard() {
  const item = qrInvite.value;
  if (!item || !qrSrc.value || copyImageBusy.value) return;
  const { filename, input } = buildInviteCardInput(item, qrSrc.value);
  copyImageBusy.value = true;
  clear();
  // Create the Blob promise synchronously inside the click handler so
  // macOS/iOS Safari retains user-gesture activation for ClipboardItem.
  const blobPromise = renderInviteCardBlob(input);
  try {
    if (
      typeof ClipboardItem !== "undefined" &&
      typeof navigator.clipboard?.write === "function"
    ) {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blobPromise }),
      ]);
      const key = item.id;
      copiedImageKey.value = key;
      setTimeout(() => {
        if (copiedImageKey.value === key) copiedImageKey.value = null;
      }, 1800);
      return;
    }
    const blob = await blobPromise;
    triggerBlobDownload(blob, filename);
    showError("当前浏览器不支持直接复制图片，已为你下载邀请卡片。");
  } catch {
    try {
      const blob = await blobPromise;
      triggerBlobDownload(blob, filename);
      showError("浏览器限制写入剪贴板图片，已自动为你下载邀请卡片。");
    } catch {
      showError("邀请卡片图片生成失败，请复制链接分享。");
    }
  } finally {
    copyImageBusy.value = false;
  }
}

async function downloadQrPng() {
  const item = qrInvite.value;
  if (!item || !qrSrc.value) return;
  const { filename, input } = buildInviteCardInput(item, qrSrc.value);
  try {
    const dataUrl = await renderInviteCardPng(input);
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = filename;
    a.click();
  } catch {
    showError("邀请卡片图片生成失败，请复制链接分享。");
  }
}

function handleAvatarFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const size = 160;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
      settingsForm.botAvatarDataUrl = canvas.toDataURL("image/jpeg", 0.85);
    };
    img.src = typeof reader.result === "string" ? reader.result : "";
  };
  reader.readAsDataURL(file);
  input.value = "";
}

function statusLabel(status: InviteStatus): string {
  switch (status) {
    case "pending":
      return "待激活";
    case "activated":
      return "已激活";
    case "revoked":
      return "已撤销";
    case "expired":
      return "已过期";
  }
}

function statusClass(status: InviteStatus): string {
  switch (status) {
    case "activated":
      return "healthy";
    case "pending":
      return "info";
    case "revoked":
      return "danger";
    case "expired":
      return "muted";
  }
}

function welcomeLabel(status: WelcomeDeliveryStatus): string {
  switch (status) {
    case "confirmed":
      return "欢迎语已送达";
    case "sending":
      return "欢迎语发送中";
    case "failed":
      return "欢迎语发送失败";
    case "unknown":
      return "欢迎语状态未知";
    default:
      return "待发送欢迎语";
  }
}

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

watch(statusFilter, () => {
  invites.value = [];
  void loadInvitesOnly();
});

onMounted(load);
</script>

<template>
  <section id="invites" class="admin-panel invite-panel">
    <div class="panel-head">
      <div>
        <div class="heading">
          <h2>iMessage 邀请管理</h2>
          <span
            v-if="settings"
            class="table-status"
            :class="ready ? 'healthy' : 'warning'"
            >{{ ready ? "已启用" : "未启用" }}</span
          >
        </div>
        <p class="panel-description">
          每份邀请仅限一人使用，受邀人通过 iMessage 发送口令后激活。
        </p>
      </div>
      <div class="tools">
        <button
          class="button secondary settings-toggle"
          :aria-expanded="configuring"
          aria-controls="invite-config"
          :disabled="!settings || saveBusy"
          @click="configuring = !configuring"
        >
          <Settings2 :size="16" />{{ configuring ? "收起配置" : "邀请配置" }}
        </button>
        <button
          class="button secondary"
          aria-label="刷新邀请记录"
          title="刷新邀请记录"
          :disabled="busy || listBusy"
          @click="settings ? loadInvitesOnly() : load()"
        >
          <RefreshCw :size="16" :class="{ spinning: busy || listBusy }" />
        </button>
      </div>
    </div>
    <div v-if="!session.sensitiveActive" class="notice">
      <span>修改配置或管理邀请前，请先完成敏感操作验证。</span>
      <button class="button secondary small" @click="session.requestUnlock()">
        <LockKeyhole :size="14" />验证身份
      </button>
    </div>
    <DismissibleMessage v-if="loadError" error inline @close="loadError = ''">
      {{ loadError }}
    </DismissibleMessage>
    <DismissibleMessage
      v-if="message"
      :error="messageIsError"
      @close="message = ''"
    >
      {{ message }}
    </DismissibleMessage>

    <!-- Global Invite Settings -->
    <form
      v-show="configuring"
      id="invite-config"
      class="invite-block"
      @submit.prevent="saveSettings"
    >
      <div class="invite-subhead">
        <h3>邀请配置</h3>
        <label class="invite-switch">
          <input
            v-model="settingsForm.enabled"
            type="checkbox"
            :disabled="saveBusy || !settings || !session.sensitiveActive"
          />
          <span>启用公开邀请</span>
        </label>
      </div>

      <div class="invite-grid">
        <label>
          <span>公开访问域名</span>
          <input
            v-model="settingsForm.publicBaseUrl"
            :required="settingsForm.enabled"
            maxlength="300"
            type="url"
            placeholder="https://bp.example.com"
            :disabled="saveBusy || !settings"
          />
        </label>
        <label>
          <span>iMessage 账号（Apple ID 或手机号）</span>
          <input
            v-model="settingsForm.botImessageAddress"
            :required="settingsForm.enabled"
            maxlength="200"
            type="text"
            placeholder="assistant@icloud.com"
            :disabled="saveBusy || !settings"
          />
        </label>
        <label>
          <span>默认角色展示名（工作流未设置角色名时兜底）</span>
          <input
            v-model="settingsForm.botDisplayName"
            required
            type="text"
            maxlength="80"
            placeholder="BubblePilot 助理"
            :disabled="saveBusy || !settings"
          />
        </label>
        <label>
          <span>通讯录名片（VCF）名称（留空默认取工作流角色名）</span>
          <input
            v-model="settingsForm.vcardName"
            type="text"
            maxlength="80"
            placeholder="留空默认使用所选工作流的角色名"
            :disabled="saveBusy || !settings"
          />
        </label>
        <label>
          <span>默认邀请有效期（小时）</span>
          <input
            v-model.number="settingsForm.defaultExpiryHours"
            type="number"
            min="1"
            max="720"
            :disabled="saveBusy || !settings"
          />
        </label>
      </div>

      <label>
        <span>一句话简介（引导页与链接预览）</span>
        <input
          v-model="settingsForm.botTagline"
          type="text"
          maxlength="200"
          :disabled="saveBusy || !settings"
        />
      </label>

      <div class="avatar-row">
        <div class="avatar-preview">
          <img
            :src="settingsForm.botAvatarDataUrl || '/invite/brand-icon.png'"
            alt="角色头像预览"
          />
        </div>
        <div class="avatar-actions">
          <label class="button secondary">
            <Upload :size="15" />上传头像
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              :disabled="saveBusy || !session.sensitiveActive"
              @change="handleAvatarFile"
            />
          </label>
          <button
            v-if="settingsForm.botAvatarDataUrl"
            type="button"
            class="button secondary"
            :disabled="saveBusy || !session.sensitiveActive"
            @click="settingsForm.botAvatarDataUrl = null"
          >
            恢复默认图标
          </button>
        </div>
        <small
          >未上传时默认使用 BubblePilot 官方图标；上传自动裁切为 160 × 160
          像素</small
        >
      </div>

      <label>
        <span
          >激活欢迎语（支持 &#123;&#123;name&#125;&#125; 和
          &#123;&#123;botName&#125;&#125;）</span
        >
        <textarea
          v-model="settingsForm.welcomeMessageTemplate"
          rows="4"
          :disabled="saveBusy || !settings"
        />
        <small>
          系统自动发送，不消耗 AI Token。下一条消息开始进入工作流。
        </small>
      </label>
      <details class="preview">
        <summary>预览欢迎语（以「小禾」为例）</summary>
        <p>{{ welcomePreview }}</p>
      </details>

      <label>
        <span>公开引导页隐私说明</span>
        <textarea
          v-model="settingsForm.privacyNotice"
          rows="2"
          :disabled="saveBusy || !settings"
        />
      </label>

      <div class="invite-grid">
        <label>
          <span>页脚品牌署名</span>
          <input
            v-model="settingsForm.brandFooterText"
            type="text"
            maxlength="120"
            :disabled="saveBusy || !settings"
          />
        </label>
        <label>
          <span>页脚主页链接（可选）</span>
          <input
            v-model="settingsForm.brandFooterUrl"
            type="url"
            placeholder="https://bubblepilot-doc.jianyutan.com"
            :disabled="saveBusy || !settings"
          />
        </label>
      </div>

      <div class="form-actions">
        <button
          class="button primary"
          type="submit"
          :disabled="saveBusy || !settings || !session.sensitiveActive"
          :aria-busy="saveBusy"
        >
          <Save :size="16" />保存邀请配置
        </button>
      </div>
    </form>

    <!-- Create Single-Use Invite -->
    <form
      v-if="ready"
      class="invite-block create"
      @submit.prevent="createInvite"
    >
      <div class="invite-subhead">
        <h3><UserRoundPlus :size="19" />发起邀请</h3>
        <span class="role-name">
          角色 · {{ selectedRoleName }} · 名片
          {{ effectiveVCardPreviewName }}.vcf
        </span>
      </div>
      <div class="invite-grid">
        <label>
          <span>邀请备注（仅管理员可见）</span>
          <input
            v-model="createForm.label"
            type="text"
            maxlength="120"
            placeholder="可选，方便日后查找"
            :disabled="createBusy"
          />
        </label>
        <label>
          <span>绑定工作流</span>
          <select v-model="createForm.workflowId" :disabled="createBusy">
            <option v-if="workflows.length === 0" value="">暂无工作流</option>
            <option v-for="w in workflows" :key="w.id" :value="w.id">
              {{ w.name }}
            </option>
          </select>
        </label>
        <label>
          <span>关联触发器</span>
          <select v-model="createForm.triggerId" :disabled="createBusy">
            <option value="">使用全局触发器</option>
            <option v-for="t in filteredTriggers" :key="t.id" :value="t.id">
              {{ t.name }}
            </option>
          </select>
        </label>
        <label>
          <span>有效期</span>
          <select
            v-model.number="createForm.expiresInHours"
            :disabled="createBusy"
          >
            <option
              v-if="
                settings &&
                ![24, 72, 168, 720].includes(settings.defaultExpiryHours)
              "
              :value="settings.defaultExpiryHours"
            >
              {{ settings.defaultExpiryHours }} 小时
            </option>
            <option :value="24">24 小时</option>
            <option :value="72">3 天</option>
            <option :value="168">7 天</option>
            <option :value="720">30 天</option>
          </select>
        </label>
      </div>

      <div class="create-actions">
        <label class="invite-switch">
          <input
            v-model="createForm.enableLongTermMemory"
            type="checkbox"
            :disabled="createBusy"
          />
          <span>激活后开启私聊长期检索</span>
        </label>

        <div class="form-actions">
          <button
            class="button primary"
            type="submit"
            :disabled="!canCreateInvite || createBusy"
            :aria-busy="createBusy"
          >
            <QrCode :size="17" />生成邀请
          </button>
        </div>
      </div>
      <div v-if="optionsError" class="notice" role="alert">
        {{ optionsError
        }}<button
          type="button"
          class="button secondary small"
          @click="loadOptions"
        >
          重新加载工作流和触发器
        </button>
      </div>
      <small v-else-if="!busy && !workflows.length"
        >暂无可用工作流，请先创建工作流或重新加载页面。</small
      >
    </form>
    <p v-else-if="settings" class="notice">
      请先启用公开邀请，填写公开访问域名和 iMessage 账号并保存。
    </p>

    <!-- Invite History -->
    <div v-if="settings" class="history">
      <div class="invite-subhead">
        <h3>
          <History :size="19" />邀请记录
          <small v-if="!listBusy && !listError"
            >最近 {{ invites.length }} 条</small
          >
        </h3>
        <select
          v-model="statusFilter"
          class="filter-select"
          aria-label="按状态筛选"
        >
          <option value="">全部状态</option>
          <option value="pending">待激活</option>
          <option value="activated">已激活</option>
          <option value="expired">已过期</option>
          <option value="revoked">已撤销</option>
        </select>
      </div>

      <div v-if="listError" class="notice" role="alert">
        {{ listError
        }}<button class="button secondary small" @click="loadInvitesOnly">
          重试
        </button>
      </div>
      <p
        v-else-if="listBusy && !invites.length"
        class="panel-description"
        role="status"
      >
        正在加载邀请记录…
      </p>
      <p v-else-if="!invites.length" class="panel-description">
        {{
          statusFilter
            ? "该状态下暂无邀请。"
            : "暂无邀请记录。生成邀请后，可在这里查看激活状态。"
        }}
      </p>
      <div v-else class="invite-list">
        <article v-for="item in invites" :key="item.id" class="invite-card">
          <header class="invite-card-head">
            <div class="invite-card-title">
              <strong>{{ item.label || "未命名邀请" }}</strong>
              <span class="table-status" :class="statusClass(item.status)">
                {{ statusLabel(item.status) }}
              </span>
              <span
                v-if="item.status === 'activated'"
                class="table-status"
                :class="
                  item.welcomeDeliveryStatus === 'confirmed'
                    ? 'healthy'
                    : item.welcomeDeliveryStatus === 'failed'
                      ? 'danger'
                      : 'muted'
                "
              >
                {{ welcomeLabel(item.welcomeDeliveryStatus) }}
              </span>
            </div>
            <div class="invite-card-actions">
              <button
                v-if="item.status === 'pending' && item.inviteUrl"
                type="button"
                class="button secondary small"
                @click="qrInvite = item"
              >
                <QrCode :size="14" />二维码
              </button>
              <button
                v-if="item.status === 'pending' && item.inviteUrl"
                type="button"
                class="button secondary small"
                @click="copyText(item)"
              >
                <Check v-if="copiedKey === item.id" :size="14" />
                <Copy v-else :size="14" />
                {{ copiedKey === item.id ? "已复制" : "复制链接" }}
              </button>
              <button
                v-if="
                  item.status === 'activated' &&
                  item.welcomeDeliveryStatus === 'failed'
                "
                type="button"
                class="button secondary small"
                :disabled="!session.sensitiveActive || !!actionBusyId"
                @click="retryWelcome(item)"
              >
                <RotateCw :size="14" />重发欢迎语
              </button>
              <button
                v-if="item.status === 'pending' || item.status === 'activated'"
                type="button"
                class="button small danger-ghost"
                :disabled="!session.sensitiveActive || !!actionBusyId"
                @click="revokeInvite(item)"
              >
                <Ban :size="14" />{{
                  item.status === "activated" ? "停用并撤销" : "撤销"
                }}
              </button>
              <button
                v-if="item.status === 'revoked' || item.status === 'expired'"
                type="button"
                class="button small danger-ghost"
                :disabled="!session.sensitiveActive || !!actionBusyId"
                @click="deleteInvite(item)"
              >
                <Trash2 :size="14" />删除
              </button>
            </div>
          </header>

          <div class="invite-meta">
            <span
              >{{ item.workflowName || item.workflowId
              }}{{
                item.workflowBotNickname ? ` · ${item.workflowBotNickname}` : ""
              }}</span
            >
            <span v-if="item.inviteeName">称呼 · {{ item.inviteeName }}</span>
            <span v-if="item.status === 'activated'"
              >激活于 {{ formatTime(item.activatedAt) }}</span
            >
            <span v-else-if="item.status === 'revoked'"
              >撤销于 {{ formatTime(item.revokedAt) }}</span
            >
            <span v-else>{{ formatTime(item.expiresAt) }} 到期</span>
          </div>
          <details>
            <summary>邀请详情</summary>
            <div class="invite-meta">
              <span>触发器 · {{ item.triggerName || "全局触发器" }}</span>
              <span
                >口令提示 · <code>#{{ item.activationCodeHint }}</code></span
              >
              <span v-if="item.activatedChatName"
                >绑定私聊 · {{ item.activatedChatName }}</span
              >
              <span>创建于 {{ formatTime(item.createdAt) }}</span>
              <span>到期于 {{ formatTime(item.expiresAt) }}</span>
              <span v-if="item.activatedAt"
                >激活于 {{ formatTime(item.activatedAt) }}</span
              >
            </div>
          </details>
        </article>
      </div>
    </div>

    <!-- QR Code Modal -->
    <ModalShell
      v-if="qrInvite?.inviteUrl"
      labelledby="invite-qr-title"
      @close="qrInvite = null"
    >
      <div class="qr-dialog">
        <button
          type="button"
          class="button secondary close"
          aria-label="关闭"
          @click="qrInvite = null"
        >
          <X :size="17" />
        </button>
        <p class="card-kicker">iMessage · 单人邀请</p>
        <h3 id="invite-qr-title">{{ qrInvite.label || "专属邀请二维码" }}</h3>
        <p class="qr-expiry">
          <Clock3 :size="14" />{{ formatTime(qrInvite.expiresAt) }} 前有效
        </p>
        <img v-if="qrSrc" :src="qrSrc" class="qr-svg" alt="邀请二维码" />
        <p v-else class="notice">无法生成二维码，请直接分享下方链接。</p>
        <code class="qr-url">{{ qrInvite.inviteUrl }}</code>
        <div class="qr-actions">
          <button
            type="button"
            class="button primary"
            @click="copyText(qrInvite)"
          >
            <Check v-if="copiedKey === qrInvite.id" :size="16" />
            <Copy v-else :size="16" />
            {{ copiedKey === qrInvite.id ? "已复制" : "复制链接" }}
          </button>
          <button
            type="button"
            class="button secondary"
            :disabled="!qrSrc || copyImageBusy"
            @click="copyQrCard"
          >
            <Check v-if="copiedImageKey === qrInvite.id" :size="16" />
            <ImageIcon v-else :size="16" />
            {{
              copiedImageKey === qrInvite.id
                ? "已复制图片"
                : copyImageBusy
                  ? "正在生成…"
                  : "复制卡片"
            }}
          </button>
        </div>
        <div class="qr-links">
          <button
            type="button"
            class="preview-link preview-link-btn"
            :disabled="!qrSrc"
            @click="downloadQrPng"
          >
            <Download :size="14" />保存图片
          </button>
          <span class="qr-links-sep" aria-hidden="true">·</span>
          <a
            class="preview-link"
            :href="qrInvite.inviteUrl"
            target="_blank"
            rel="noopener noreferrer"
            >预览引导页<ExternalLink :size="14"
          /></a>
        </div>
      </div>
    </ModalShell>
  </section>
</template>

<style scoped>
.invite-panel {
  container-type: inline-size;
  font-size: var(--bubblepilot-text-md);
  overflow-wrap: anywhere;
}
.panel-head,
.heading,
.tools,
.invite-subhead,
.invite-card-head,
.invite-card-title,
.invite-card-actions,
.invite-meta,
.avatar-row,
.avatar-actions,
.create-actions,
.notice,
h3 {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  flex-wrap: wrap;
}
.panel-head,
.invite-subhead,
.invite-card-head,
.create-actions,
.notice {
  justify-content: space-between;
  flex-direction: row;
  gap: var(--bubblepilot-space-3);
}
.panel-description {
  margin: var(--bubblepilot-space-1) 0 0;
}
.settings-toggle[aria-expanded="true"] {
  background: var(--bubblepilot-info-bg);
  border-color: var(--bubblepilot-info-line);
}
.tools .button:last-child,
.close {
  width: 42px;
  padding: 0;
}
.notice {
  padding: var(--bubblepilot-space-3) var(--bubblepilot-space-4);
  margin: var(--bubblepilot-space-4) 0 0;
  border-radius: var(--bubblepilot-radius-sm);
  color: var(--bubblepilot-warning);
  background: var(--bubblepilot-warning-bg);
}
.invite-block,
.history {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--bubblepilot-space-4);
  margin-top: var(--bubblepilot-space-5);
}
.invite-block {
  border-radius: var(--bubblepilot-radius-md);
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface);
  padding: var(--bubblepilot-space-5);
}
.create {
  background:
    linear-gradient(115deg, var(--bubblepilot-info-bg), transparent 80%),
    var(--bubblepilot-surface);
  border-color: var(--bubblepilot-info-line);
}
h3 {
  margin: 0;
  font-size: var(--bubblepilot-text-lg);
}
h3 svg {
  color: var(--bubblepilot-accent);
}
small,
.role-name,
.invite-meta,
summary,
.qr-expiry {
  font-size: var(--bubblepilot-text-sm);
  font-weight: 500;
  color: var(--bubblepilot-muted);
}
.role-name {
  overflow-wrap: anywhere;
}
.invite-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--bubblepilot-space-4);
}
.create .invite-grid {
  grid-template-columns: 1.2fr 1fr 1fr 0.65fr;
}
.invite-block label > span {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-neutral);
}
.invite-block input,
.invite-block select,
textarea {
  border-color: var(--bubblepilot-line-strong);
}
textarea {
  font: inherit;
  line-height: 1.6;
}
.invite-switch {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}
.avatar-preview {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-accent);
  font-weight: 700;
}
.avatar-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
summary {
  cursor: pointer;
  width: fit-content;
}
summary:hover {
  color: var(--bubblepilot-text);
}
.preview p {
  white-space: pre-wrap;
  line-height: 1.6;
  background: var(--bubblepilot-surface-subtle);
  padding: var(--bubblepilot-space-3);
  border-radius: var(--bubblepilot-radius-sm);
}
.filter-select {
  width: auto;
  min-height: 36px;
  font-size: var(--bubblepilot-text-sm);
}
.invite-list {
  background: var(--bubblepilot-surface);
  border-radius: var(--bubblepilot-radius-md);
  border: 1px solid var(--bubblepilot-line);
}
.invite-card {
  padding: var(--bubblepilot-space-4) var(--bubblepilot-space-5);
}
.invite-card + .invite-card {
  border-top: 1px solid var(--bubblepilot-line);
}
.invite-card-title strong {
  font-size: var(--bubblepilot-text-lg);
}
.invite-meta {
  display: inline-flex;
  column-gap: var(--bubblepilot-space-4);
  margin-top: var(--bubblepilot-space-1);
}
.invite-card details {
  display: inline;
  margin-left: var(--bubblepilot-space-4);
}
.invite-card summary {
  display: inline-block;
}
.invite-card summary::after {
  content: " ＋";
}
.invite-card details[open] summary::after {
  content: " －";
}
.invite-card details .invite-meta {
  display: flex;
  padding: var(--bubblepilot-space-3);
  background: var(--bubblepilot-surface-subtle);
  border-radius: var(--bubblepilot-radius-sm);
}
.button.small {
  min-height: 34px;
  padding: 0 var(--bubblepilot-space-3);
  font-size: var(--bubblepilot-text-sm);
  gap: var(--bubblepilot-space-1);
}
.table-status.info {
  background: var(--bubblepilot-info-bg);
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 72%,
    var(--bubblepilot-text)
  );
}
.table-status.muted {
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-neutral);
}
.qr-dialog {
  position: relative;
  width: min(408px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  overflow: auto;
  overscroll-behavior: contain;
  border-radius: var(--bubblepilot-radius-lg);
  color: var(--bubblepilot-text);
  background:
    linear-gradient(var(--bubblepilot-info-bg), transparent 160px),
    var(--bubblepilot-surface);
  text-align: center;
  padding: var(--bubblepilot-space-5);
  font-size: var(--bubblepilot-text-md);
  box-shadow: var(--bubblepilot-shadow);
}
.close {
  position: absolute;
  top: var(--bubblepilot-space-4);
  right: var(--bubblepilot-space-4);
}
.qr-dialog .card-kicker {
  text-transform: none;
}
.qr-dialog h3 {
  display: block;
  font-size: var(--bubblepilot-text-xl);
  margin: 0 var(--bubblepilot-space-6);
  overflow-wrap: anywhere;
}
.qr-expiry,
.preview-link {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-1);
  justify-content: center;
  margin: var(--bubblepilot-space-2) 0 0;
}
.qr-svg {
  display: block;
  width: min(244px, 100%);
  margin: var(--bubblepilot-space-4) auto;
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-radius-md);
}
.qr-url {
  display: block;
  font-family: var(--bubblepilot-font-mono);
  font-size: var(--bubblepilot-text-sm);
  line-height: 1.5;
  background: var(--bubblepilot-surface-subtle);
  padding: var(--bubblepilot-space-3);
  border-radius: var(--bubblepilot-radius-sm);
  word-break: break-all;
  user-select: all;
}
.qr-actions {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--bubblepilot-space-2);
  margin-top: var(--bubblepilot-space-4);
}
.qr-actions .button {
  padding: 0 var(--bubblepilot-space-2);
}
.qr-links {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--bubblepilot-space-3);
  margin-top: var(--bubblepilot-space-3);
}
.qr-links-sep {
  color: var(--bubblepilot-line-strong);
}
.preview-link {
  min-height: 36px;
  margin-top: 0;
  color: var(--bubblepilot-muted);
}
.preview-link-btn {
  background: transparent;
  border: 0;
  padding: 0;
  font: inherit;
  cursor: pointer;
}
.preview-link:hover {
  text-decoration: underline;
}
@container (max-width: 760px) {
  .create .invite-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (max-width: 540px) {
  .panel-head h2 {
    font-size: var(--bubblepilot-text-xl);
  }
  .invite-grid,
  .create .invite-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--bubblepilot-space-3);
  }
  .invite-block,
  .invite-card {
    padding: var(--bubblepilot-space-4);
  }
  .create-actions .form-actions,
  .create-actions button {
    width: 100%;
  }
  .invite-card details {
    display: block;
    margin: var(--bubblepilot-space-2) 0 0;
  }
  .invite-card .button {
    min-height: 40px;
  }
  .invite-meta {
    margin-top: var(--bubblepilot-space-2);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .spinning {
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
}
</style>
