<script setup lang="ts">
import {
  Ban,
  Check,
  Copy,
  Download,
  ExternalLink,
  Plus,
  QrCode,
  RefreshCw,
  RotateCw,
  Save,
  Upload,
  X,
} from "@lucide/vue";
import { computed, onMounted, reactive, ref, watch } from "vue";

import { useAsyncFeedback } from "../composables/useAsyncFeedback";
import { apiRequest, errorMessage, jsonBody } from "../services/api";
import { useSessionStore } from "../stores/session";
import { encodeQrMatrix, renderQrSvg } from "../utils/qr-svg";
import DismissibleMessage from "./DismissibleMessage.vue";

interface InviteSettingsView {
  enabled: boolean;
  publicBaseUrl: string | null;
  botImessageAddress: string | null;
  botDisplayName: string;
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

const settings = ref<InviteSettingsView | null>(null);
const invites = ref<InviteRecordView[]>([]);
const workflows = ref<WorkflowOption[]>([]);
const triggers = ref<TriggerOption[]>([]);
const statusFilter = ref<"" | InviteStatus>("");
const copiedKey = ref<string | null>(null);
const qrInvite = ref<InviteRecordView | null>(null);

const settingsForm = reactive({
  enabled: false,
  publicBaseUrl: "",
  botImessageAddress: "",
  botDisplayName: "BubblePilot 助理",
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

watch(
  () => createForm.workflowId,
  () => {
    const first = filteredTriggers.value[0];
    createForm.triggerId = first ? first.id : "";
  },
);

const canCreateInvite = computed(
  () =>
    session.sensitiveActive &&
    Boolean(settings.value?.enabled) &&
    Boolean(settings.value?.publicBaseUrl) &&
    Boolean(settings.value?.botImessageAddress) &&
    Boolean(createForm.workflowId),
);

const qrCells = computed(() => {
  const url = qrInvite.value?.inviteUrl;
  if (!url) return null;
  try {
    const matrix = encodeQrMatrix(url);
    const quiet = 4;
    const size = matrix.length;
    const rects: Array<{ x: number; y: number }> = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r]?.[c]) {
          rects.push({ x: c + quiet, y: r + quiet });
        }
      }
    }
    return { total: size + quiet * 2, rects };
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
  invites.value = await apiRequest<InviteRecordView[]>(`/api/v1/invites${qs}`);
}

async function load() {
  if (busy.value) return;
  busy.value = true;
  clear();
  loadError.value = "";
  try {
    const [loadedSettings, loadedWorkflows, loadedTriggers] = await Promise.all(
      [
        apiRequest<InviteSettingsView>("/api/v1/invites/settings"),
        apiRequest<WorkflowOption[]>("/api/v1/workflows").catch(() => []),
        apiRequest<TriggerOption[]>("/api/v1/triggers").catch(() => []),
      ],
    );
    applySettings(loadedSettings);
    workflows.value = loadedWorkflows;
    triggers.value = loadedTriggers;
    if (!createForm.workflowId && loadedWorkflows[0]) {
      createForm.workflowId = loadedWorkflows[0].id;
    }
    await loadInvitesOnly();
  } catch (e) {
    if (settings.value) showError(e);
    else loadError.value = errorMessage(e);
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
      await loadInvitesOnly();
    },
    { successMessage: "邀请引导配置已保存。" },
  );
}

function createInvite() {
  if (!canCreateInvite.value) return;
  return run(
    createBusy,
    async () => {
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
      qrInvite.value = created;
      await loadInvitesOnly();
    },
    { successMessage: "已生成单人专属邀请二维码。" },
  );
}

async function revokeInvite(item: InviteRecordView) {
  if (!session.sensitiveActive) return;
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

async function retryWelcome(item: InviteRecordView) {
  if (!session.sensitiveActive) return;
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

async function copyText(text: string, key: string) {
  if (!navigator.clipboard?.writeText) return;
  await navigator.clipboard.writeText(text);
  copiedKey.value = key;
  setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = null;
  }, 1600);
}

function downloadQrPng() {
  const item = qrInvite.value;
  if (!item?.inviteUrl) return;
  const svg = renderQrSvg(item.inviteUrl, 4);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const blobUrl = URL.createObjectURL(blob);
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 640;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 640, 640);
      ctx.drawImage(img, 0, 0, 640, 640);
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = `bubblepilot-invite-${item.id.slice(0, 8)}.png`;
      a.click();
    }
    URL.revokeObjectURL(blobUrl);
  };
  img.src = blobUrl;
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
  return d.toLocaleString("zh-CN", { hour12: false });
}

watch(statusFilter, () => {
  void loadInvitesOnly();
});

onMounted(load);
</script>

<template>
  <section id="invites" class="admin-panel invite-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">用户引导</p>
        <h2>iMessage 邀请管理</h2>
      </div>
      <button class="button secondary" :disabled="busy" @click="load">
        <RefreshCw :size="16" />{{ busy ? "刷新中…" : "刷新" }}
      </button>
    </div>
    <p class="panel-description">
      面向单人的一次性扫码邀请：受邀人打开独立公开引导页填写称呼、一键拉起
      iMessage
      发送激活口令后，系统自动开启私聊监听、写入称呼、开启长期检索并发送固定欢迎语。
    </p>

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
    <form class="invite-block" @submit.prevent="saveSettings">
      <div class="invite-subhead">
        <h3>引导页与欢迎模板配置</h3>
        <label class="invite-switch">
          <input
            v-model="settingsForm.enabled"
            type="checkbox"
            :disabled="saveBusy || !settings || !session.sensitiveActive"
          />
          <span>启用公开邀请激活</span>
        </label>
      </div>

      <div class="invite-grid">
        <label>
          <span>公开访问域名（用于生成链接与富预览封面）</span>
          <input
            v-model="settingsForm.publicBaseUrl"
            type="url"
            placeholder="https://bp.example.com"
            :disabled="saveBusy || !settings"
          />
        </label>
        <label>
          <span>Bot 对外 iMessage 账号（Apple ID / 手机号）</span>
          <input
            v-model="settingsForm.botImessageAddress"
            type="text"
            placeholder="assistant@icloud.com"
            :disabled="saveBusy || !settings"
          />
        </label>
        <label>
          <span>角色展示名</span>
          <input
            v-model="settingsForm.botDisplayName"
            type="text"
            maxlength="80"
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
        <span>一句话简介（展示在引导页与 iMessage 富链接预览）</span>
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
            v-if="settingsForm.botAvatarDataUrl"
            :src="settingsForm.botAvatarDataUrl"
            alt="角色头像预览"
          />
          <span v-else>{{
            (settingsForm.botDisplayName || "B").slice(0, 1).toUpperCase()
          }}</span>
        </div>
        <div class="avatar-actions">
          <label class="button secondary upload-btn">
            <Upload :size="15" />上传角色头像（自动裁切 160×160）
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
            清除头像
          </button>
        </div>
      </div>

      <label>
        <span
          >激活后系统固定欢迎语模板（支持 &#123;&#123;name&#125;&#125; 和
          &#123;&#123;botName&#125;&#125;）</span
        >
        <textarea
          v-model="settingsForm.welcomeMessageTemplate"
          rows="4"
          :disabled="saveBusy || !settings"
        />
        <small>
          受邀人发送首条激活口令后直接由系统发送该欢迎语，不消耗 AI
          Token；从下一条消息起进入工作流对话。
        </small>
      </label>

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

      <p v-if="!session.sensitiveActive" class="panel-description">
        保存配置、生成或撤销邀请需要先完成敏感操作验证。
      </p>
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
    <form class="invite-block" @submit.prevent="createInvite">
      <div class="invite-subhead">
        <h3>发起单人一次性邀请</h3>
      </div>
      <div class="invite-grid">
        <label>
          <span>邀请备注（仅管理员可见）</span>
          <input
            v-model="createForm.label"
            type="text"
            maxlength="120"
            placeholder="例如：老张体验"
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
          <span>关联触发器（白名单模式时自动加入私聊）</span>
          <select v-model="createForm.triggerId" :disabled="createBusy">
            <option value="">不指定（依赖工作流全局触发器）</option>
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
            <option :value="24">24 小时</option>
            <option :value="72">3 天（72 小时）</option>
            <option :value="168">7 天</option>
            <option :value="720">30 天</option>
          </select>
        </label>
      </div>

      <label class="invite-switch">
        <input
          v-model="createForm.enableLongTermMemory"
          type="checkbox"
          :disabled="createBusy"
        />
        <span>激活后自动为该私聊开启长期检索（RAG）</span>
      </label>

      <div class="form-actions">
        <button
          class="button primary"
          type="submit"
          :disabled="!canCreateInvite || createBusy"
          :aria-busy="createBusy"
        >
          <Plus :size="16" />生成邀请链接与二维码
        </button>
        <span
          v-if="
            settings &&
            (!settings.enabled ||
              !settings.publicBaseUrl ||
              !settings.botImessageAddress)
          "
          class="panel-description"
        >
          请先在上方启用邀请并保存公开域名与 Bot iMessage 账号。
        </span>
      </div>
    </form>

    <!-- Invite History -->
    <div class="invite-block">
      <div class="invite-subhead">
        <h3>邀请记录（{{ invites.length }}）</h3>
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

      <p v-if="invites.length === 0" class="panel-description">
        暂无邀请记录。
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
                @click="copyText(item.inviteUrl, item.id)"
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
                :disabled="!session.sensitiveActive || actionBusyId === item.id"
                @click="retryWelcome(item)"
              >
                <RotateCw :size="14" />重发欢迎语
              </button>
              <button
                v-if="item.status === 'pending' || item.status === 'activated'"
                type="button"
                class="button secondary small danger-text"
                :disabled="!session.sensitiveActive || actionBusyId === item.id"
                @click="revokeInvite(item)"
              >
                <Ban :size="14" />{{
                  item.status === "activated" ? "停用并撤销" : "撤销"
                }}
              </button>
            </div>
          </header>

          <div class="invite-meta">
            <span>工作流：{{ item.workflowName || item.workflowId }}</span>
            <span v-if="item.triggerName">触发器：{{ item.triggerName }}</span>
            <span
              >口令提示：<code>#{{ item.activationCodeHint }}</code></span
            >
            <span v-if="item.inviteeName"
              >受邀称呼：{{ item.inviteeName }}</span
            >
            <span v-if="item.activatedChatName">
              绑定私聊：{{ item.activatedChatName }}
            </span>
            <span>到期：{{ formatTime(item.expiresAt) }}</span>
            <span v-if="item.activatedAt">
              激活于：{{ formatTime(item.activatedAt) }}
            </span>
          </div>
        </article>
      </div>
    </div>

    <!-- QR Code Modal -->
    <div
      v-if="qrInvite && qrInvite.inviteUrl"
      class="qr-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="专属邀请二维码"
      @click.self="qrInvite = null"
    >
      <div class="qr-dialog">
        <header class="qr-head">
          <div>
            <h3>{{ qrInvite.label || "单人专属邀请二维码" }}</h3>
            <p class="panel-description">
              把二维码给对方扫码，或复制下方链接直接转发到
              iMessage（带富链接预览）。
            </p>
          </div>
          <button
            type="button"
            class="button secondary small"
            aria-label="关闭"
            @click="qrInvite = null"
          >
            <X :size="16" />
          </button>
        </header>

        <div class="qr-canvas-box">
          <svg
            v-if="qrCells"
            class="qr-svg"
            :viewBox="`0 0 ${qrCells.total} ${qrCells.total}`"
            shape-rendering="crispEdges"
            role="img"
            aria-label="邀请二维码"
          >
            <rect
              :width="qrCells.total"
              :height="qrCells.total"
              class="qr-bg"
            />
            <rect
              v-for="(pt, idx) in qrCells.rects"
              :key="idx"
              :x="pt.x"
              :y="pt.y"
              width="1"
              height="1"
              class="qr-fg"
            />
          </svg>
        </div>

        <code class="qr-url">{{ qrInvite.inviteUrl }}</code>

        <div class="form-actions qr-actions">
          <button
            type="button"
            class="button primary"
            @click="copyText(qrInvite.inviteUrl!, 'modal-url')"
          >
            <Check v-if="copiedKey === 'modal-url'" :size="16" />
            <Copy v-else :size="16" />
            {{ copiedKey === "modal-url" ? "已复制链接" : "复制邀请链接" }}
          </button>
          <button type="button" class="button secondary" @click="downloadQrPng">
            <Download :size="16" />下载二维码 PNG
          </button>
          <a
            class="button secondary"
            :href="qrInvite.inviteUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink :size="16" />预览引导页
          </a>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.invite-block {
  display: flex;
  flex-direction: column;
  gap: var(--bubblepilot-space-3);
  padding-top: var(--bubblepilot-space-4);
  margin-top: var(--bubblepilot-space-4);
  border-top: 1px solid var(--bubblepilot-line);
}
.invite-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
  flex-wrap: wrap;
}
.invite-subhead h3 {
  font-size: var(--bubblepilot-text-lg);
  margin: 0;
}
.invite-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--bubblepilot-space-3);
}
.invite-switch {
  display: inline-flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  font-size: var(--bubblepilot-text-md);
  cursor: pointer;
}
.avatar-row {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-3);
  flex-wrap: wrap;
}
.avatar-preview {
  width: 52px;
  height: 52px;
  border-radius: 999px;
  overflow: hidden;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  color: var(--bubblepilot-accent);
  flex-shrink: 0;
}
.avatar-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.avatar-actions {
  display: flex;
  gap: var(--bubblepilot-space-2);
  flex-wrap: wrap;
}
.upload-btn {
  cursor: pointer;
}
.filter-select {
  width: auto;
  min-width: 120px;
}
.invite-list {
  display: flex;
  flex-direction: column;
  gap: var(--bubblepilot-space-3);
}
.invite-card {
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface-subtle);
  padding: var(--bubblepilot-space-3) var(--bubblepilot-space-4);
  display: flex;
  flex-direction: column;
  gap: var(--bubblepilot-space-2);
}
.invite-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
  flex-wrap: wrap;
}
.invite-card-title {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  flex-wrap: wrap;
}
.invite-card-actions {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  flex-wrap: wrap;
}
.invite-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2) var(--bubblepilot-space-4);
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.button.small {
  padding: var(--bubblepilot-space-1) var(--bubblepilot-space-3);
  font-size: var(--bubblepilot-text-sm);
}
.danger-text {
  color: var(--bubblepilot-danger);
}
.table-status.info {
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-info);
  border-color: var(--bubblepilot-info-line);
}
.table-status.danger {
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
  border-color: var(--bubblepilot-danger-line);
}
.table-status.muted {
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-neutral);
  border-color: var(--bubblepilot-neutral-line);
}
.qr-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(24, 24, 24, 0.42);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--bubblepilot-space-4);
}
.qr-dialog {
  width: 100%;
  max-width: 440px;
  background: var(--bubblepilot-surface);
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: var(--bubblepilot-radius-md);
  box-shadow: var(--bubblepilot-shadow);
  padding: var(--bubblepilot-space-5);
  display: flex;
  flex-direction: column;
  gap: var(--bubblepilot-space-4);
}
.qr-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
}
.qr-head h3 {
  margin: 0 0 var(--bubblepilot-space-1);
}
.qr-canvas-box {
  display: flex;
  justify-content: center;
  padding: var(--bubblepilot-space-3);
  background: var(--bubblepilot-surface-subtle);
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-radius-sm);
}
.qr-svg {
  width: 224px;
  height: 224px;
  border-radius: var(--bubblepilot-space-2);
}
.qr-bg {
  fill: var(--bubblepilot-surface);
}
.qr-fg {
  fill: var(--bubblepilot-text);
}
.qr-url {
  font-family: var(--bubblepilot-font-mono);
  font-size: var(--bubblepilot-text-sm);
  padding: var(--bubblepilot-space-2) var(--bubblepilot-space-3);
  background: var(--bubblepilot-surface-subtle);
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-space-2);
  word-break: break-all;
}
.qr-actions {
  justify-content: flex-start;
  flex-wrap: wrap;
}
</style>
