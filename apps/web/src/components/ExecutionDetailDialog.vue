<script setup lang="ts">
import {
  AudioLines,
  ClipboardCopy,
  FileJson,
  Image,
  LoaderCircle,
  RotateCcw,
  Route,
  X,
  XCircle,
} from "@lucide/vue";
import { computed, ref, watch } from "vue";

import AgentBudgetDetails from "./AgentBudgetDetails.vue";
import ExecutionImageResult from "./ExecutionImageResult.vue";
import ExecutionTimingSummary from "./ExecutionTimingSummary.vue";
import ExecutionTriggerMessage from "./ExecutionTriggerMessage.vue";
import GeneratedImageDeliveries from "./GeneratedImageDeliveries.vue";
import LockedHint from "./LockedHint.vue";
import MemeDeliveries from "./MemeDeliveries.vue";
import MemorySources from "./MemorySources.vue";
import VoiceMessagePanel from "./VoiceMessagePanel.vue";
import { useModalFocusTrap } from "../composables/useModalFocusTrap";
import { apiRequest, errorMessage } from "../services/api";
import {
  cacheDivergenceReasonLabel,
  cacheStructureLabel,
  contextSnapshotValue,
  coverageRangeText,
  idleReasonText,
  imageToolLabel,
  percent,
  providerHealthLabel,
  replyOrderWait,
  routeDecisionLabel,
  routeDecisionStatusClass,
  routeTracePhaseLabel,
  scheduledToolName,
  waitSeconds,
  type ExecutionDetail,
} from "../utils/execution-diagnostics";
import { formatBytes, formatDateTime } from "../utils/format";
import { memeToolLabel } from "../utils/meme-tool-diagnostics";
import { memoryToolLabel } from "../utils/memory-tool-diagnostics";
import {
  pluginCommandErrorLabel,
  pluginDeliveryLabel,
  pluginImageRows,
  pluginToolErrorLabel,
  pluginToolPresentation,
} from "../utils/plugin-tool-diagnostics";
import { enumLabel } from "../utils/status-labels";
import { reasoningTextLabel } from "../utils/reasoning-diagnostics";
import {
  hasVoiceContent,
  transcriptionNodeSummary,
  transcriptionOriginLabel,
  transcriptionStatusLabel,
  type VoiceAttachmentCandidate,
  type VoiceTranscriptView,
} from "../utils/voice-message";

interface RawResponse {
  body: string;
  bytes: number;
  truncated: boolean;
  httpStatus: number;
  error: Record<string, string>;
  requestIds: Record<string, string>;
}

const props = defineProps<{
  detail: ExecutionDetail | null;
  sensitiveActive: boolean;
  recoveryBusy: boolean;
  unknownOnly: boolean;
  returnFocusTo?: HTMLElement | null;
}>();

const emit = defineEmits<{
  close: [];
  recover: [action: "retry" | "close"];
  feedback: [text: string, isError: boolean];
}>();

interface VoiceAuditSource {
  messageId: string;
  revisionState: string;
  attachments: VoiceAttachmentCandidate[];
  voiceTranscripts?: VoiceTranscriptView[];
}

const detailDialog = ref<HTMLElement | null>(null);
const rawResponses = ref<Record<string, RawResponse>>({});
const responseLoadingId = ref<string | null>(null);
const rawRequests = ref<Record<string, string>>({});
const rawRequestLoadingId = ref<string | null>(null);
const voiceAuditSource = ref<VoiceAuditSource | null>(null);
const voiceAuditLoading = ref(false);
const voiceAuditError = ref("");
let rawRequestEpoch = 0;

function clearVoiceAudit() {
  voiceAuditSource.value = null;
  voiceAuditLoading.value = false;
  voiceAuditError.value = "";
}

async function toggleVoiceAudit() {
  if (!props.detail || !props.sensitiveActive || voiceAuditLoading.value)
    return;
  if (voiceAuditSource.value) {
    clearVoiceAudit();
    return;
  }
  const epoch = rawRequestEpoch;
  const executionId = props.detail.id;
  voiceAuditLoading.value = true;
  voiceAuditError.value = "";
  try {
    const result = await apiRequest<VoiceAuditSource>(
      `/api/v1/executions/${encodeURIComponent(executionId)}/source-message`,
      { cache: "no-store" },
    );
    if (epoch !== rawRequestEpoch || !props.sensitiveActive) return;
    voiceAuditSource.value = result;
  } catch (cause) {
    if (epoch === rawRequestEpoch) voiceAuditError.value = errorMessage(cause);
  } finally {
    if (epoch === rawRequestEpoch) voiceAuditLoading.value = false;
  }
}

useModalFocusTrap({
  open: () => props.detail !== null,
  dialogRef: detailDialog,
  onClose: () => emit("close"),
  returnFocusTo: () => props.returnFocusTo ?? null,
  onOpened: () => {
    if (props.unknownOnly) {
      document
        .getElementById("execution-outbound")
        ?.scrollIntoView({ block: "start" });
    }
  },
});

watch(
  () => props.detail?.id,
  () => {
    rawRequestEpoch += 1;
    rawRequests.value = {};
    rawResponses.value = {};
    clearVoiceAudit();
  },
);

watch(
  () => props.sensitiveActive,
  (active) => {
    if (!active) {
      rawRequestEpoch += 1;
      rawRequests.value = {};
      rawResponses.value = {};
      clearVoiceAudit();
    }
  },
);

const injectedRoleMemory = computed(() => {
  const nodes = props.detail?.nodes ?? [];
  for (const node of nodes) {
    if (node.nodeType !== "ai-chat") continue;
    const summary = node.outputSummary as {
      roleMemory?: {
        botVersion?: number | null;
        botChars?: number;
        chatVersion?: number | null;
        chatChars?: number;
      };
    } | null;
    if (summary?.roleMemory) return summary.roleMemory;
  }
  return null;
});

const canClose = computed(
  () =>
    props.detail !== null &&
    ["retrying", "failed", "dead-lettered"].includes(props.detail.status),
);
const canRetry = computed(
  () =>
    props.detail !== null &&
    props.detail.sourceMessageId !== null &&
    !props.detail.triggerEvent &&
    [
      "retrying",
      "failed",
      "dead-lettered",
      "succeeded",
      "skipped",
      "closed",
    ].includes(props.detail.status),
);
const isRerunMode = computed(
  () =>
    props.detail !== null &&
    (["succeeded", "skipped", "closed"].includes(props.detail.status) ||
      props.detail.deliveries.some(
        (delivery) => delivery.status === "confirmed",
      )),
);
const retryBlocked = computed(() => {
  if (props.detail === null) return true;
  return props.detail.deliveries.some((delivery) =>
    ["sending", "unknown"].includes(delivery.status),
  );
});
const retryTitle = computed(() => {
  if (retryBlocked.value) return "发送结果未知或发送中，禁止盲目重发";
  if (props.detail?.status === "retrying") {
    return "计划重试仍可能运行；仅在服务端判定逾期后才能创建恢复执行";
  }
  return isRerunMode.value
    ? "使用工作流当前最新定义重新执行该消息（可能再次发送新回复）"
    : "使用工作流当前最新定义创建关联原执行的新恢复执行";
});

function scrollToImage(id: string) {
  document
    .getElementById(`image-input-${id}`)
    ?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function providerAttemptPurpose(
  item: ExecutionDetail["aiProviderAttempts"][number],
) {
  if (item.purpose === "meme-summary") return "表情包摘要";
  if (item.purpose === "image-summary") return "图片摘要";
  const nodeType = props.detail?.nodes.find(
    (node) => node.nodeId === item.nodeId,
  )?.nodeType;
  switch (nodeType) {
    case "ai-chat":
      return "对话回复";
    default:
      return nodeType === undefined ? "AI 请求" : `AI 请求 · ${nodeType}`;
  }
}

async function loadRawRequest(attemptId: string) {
  if (
    props.detail === null ||
    !props.sensitiveActive ||
    rawRequestLoadingId.value !== null
  )
    return;
  const epoch = rawRequestEpoch;
  const executionId = props.detail.id;
  rawRequestLoadingId.value = attemptId;
  emit("feedback", "", false);
  try {
    const result = await apiRequest<{
      attemptId: string;
      requestHash: string | null;
      body: string;
    }>(
      `/api/v1/executions/${executionId}/ai-attempts/${attemptId}/raw-request`,
    );
    if (
      epoch !== rawRequestEpoch ||
      !props.sensitiveActive ||
      props.detail?.id !== executionId
    )
      return;
    rawRequests.value = {
      ...rawRequests.value,
      [attemptId]: JSON.stringify(JSON.parse(result.body), null, 2),
    };
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  } finally {
    rawRequestLoadingId.value = null;
  }
}

async function copyRawRequest(attemptId: string) {
  const body = rawRequests.value[attemptId];
  if (!props.sensitiveActive || body === undefined) return;
  try {
    await navigator.clipboard.writeText(body);
    emit("feedback", "AI 请求原始报文已复制。", false);
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  }
}

async function loadRawResponse(attemptId: string) {
  if (!props.detail || !props.sensitiveActive || responseLoadingId.value)
    return;
  const epoch = rawRequestEpoch;
  const executionId = props.detail.id;
  responseLoadingId.value = attemptId;
  try {
    const result = await apiRequest<RawResponse>(
      `/api/v1/executions/${executionId}/ai-attempts/${attemptId}/raw-response`,
    );
    if (
      epoch !== rawRequestEpoch ||
      !props.sensitiveActive ||
      props.detail?.id !== executionId
    )
      return;
    rawResponses.value = { ...rawResponses.value, [attemptId]: result };
  } catch (cause) {
    if (epoch === rawRequestEpoch && props.sensitiveActive) {
      emit("feedback", errorMessage(cause), true);
    }
  } finally {
    responseLoadingId.value = null;
  }
}

async function copyRawResponse(attemptId: string) {
  const response = rawResponses.value[attemptId];
  if (!props.sensitiveActive || !response) return;
  try {
    await navigator.clipboard.writeText(response.body);
    emit(
      "feedback",
      response.truncated
        ? "已复制保留的响应片段（已截断）。"
        : "原始响应已复制。",
      false,
    );
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="detail"
      class="execution-detail-backdrop"
      @click.self="emit('close')"
    >
      <section
        ref="detailDialog"
        class="execution-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="execution-detail-title"
        tabindex="-1"
      >
        <header class="execution-detail-header">
          <div class="execution-detail-heading">
            <p class="card-kicker">{{ detail.correlationId }}</p>
            <h2
              id="execution-detail-title"
              :title="`${detail.workflowName} · v${detail.workflowVersion}`"
            >
              {{ detail.workflowName }} · v{{ detail.workflowVersion }}
            </h2>
            <p v-if="detail.retryOfExecutionId" class="keyline">
              恢复自 {{ detail.retryOfExecutionId }} · 第
              {{ detail.recoveryAttempt }} 次
            </p>
          </div>
          <div class="row-actions execution-detail-actions">
            <span
              v-if="['created', 'running'].includes(detail.status)"
              class="badge"
              >后台执行中…</span
            >
            <button
              v-if="canRetry"
              class="button secondary"
              :disabled="!sensitiveActive || retryBlocked || recoveryBusy"
              :title="recoveryBusy ? '恢复请求处理中' : retryTitle"
              @click="emit('recover', 'retry')"
            >
              <RotateCcw :size="15" />{{
                recoveryBusy ? "处理中…" : isRerunMode ? "重新执行" : "人工重试"
              }}</button
            ><button
              v-if="canClose"
              class="button danger-ghost"
              :disabled="!sensitiveActive || recoveryBusy"
              @click="emit('recover', 'close')"
            >
              <XCircle :size="15" />{{
                recoveryBusy ? "处理中…" : "人工关闭"
              }}</button
            ><button
              class="icon-button execution-detail-close"
              type="button"
              title="关闭执行详情"
              aria-label="关闭执行详情"
              @click="emit('close')"
            >
              <X :size="19" />
            </button>
          </div>
        </header>
        <div class="execution-detail-body">
          <ExecutionTriggerMessage
            :key="detail.id"
            :execution-id="detail.id"
            :source-message-id="detail.sourceMessageId"
            :scheduled="Boolean(detail.triggerEvent)"
            :chat-name="
              detail.chatDisplayName ?? detail.providerChatId ?? '未知聊天'
            "
          />
          <ExecutionTimingSummary :timing="detail.timing" />
          <section class="context-snapshot-card">
            <h3>本次 Bot 角色</h3>
            <p v-if="detail.botIdentity">
              {{ detail.botIdentity.nickname ?? "未命名 Bot" }} · 工作流
              {{ detail.botIdentity.workflowId }} · 配置版本
              {{ detail.botIdentity.version }}
            </p>
            <p v-else>未记录角色身份</p>
            <p v-if="!detail.triggerEvent">
              消息触发方式：{{
                detail.messageMatchSource === "reply"
                  ? "回复 Bot 消息"
                  : detail.messageMatchSource === "voice"
                    ? "语音入口"
                    : detail.messageMatchSource === "ordinary"
                      ? "原条件匹配"
                      : "未记录"
              }}
            </p>
            <p v-if="detail.reconciled">
              消息来源：BlueBubbles
              漏推，由消息补录对账补入后触发（补录时距发送不超过 10 分钟）
            </p>
            <p v-if="injectedRoleMemory">
              角色记忆注入：
              <template
                v-if="typeof injectedRoleMemory.botVersion === 'number'"
              >
                全局 v{{ injectedRoleMemory.botVersion }}（{{
                  injectedRoleMemory.botChars ?? 0
                }}
                字）
              </template>
              <template
                v-if="
                  typeof injectedRoleMemory.botVersion === 'number' &&
                  typeof injectedRoleMemory.chatVersion === 'number'
                "
              >
                ·
              </template>
              <template
                v-if="typeof injectedRoleMemory.chatVersion === 'number'"
              >
                本群 v{{ injectedRoleMemory.chatVersion }}（{{
                  injectedRoleMemory.chatChars ?? 0
                }}
                字）
              </template>
            </p>
          </section>
          <section v-if="detail.contextSnapshot" class="context-snapshot-card">
            <div class="context-snapshot-heading">
              <div>
                <h3>上下文读取</h3>
                <p class="keyline">
                  本次执行固定使用的历史窗口与触发消息边界。
                </p>
              </div>
            </div>
            <dl class="context-snapshot-grid">
              <div>
                <dt>聊天</dt>
                <dd>
                  {{ contextSnapshotValue(detail.contextSnapshot, "chatId") }}
                </dd>
              </div>
              <div>
                <dt>触发消息</dt>
                <dd>
                  M{{
                    contextSnapshotValue(
                      detail.contextSnapshot,
                      "triggerMessageIndex",
                    )
                  }}
                </dd>
              </div>

              <div>
                <dt>实际上下文</dt>
                <dd>
                  {{
                    contextSnapshotValue(
                      detail.contextSnapshot,
                      "contextCharacters",
                    )
                  }}
                  字符
                </dd>
              </div>
              <div>
                <dt>历史裁剪</dt>
                <dd>
                  {{
                    contextSnapshotValue(
                      detail.contextSnapshot,
                      "truncatedMessageCount",
                    )
                  }}
                  条
                </dd>
              </div>
            </dl>
            <details v-if="detail.contextSnapshot.authorAttributions">
              <summary>
                消息作者归属（未知
                {{ detail.contextSnapshot.unknownSelfCount ?? 0 }} 条，归属冲突
                {{ detail.contextSnapshot.attributionConflictCount ?? 0 }} 条）
              </summary>
              <pre>{{
                JSON.stringify(
                  detail.contextSnapshot.authorAttributions,
                  null,
                  2,
                )
              }}</pre>
            </details>
            <p v-if="detail.contextSnapshot.chatSummaryRetired">
              聊天摘要内容已随功能移除。
            </p>
            <p>
              窗口移出：{{
                coverageRangeText(detail.contextSnapshot, "windowEvicted")
              }}
            </p>
            <p>
              配置版本：{{
                contextSnapshotValue(detail.contextSnapshot, "settingsVersion")
              }}
            </p>
            <p>
              保留原文：{{
                coverageRangeText(detail.contextSnapshot, "retained")
              }}
            </p>
            <p>
              字符裁剪范围：{{
                coverageRangeText(detail.contextSnapshot, "omitted")
              }}
            </p>
            <p
              v-if="detail.contextSnapshot.contextIncomplete === true"
              class="context-snapshot-note"
            >
              本次上下文不完整。
              <span
                v-if="
                  Array.isArray(detail.contextSnapshot.contextIncompleteReasons)
                "
              >
                {{
                  detail.contextSnapshot.contextIncompleteReasons
                    .map((reason: string) =>
                      reason === "window-evicted"
                        ? "较早原文已移出上下文窗口"
                        : reason === "history-trimmed"
                          ? "历史原文因字符预算被裁剪"
                          : reason === "character-overflow"
                            ? "内容超过字符保护边界"
                            : reason,
                    )
                    .join("；")
                }}
              </span>
            </p>
          </section>
          <section v-if="detail.startupClosure" class="context-snapshot-note">
            <strong>启动时自动关闭</strong>
            <p>{{ detail.startupClosure.reason }}</p>
            <p>
              原状态：{{ detail.startupClosure.previousStatus }} ·
              {{ formatDateTime(detail.startupClosure.closedAt) }}
            </p>
          </section>
          <section
            v-if="detail.triggerEvent?.idle"
            class="context-snapshot-note"
          >
            <strong>空闲主动交流</strong>
            <p v-if="idleReasonText(detail.errorCode)">
              {{ idleReasonText(detail.errorCode) }}
            </p>
            <p>
              本轮没有新的用户消息；活动代次
              {{ detail.triggerEvent.idle.activityGeneration }}，历史独占上界
              {{ detail.triggerEvent.idle.upperMessageIndex }}。
            </p>
          </section>
          <section
            v-if="detail.triggerEvent?.scheduled"
            class="context-snapshot-note"
          >
            <strong>定时提醒</strong>
            <p>
              任务 {{ detail.triggerEvent.scheduled.taskId }}；计划时间
              {{
                detail.triggerEvent.scheduled.scheduledAt
              }}。本轮到期重新生成提醒，没有新的用户消息。
            </p>
          </section>
          <p
            v-if="detail.detailsPurgedAt"
            class="empty-panel compact"
            role="status"
          >
            节点与工具明细已按保留期清理（{{
              formatDateTime(detail.detailsPurgedAt)
            }}）；执行记录、出站发送和用量统计仍保留。
          </p>
          <div class="trace-columns">
            <section>
              <h3>节点轨迹</h3>
              <article
                v-for="node in detail.nodes"
                :key="node.id"
                class="trace-item"
              >
                <span class="trace-dot" :class="node.status"></span>
                <div>
                  <strong :title="node.nodeType"
                    >{{ node.nodeId }} ·
                    {{ enumLabel("nodeType", node.nodeType) }}</strong
                  >
                  <p v-if="idleReasonText(node.outputSummary)">
                    {{ idleReasonText(node.outputSummary) }}
                  </p>
                  <p>
                    attempt {{ node.attempt }} · {{ node.durationMs ?? "—" }} ms
                    ·
                    {{ node.errorCode || node.status }}
                  </p>
                  <p v-if="replyOrderWait(node.outputSummary) !== null">
                    等待前序回复
                    {{ waitSeconds(replyOrderWait(node.outputSummary) ?? 0) }}
                    秒
                  </p>
                  <p
                    v-if="node.nodeType === 'load-context' && node.errorSummary"
                    role="status"
                  >
                    {{ node.errorSummary }}
                  </p>
                  <AgentBudgetDetails
                    v-if="node.nodeType === 'ai-chat'"
                    :summary="node.outputSummary"
                  />
                  <template
                    v-if="
                      node.nodeType === 'transcribe-audio' &&
                      transcriptionNodeSummary(node.outputSummary)
                    "
                  >
                    <p class="keyline">
                      {{
                        transcriptionStatusLabel(
                          transcriptionNodeSummary(node.outputSummary)!.status,
                        )
                      }}
                      <template
                        v-if="
                          transcriptionNodeSummary(node.outputSummary)!.model
                        "
                      >
                        ·
                        {{
                          transcriptionNodeSummary(node.outputSummary)!.model
                        }}
                      </template>
                      <template
                        v-if="
                          transcriptionOriginLabel(
                            transcriptionNodeSummary(node.outputSummary)!
                              .origin,
                          )
                        "
                      >
                        ·
                        {{
                          transcriptionOriginLabel(
                            transcriptionNodeSummary(node.outputSummary)!
                              .origin,
                          )
                        }}
                      </template>
                      <template
                        v-if="
                          transcriptionNodeSummary(node.outputSummary)!
                            .status === 'succeeded' &&
                          transcriptionNodeSummary(node.outputSummary)!
                            .characters !== null
                        "
                      >
                        ·
                        {{
                          transcriptionNodeSummary(node.outputSummary)!
                            .characters
                        }}
                        字符{{
                          transcriptionNodeSummary(node.outputSummary)!
                            .textKind === "polished"
                            ? "（已润色）"
                            : ""
                        }}
                      </template>
                      <template
                        v-if="
                          transcriptionNodeSummary(node.outputSummary)!
                            .audioFormat
                        "
                      >
                        ·
                        {{
                          transcriptionNodeSummary(node.outputSummary)!
                            .audioFormat
                        }}
                      </template>
                      <template
                        v-if="
                          transcriptionNodeSummary(node.outputSummary)!
                            .audioBytes !== null
                        "
                      >
                        ·
                        {{
                          formatBytes(
                            transcriptionNodeSummary(node.outputSummary)!
                              .audioBytes,
                          )
                        }}
                      </template>
                    </p>
                    <div
                      v-if="
                        detail.sourceMessageId &&
                        ['succeeded', 'no-speech', 'failed'].includes(
                          transcriptionNodeSummary(node.outputSummary)!.status,
                        )
                      "
                      style="margin-top: 8px"
                    >
                      <button
                        class="button tiny secondary"
                        type="button"
                        :disabled="!sensitiveActive || voiceAuditLoading"
                        :title="
                          sensitiveActive
                            ? '查看语音播放与 ASR 润色文本对照'
                            : '需要敏感操作授权'
                        "
                        @click="toggleVoiceAudit"
                      >
                        <LoaderCircle
                          v-if="voiceAuditLoading"
                          :size="13"
                          class="button-spinner"
                        />
                        <AudioLines v-else :size="13" />
                        {{
                          voiceAuditSource
                            ? "隐藏语音与润色文本"
                            : "查看语音与润色文本"
                        }}
                      </button>
                      <LockedHint
                        v-if="!sensitiveActive"
                        reason="完成敏感操作授权后可播放语音并查看 ASR 润色文本。"
                      />
                      <p
                        v-if="voiceAuditError"
                        class="keyline"
                        role="alert"
                        style="
                          color: var(--bubblepilot-danger);
                          margin-top: 6px;
                        "
                      >
                        {{ voiceAuditError }}
                      </p>
                      <VoiceMessagePanel
                        v-if="
                          voiceAuditSource &&
                          sensitiveActive &&
                          voiceAuditSource.revisionState === 'active' &&
                          hasVoiceContent(
                            voiceAuditSource.attachments,
                            voiceAuditSource.voiceTranscripts,
                          )
                        "
                        :message-id="voiceAuditSource.messageId"
                        :attachments="voiceAuditSource.attachments"
                        :transcripts="voiceAuditSource.voiceTranscripts"
                        :sensitive-active="sensitiveActive"
                        compact
                      />
                    </div>
                  </template>
                  <details>
                    <summary>脱敏摘要</summary>
                    <pre>{{
                      JSON.stringify(
                        {
                          input: node.inputSummary,
                          output: node.outputSummary,
                        },
                        null,
                        2,
                      )
                    }}</pre>
                  </details>
                </div>
              </article>
              <div
                v-if="!detail.nodes.length && detail.detailsPurgedAt"
                class="empty-panel compact"
              >
                节点明细已按保留期清理。
              </div>
            </section>
            <section>
              <h3>AI 路由决策</h3>
              <article
                v-for="trace in detail.aiRouteTraces"
                :key="trace.id"
                class="trace-item"
              >
                <Route :size="17" />
                <div>
                  <div class="provider-attempt-heading">
                    <strong>
                      {{ trace.routeName || "路由不可用" }} · v{{
                        trace.routeVersion ?? "—"
                      }}
                    </strong>
                    <span class="table-status" :class="trace.terminalStatus">
                      {{ routeTracePhaseLabel(trace.phase) }}
                    </span>
                  </div>
                  <p>
                    {{
                      trace.requestRequirements.hasImages
                        ? "携带图片"
                        : "纯文本"
                    }}
                    ·
                    {{
                      trace.requestRequirements.requiresTools
                        ? "需要工具"
                        : "无需工具"
                    }}
                    · 搜索
                    {{ trace.requestRequirements.webSearch || "未请求" }} ·
                    {{ trace.candidateDecisions.length }} 条候选决策 ·
                    {{ trace.durationMs }} ms
                  </p>
                  <details>
                    <summary>候选选择与跳过原因</summary>
                    <div class="route-candidate-grid">
                      <div
                        v-for="(candidate, index) in trace.candidateDecisions"
                        :key="candidate.providerId + ':' + index"
                        class="route-candidate-item"
                      >
                        <span>
                          #{{ candidate.configuredPosition }}
                          {{ candidate.providerName || candidate.providerId }}
                          <template v-if="candidate.model">
                            · {{ candidate.model }}
                          </template>
                          ·
                          {{
                            candidate.round === null
                              ? "预检"
                              : `第 ${candidate.round} 轮`
                          }}
                          <template
                            v-if="candidate.imageInputConfigured !== null"
                          >
                            · 图片
                            {{
                              candidate.imageInputConfigured ? "开启" : "关闭"
                            }}
                            / {{ candidate.imageInputProbe || "unknown" }}
                          </template>
                        </span>
                        <span
                          class="table-status"
                          :class="routeDecisionStatusClass(candidate)"
                        >
                          {{ routeDecisionLabel(candidate) }}
                        </span>
                      </div>
                    </div>
                  </details>
                </div>
              </article>
              <p v-if="!detail.aiRouteTraces.length" class="keyline">
                {{
                  detail.detailsPurgedAt
                    ? "路由决策明细已按保留期清理。"
                    : "历史执行未记录路由决策，不使用当前配置反推。"
                }}
              </p>
            </section>
            <section class="provider-attempt-section">
              <h3>AI 请求详情</h3>
              <article
                v-for="item in detail.aiProviderAttempts"
                :key="item.id"
                class="trace-item"
              >
                <Route :size="17" />
                <div>
                  <p v-if="item.diagnostics?.imageInputs">
                    {{
                      item.diagnostics.imageInputs.dispatched
                        ? "已发起请求"
                        : "未发起请求"
                    }}
                    · 图片 {{ item.diagnostics.imageInputs.images.length }} 张
                    <a
                      v-for="image in item.diagnostics.imageInputs.images"
                      :key="image.imageInputId"
                      :href="`#image-input-${image.imageInputId}`"
                      @click.prevent="scrollToImage(image.imageInputId)"
                      >查看关联图片
                    </a>
                  </p>
                  <p v-else>未记录图片关联信息</p>
                  <div class="provider-attempt-heading">
                    <strong>{{ item.providerName }} · {{ item.model }}</strong>
                    <span class="provider-attempt-purpose">{{
                      providerAttemptPurpose(item)
                    }}</span>
                  </div>
                  <span class="keyline"
                    >路由 v{{ item.routeVersion }} · Provider v{{
                      item.providerVersion
                    }}</span
                  >
                  <p>
                    Agent 第 {{ item.agentTurn }} 轮 · 路由第
                    {{ item.round }} 轮 / 顺序 {{ item.sequence }} ·
                    {{ routeTracePhaseLabel(item.routePhase) }} ·
                    {{ item.durationMs }} ms · 选择时
                    {{ providerHealthLabel(item.selectionHealthState) }} → 结果
                    {{ providerHealthLabel(item.healthState) }}
                  </p>
                  <span v-if="item.errorCode" class="table-status danger">{{
                    [item.errorCategory, item.errorCode]
                      .filter(Boolean)
                      .join(" · ")
                  }}</span>
                  <span v-if="item.status === 'failed'" class="keyline"
                    >{{ item.retryable ? "可重试" : "不可重试" }} ·
                    {{
                      item.fallbackAllowed ? "允许 Fallback" : "停止 Fallback"
                    }}</span
                  >
                  <p v-if="item.diagnostics" class="keyline">
                    HTTP {{ item.diagnostics.httpStatus ?? "—" }} · 请求
                    {{ item.diagnostics.requestMessageCount }} 条消息 /
                    {{ item.diagnostics.requestCharacters }} 字符 · 响应
                    {{ item.diagnostics.responseBytes ?? "—" }} B · 可见输出
                    {{ item.diagnostics.responseContentCharacters ?? "—" }}
                    字符
                  </p>
                  <p v-if="item.diagnostics" class="keyline">
                    Token：输入 {{ item.diagnostics.promptTokens ?? "—" }} ·
                    输出 {{ item.diagnostics.completionTokens ?? "—" }} · 推理
                    {{ item.diagnostics.reasoningTokens ?? "—" }} · 缓存命中
                    {{ item.diagnostics.cachedPromptTokens ?? "—" }} · 缓存写入
                    {{ item.diagnostics.cacheWritePromptTokens ?? "—" }} ·
                    未命中
                    {{ item.diagnostics.cacheMissPromptTokens ?? "—" }}
                  </p>
                  <span
                    v-if="item.diagnostics?.providerRequestId"
                    class="keyline keyline-block"
                    >Provider Request ID：{{
                      item.diagnostics.providerRequestId
                    }}</span
                  >
                  <span
                    v-if="item.diagnostics?.responseFinishReason"
                    class="keyline keyline-block"
                  >
                    {{
                      item.diagnostics.responseFinishReason === "length" ||
                      item.diagnostics.responseFinishReason.startsWith(
                        "incomplete",
                      )
                        ? "模型输出未完成 · "
                        : ""
                    }}Finish Reason：{{ item.diagnostics.responseFinishReason }}
                  </span>
                  <span v-if="item.diagnostics" class="keyline keyline-block">
                    推理文本／摘要：
                    {{
                      reasoningTextLabel(
                        item.diagnostics.responseReasoningCharacters,
                      )
                    }}
                    · 仅统计上游返回的文本，不代表模型内部推理量</span
                  >
                  <details v-if="item.diagnostics" class="keyline">
                    <summary>诊断标识</summary>
                    <code
                      >client={{
                        item.diagnostics.clientRequestId || "—"
                      }}</code
                    >
                    <code>request={{ item.diagnostics.requestHash }}</code>
                    <code v-if="item.diagnostics.responseBodyHash"
                      >response={{ item.diagnostics.responseBodyHash }}</code
                    >
                  </details>
                  <div class="attempt-payloads">
                    <details
                      v-if="item.rawResponse?.status === 'available'"
                      class="raw-request-diagnostic response-diagnostic"
                      @toggle="
                        ($event.currentTarget as HTMLDetailsElement).open &&
                        !rawResponses[item.id] &&
                        loadRawResponse(item.id)
                      "
                    >
                      <summary>
                        <span><FileJson :size="14" /> 响应与错误详情</span>
                      </summary>
                      <p
                        v-if="responseLoadingId === item.id"
                        class="raw-request-loading"
                      >
                        正在读取…
                      </p>
                      <template v-if="rawResponses[item.id]">
                        <dl class="response-error-fields">
                          <div>
                            <dt>HTTP 状态</dt>
                            <dd>{{ rawResponses[item.id]!.httpStatus }}</dd>
                          </div>
                          <div
                            v-for="(value, key) in rawResponses[item.id]!.error"
                            :key="key"
                          >
                            <dt>{{ key }}</dt>
                            <dd>{{ value }}</dd>
                          </div>
                          <div
                            v-for="(value, key) in rawResponses[item.id]!
                              .requestIds"
                            :key="key"
                          >
                            <dt>{{ key }}</dt>
                            <dd>{{ value }}</dd>
                          </div>
                        </dl>
                        <div class="response-body-heading">
                          <strong>原始响应正文</strong
                          ><button
                            class="button tiny secondary"
                            @click="copyRawResponse(item.id)"
                          >
                            <ClipboardCopy :size="14" />复制{{
                              rawResponses[item.id]!.truncated ? "片段" : "正文"
                            }}
                          </button>
                        </div>
                        <p
                          v-if="rawResponses[item.id]!.truncated"
                          class="keyline"
                        >
                          响应共
                          {{ rawResponses[item.id]!.bytes }} 字节，仅保留前 64
                          KiB 以内内容，复制结果也已截断。
                        </p>
                        <pre>{{
                          rawResponses[item.id]!.body || "（空响应正文）"
                        }}</pre>
                      </template>
                      <LockedHint
                        v-else-if="!sensitiveActive"
                        reason="原始响应需要敏感操作授权。"
                      />
                    </details>
                    <p v-else class="keyline raw-request-unavailable">
                      当前实例无可用原始响应：可能尚未收到完整响应、未曾保存或缓存已过期。
                    </p>
                    <details
                      v-if="item.rawRequest.status === 'available'"
                      class="raw-request-diagnostic"
                      @toggle="
                        ($event.currentTarget as HTMLDetailsElement).open &&
                        rawRequests[item.id] === undefined &&
                        loadRawRequest(item.id)
                      "
                    >
                      <summary>
                        <span><FileJson :size="14" /> 原始请求报文</span>
                        <button
                          v-if="rawRequests[item.id] !== undefined"
                          class="icon-button raw-request-copy"
                          type="button"
                          title="复制原始请求报文"
                          aria-label="复制原始请求报文"
                          @click.prevent.stop="copyRawRequest(item.id)"
                        >
                          <ClipboardCopy :size="14" />
                        </button>
                      </summary>
                      <div
                        v-if="rawRequestLoadingId === item.id"
                        class="raw-request-loading"
                      >
                        <LoaderCircle :size="14" class="spin" /> 正在读取…
                      </div>
                      <pre v-else-if="rawRequests[item.id] !== undefined">{{
                        rawRequests[item.id]
                      }}</pre>
                      <LockedHint
                        v-else-if="!sensitiveActive"
                        reason="原始请求报文需要敏感操作授权。"
                      />
                    </details>
                    <p v-else class="keyline raw-request-unavailable">
                      当前实例未保留此原始请求报文。可能未曾保存、应用已重启、超出最近
                      20 个执行，或由其他实例处理。
                    </p>
                  </div>
                  <details
                    v-if="item.diagnostics?.requestTrace"
                    class="cache-diagnostic"
                  >
                    <summary>
                      <span>缓存诊断</span>
                      <span class="cache-diagnostic-verdict">{{
                        cacheStructureLabel(item.diagnostics.requestTrace)
                      }}</span>
                    </summary>
                    <div class="cache-diagnostic-grid">
                      <div>
                        <span>请求结构</span>
                        <strong
                          >{{
                            item.diagnostics.requestTrace.previousItemCount ??
                            "—"
                          }}
                          →
                          {{ item.diagnostics.requestTrace.items.length }}
                          项</strong
                        >
                      </div>
                      <div>
                        <span>共同前缀</span>
                        <strong
                          >{{
                            item.diagnostics.requestTrace
                              .sharedPrefixItemCount ?? "—"
                          }}
                          项 ·
                          {{
                            percent(
                              item.diagnostics.requestTrace
                                .sharedPrefixItemCount,
                              item.diagnostics.requestTrace.previousItemCount,
                            )
                          }}</strong
                        >
                      </div>
                      <div>
                        <span>固定缓存键</span>
                        <strong>{{
                          item.diagnostics.requestTrace.cacheKeyHash === null
                            ? "未启用"
                            : item.diagnostics.requestTrace
                                  .cacheKeyMatchesPrevious === null
                              ? "已启用 · 待对比"
                              : item.diagnostics.requestTrace
                                    .cacheKeyMatchesPrevious
                                ? "稳定"
                                : "已变化"
                        }}</strong>
                      </div>
                      <div>
                        <span>Provider 实际命中</span>
                        <strong
                          >{{ item.diagnostics.cachedPromptTokens ?? "—" }} /
                          {{ item.diagnostics.promptTokens ?? "—" }} Token ·
                          {{
                            percent(
                              item.diagnostics.cachedPromptTokens,
                              item.diagnostics.promptTokens,
                            )
                          }}</strong
                        >
                      </div>
                    </div>
                    <p class="cache-diagnostic-meta">
                      接口 {{ item.diagnostics.requestTrace.apiKind }} · 配置{{
                        item.diagnostics.requestTrace
                          .configurationMatchesPrevious === null
                          ? "待对比"
                          : item.diagnostics.requestTrace
                                .configurationMatchesPrevious
                            ? "一致"
                            : "变化"
                      }}
                      · 首个差异项：{{
                        item.diagnostics.requestTrace.divergenceIndex === null
                          ? "—"
                          : item.diagnostics.requestTrace.divergenceIndex + 1
                      }}
                      · 区域：{{
                        item.diagnostics.requestTrace.divergenceRegion ?? "—"
                      }}
                      · 原因：{{
                        cacheDivergenceReasonLabel(
                          item.diagnostics.requestTrace.divergenceReason,
                        )
                      }}
                    </p>
                    <details class="cache-diagnostic-details">
                      <summary>逐项哈希与高级诊断</summary>
                      <code
                        >trace={{
                          item.diagnostics.requestTrace.traceKeyHash
                        }}</code
                      >
                      <code
                        >config={{
                          item.diagnostics.requestTrace.configurationHash
                        }}</code
                      >
                      <code v-if="item.diagnostics.requestTrace.cacheKeyHash"
                        >cache={{
                          item.diagnostics.requestTrace.cacheKeyHash
                        }}</code
                      >
                      <div class="request-trace-items">
                        <div
                          v-for="traceItem in item.diagnostics.requestTrace
                            .items"
                          :key="item.id + '-trace-' + traceItem.index"
                          class="request-trace-item"
                        >
                          <strong
                            >#{{ traceItem.index + 1 }} ·
                            {{ traceItem.role }}</strong
                          >
                          <span
                            >{{ traceItem.contentKinds.join(", ") || "text" }} ·
                            文本 {{ traceItem.textCharacters }} 字符 · 图片
                            {{ traceItem.imageCount }} 张 /
                            {{ traceItem.imageBytes }} B</span
                          >
                          <code>item={{ traceItem.itemHash }}</code>
                          <code>prefix={{ traceItem.prefixHash }}</code>
                        </div>
                      </div>
                    </details>
                  </details>
                </div>
              </article>
              <div
                v-if="!detail.aiProviderAttempts.length"
                class="empty-panel compact"
              >
                本次执行没有 AI 调用。
              </div>
            </section>
            <section>
              <h3>AI 图片输入</h3>
              <article
                v-for="item in detail.aiImageInputs"
                :id="`image-input-${item.id}`"
                :key="item.id"
                class="trace-item"
              >
                <Image :size="17" />
                <div>
                  <strong>{{ item.source }} · {{ item.status }}</strong>
                  <ExecutionImageResult
                    :execution-id="detail.id"
                    :image-id="item.id"
                    :diagnostic="item.diagnostics"
                    :attempts="detail.aiProviderAttempts"
                  />
                  <p>
                    {{ item.durationMs }} ms · {{ item.bytes ?? "—" }} B ·
                    {{
                      item.actualMimeType ||
                      item.declaredMimeType ||
                      "未知 MIME"
                    }}
                    · detail={{ item.detail }}
                  </p>
                  <span v-if="item.hostName" class="keyline"
                    >主机：{{ item.hostName }}</span
                  >
                  <span v-if="item.errorCode" class="table-status danger">{{
                    item.errorCode
                  }}</span>
                  <details class="keyline">
                    <summary>诊断标识</summary>
                    <code>source={{ item.sourceHash }}</code>
                    <code>node={{ item.nodeId }}</code>
                  </details>
                </div>
              </article>
              <div
                v-if="!detail.aiImageInputs.length"
                class="empty-panel compact"
              >
                {{
                  detail.detailsPurgedAt
                    ? "图片输入明细已按保留期清理。"
                    : "本次执行没有图片输入。"
                }}
              </div>
            </section>
            <section>
              <h3>AI 工具调用</h3>
              <article
                v-for="item in detail.aiToolExecutions"
                :key="item.id"
                class="trace-item"
              >
                <Search :size="17" />
                <div>
                  <strong
                    >{{
                      pluginToolPresentation(item, detail.nodes)?.title ??
                      scheduledToolName(item.toolName)
                    }}
                    · {{ item.status }}</strong
                  >
                  <p v-if="item.requestDetails?.kind === 'plugin'">
                    插件：{{
                      pluginToolPresentation(item, detail.nodes)?.plugin
                    }}
                    <span
                      v-if="pluginToolPresentation(item, detail.nodes)?.server"
                    >
                      · MCP：{{
                        pluginToolPresentation(item, detail.nodes)?.server
                      }}
                    </span>
                  </p>
                  <p
                    v-if="
                      (item.requestDetails?.kind === 'plugin' ||
                        item.requestDetails?.kind === 'generated-attachment') &&
                      pluginToolErrorLabel(item.errorCode)
                    "
                  >
                    {{ pluginToolErrorLabel(item.errorCode) }}
                  </p>
                  <p v-if="pluginCommandErrorLabel(item.responseDetails)">
                    {{ pluginCommandErrorLabel(item.responseDetails) }}
                  </p>
                  <div
                    v-if="item.requestDetails?.kind === 'plugin'"
                    class="muted"
                  >
                    <p>{{ pluginDeliveryLabel(item.responseDetails) }}</p>
                    <div
                      v-for="image in pluginImageRows(
                        item.responseDetails,
                        detail.aiProviderAttempts,
                      )"
                      :id="
                        image.anchorId
                          ? `image-input-${image.anchorId}`
                          : undefined
                      "
                      :key="image.key"
                      class="tool-image-diagnostic"
                    >
                      <strong>工具图片 · 第 {{ image.block }} 个内容块</strong>
                      <p>{{ image.state }}</p>
                      <p v-if="image.dimensions">
                        {{ image.dimensions }} · {{ image.bytes }} 字节<span
                          v-if="image.firstFrameOnly"
                        >
                          · 仅首帧</span
                        >
                      </p>
                    </div>
                    <p v-if="item.responseDetails?.diagnosticVersion === 1">
                      本次交付
                      {{ item.responseDetails.deliveredCharacters }} 字符 ·
                      单次上限 {{ item.responseDetails.outputLimit }} · 剩余
                      {{ item.responseDetails.remainingAfter }}
                    </p>
                    <p
                      v-if="
                        typeof item.responseDetails?.responseBytes === 'number'
                      "
                    >
                      网络响应 {{ item.responseDetails.responseBytes }} 字节 ·
                      整理后
                      {{ item.responseDetails.normalizedCharacters }} 字符
                    </p>
                    <p v-if="item.responseDetails?.resultRef">
                      结果引用：{{
                        item.responseDetails.resultRef
                      }}。正文仅运行期间暂存，结束后释放。
                    </p>
                    <p v-if="item.responseDetails?.parentToolCallId">
                      来源工具调用：{{ item.responseDetails.parentToolCallId }}
                    </p>
                  </div>
                  <p v-if="item.toolName === 'import_chat_attachment'">
                    {{
                      item.responseDetails?.outcome === "success"
                        ? item.responseDetails?.target === "image_generator"
                          ? "已导入生图插件，可用于改图。文件随任务清理。"
                          : "已导入；分析结果请查看后续命令。文件随任务清理。"
                        : "附件未完成导入。"
                    }}
                    <template v-if="item.responseDetails?.filename"
                      >文件：{{ item.responseDetails.filename }}；</template
                    >
                    <template v-if="item.responseDetails?.sizeBytes"
                      >大小：{{
                        item.responseDetails.sizeBytes
                      }}
                      字节；</template
                    >
                    <template v-if="item.responseDetails?.reused"
                      >复用本次任务已有文件。</template
                    >
                  </p>
                  <p v-if="item.toolName === 'view_chat_image'">
                    {{ imageToolLabel(item.responseDetails) }} ·
                    {{ item.durationMs }} ms
                    <span v-if="item.responseDetails?.image_ref">
                      · {{ item.responseDetails.image_ref }}</span
                    >
                  </p>
                  <p
                    v-if="memoryToolLabel(item.toolName, item.responseDetails)"
                  >
                    {{ memoryToolLabel(item.toolName, item.responseDetails) }}
                  </p>
                  <p v-if="memeToolLabel(item.toolName, item.responseDetails)">
                    {{ item.durationMs }} ms ·
                    {{ memeToolLabel(item.toolName, item.responseDetails) }}
                  </p>
                  <p v-else-if="item.requestDetails?.kind === 'plugin'">
                    {{ item.durationMs }} ms ·
                    {{
                      item.status === "succeeded"
                        ? "工具执行成功"
                        : "工具执行失败"
                    }}
                  </p>
                  <p v-else>
                    {{ item.durationMs }} ms · 结果
                    {{ item.resultCount ?? "—" }} 条
                  </p>
                  <p
                    v-if="
                      typeof item.requestDetails?.orderingWaitMs === 'number'
                    "
                  >
                    调用前等待操作顺序
                    {{ waitSeconds(item.requestDetails.orderingWaitMs) }} 秒
                  </p>
                  <span v-if="item.errorCode" class="table-status danger">{{
                    item.errorCode
                  }}</span>
                  <span
                    v-else-if="item.responseDetails?.outcome === 'no_results'"
                    class="table-status warning"
                    title="AI_WEB_SEARCH_NO_RESULTS"
                    >搜索无结果</span
                  >
                  <MemorySources
                    v-if="
                      typeof item.requestDetails?.retrievalId === 'string' &&
                      Array.isArray(item.responseDetails?.sourceRefs)
                    "
                    :retrieval-id="item.requestDetails.retrievalId"
                    :refs="
                      item.responseDetails.sourceRefs.filter(
                        (value): value is string => typeof value === 'string',
                      )
                    "
                  />
                  <details class="keyline">
                    <summary>诊断标识</summary>
                    <template v-if="item.requestDetails?.kind === 'plugin'">
                      <code>tool={{ item.toolName }}</code>
                      <code
                        >plugin={{
                          pluginToolPresentation(item, detail.nodes)?.id
                        }}</code
                      >
                      <code
                        >revision={{
                          pluginToolPresentation(item, detail.nodes)?.revision
                        }}</code
                      >
                    </template>
                    <code>query={{ item.queryHash }}</code>
                    <code>call={{ item.toolCallId }}</code>
                  </details>
                  <details
                    v-if="item.requestDetails || item.responseDetails"
                    class="keyline"
                  >
                    <summary>
                      {{
                        item.requestDetails?.kind === "plugin"
                          ? "插件调用诊断"
                          : "请求与返回诊断"
                      }}
                    </summary>
                    <pre>{{
                      JSON.stringify(
                        {
                          request: item.requestDetails,
                          response: item.responseDetails,
                        },
                        null,
                        2,
                      )
                    }}</pre>
                  </details>
                </div>
              </article>
              <div
                v-if="!detail.aiToolExecutions.length"
                class="empty-panel compact"
              >
                {{
                  detail.detailsPurgedAt
                    ? "工具调用明细已按保留期清理。"
                    : "本次执行没有工具调用。"
                }}
              </div>
            </section>
            <section id="execution-outbound">
              <h3>出站发送</h3>
              <GeneratedImageDeliveries
                :execution-id="detail.id"
                :sensitive-active="sensitiveActive"
              />
              <MemeDeliveries
                :execution-id="detail.id"
                :sensitive-active="sensitiveActive"
              />
              <p
                v-if="
                  detail.status === 'closed' &&
                  detail.deliveries.some((item) => item.status === 'unknown')
                "
                class="keyline"
              >
                {{
                  detail.startupClosure
                    ? "执行因进程中断自动关闭；发送结果仍未知，保留待核实提示，不自动重发。"
                    : "执行已人工关闭；发送结果仍未知，不再自动重试，也不再计入待处理告警。"
                }}
              </p>
              <article
                v-for="item in detail.deliveries.filter(
                  (delivery) => delivery.kind !== 'meme',
                )"
                :key="item.id"
                class="trace-item"
              >
                <span class="trace-dot" :class="item.status"></span>
                <div>
                  <strong>{{ item.nodeId }} · {{ item.status }}</strong>
                  <p>
                    {{ item.attemptCount }} 次尝试 ·
                    {{ item.errorCode || "无错误" }}
                  </p>
                </div>
              </article>
            </section>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>
