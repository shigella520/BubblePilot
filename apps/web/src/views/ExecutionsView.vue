<script setup lang="ts">
import {
  ChartColumn,
  FileClock,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import AiUsagePanel from "../components/AiUsagePanel.vue";
import AuditEventsPanel, {
  type AuditEventItem,
} from "../components/AuditEventsPanel.vue";
import CopyableId from "../components/CopyableId.vue";
import CursorPagination from "../components/CursorPagination.vue";
import DismissibleMessage from "../components/DismissibleMessage.vue";
import ExecutionDetailDialog from "../components/ExecutionDetailDialog.vue";
import ExecutionTimingSummary from "../components/ExecutionTimingSummary.vue";
import SectionNavigation from "../components/SectionNavigation.vue";
import { useAsyncFeedback } from "../composables/useAsyncFeedback";
import { useCursorPager } from "../composables/useCursorPager";
import { apiPageRequest, apiRequest } from "../services/api";
import { confirmAction } from "../services/confirm";
import { useSessionStore } from "../stores/session";
import {
  formatCacheRate,
  formatTokenCount,
  type ExecutionDetail,
  type ExecutionSummary,
} from "../utils/execution-diagnostics";
import { formatDateTime } from "../utils/format";

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const { message, messageIsError, clear, showInfo, showError } =
  useAsyncFeedback();

const detail = ref<ExecutionDetail | null>(null);
const detailReturnFocus = ref<HTMLElement | null>(null);
const recoveryBusy = ref(false);
const detailLoadingId = ref<string | null>(null);
let inspectRequestId = 0;

const recoveryOnly = computed(() => route.query.attention === "recovery");
const unknownOnly = computed(
  () => route.query.attention === "unknown-outbound",
);

const executionPager = useCursorPager<ExecutionSummary>((cursor) => {
  const query = new URLSearchParams({ limit: "10" });
  if (recoveryOnly.value) {
    query.set("status", "retrying,failed,dead-lettered");
  }
  if (unknownOnly.value) query.set("attention", "unknown-outbound");
  if (cursor !== null) query.set("cursor", cursor);
  return apiPageRequest<ExecutionSummary[]>(`/api/v1/executions?${query}`);
});
const auditPager = useCursorPager<AuditEventItem>((cursor) => {
  const query = new URLSearchParams({ limit: "10" });
  if (cursor !== null) query.set("cursor", cursor);
  return apiPageRequest<AuditEventItem[]>(`/api/v1/audit-events?${query}`);
});
const executions = executionPager.items;
const audits = auditPager.items;
const busy = computed(() => executionPager.busy.value || auditPager.busy.value);

async function load(reset = false): Promise<boolean> {
  if (!session.authenticated) {
    executionPager.clear();
    auditPager.clear();
    return false;
  }
  clear();
  try {
    const requests = [
      reset ? executionPager.first() : executionPager.refresh(),
    ];
    if (session.sensitiveActive) {
      requests.push(reset ? auditPager.first() : auditPager.refresh());
    } else {
      auditPager.clear();
    }
    await Promise.all(requests);
    return true;
  } catch (cause) {
    showError(cause);
    return false;
  }
}

async function changePage(action: () => Promise<boolean>) {
  clear();
  try {
    await action();
  } catch (cause) {
    showError(cause);
  }
}

async function toggleRecoveryOnly() {
  await router.replace({
    query: recoveryOnly.value ? {} : { attention: "recovery" },
  });
}

async function inspect(id: string) {
  if (!session.authenticated) return;
  if (detail.value === null && document.activeElement instanceof HTMLElement) {
    detailReturnFocus.value = document.activeElement;
  }
  const requestId = ++inspectRequestId;
  detailLoadingId.value = id;
  clear();
  try {
    const loaded = await apiRequest<ExecutionDetail>(
      `/api/v1/executions/${id}`,
    );
    if (requestId !== inspectRequestId) return;
    detail.value = loaded;
  } catch (cause) {
    if (requestId !== inspectRequestId) return;
    showError(cause);
  } finally {
    if (requestId === inspectRequestId) detailLoadingId.value = null;
  }
}

function clearDetail() {
  inspectRequestId += 1;
  detailLoadingId.value = null;
  detail.value = null;
  detailReturnFocus.value = null;
}

function onDialogFeedback(text: string, isError: boolean) {
  if (!text) clear();
  else if (isError) showError(text);
  else showInfo(text);
}

async function anchorExecutionEntry() {
  // Explicit section links win; query-only links should return to the list when
  // the detail closes. SectionNavigation owns scrolling and async re-anchoring.
  if (!route.hash) {
    await router.replace({ query: route.query, hash: "#executions" });
  }
}

async function loadSelected() {
  const executionId = route.query.executionId;
  const tasks: Promise<unknown>[] = [load(true)];
  if (typeof executionId === "string") tasks.push(inspect(executionId));
  await Promise.all(tasks);
  if (
    recoveryOnly.value ||
    unknownOnly.value ||
    typeof executionId === "string"
  ) {
    await anchorExecutionEntry();
  }
}

async function closeRecoveryQueue() {
  if (!session.sensitiveActive || recoveryBusy.value || !recoveryOnly.value)
    return;
  if (
    !(await confirmAction(
      "确认批量关闭整个恢复队列中的待恢复任务？范围包含所有分页中的等待重试、失败和死信记录；正在执行的任务不受影响。关闭后停止重试、不重发消息，保留执行历史。发送结果未知的记录也会关闭并退出待处理告警，但不代表发送成功，请先核对聊天。",
    ))
  )
    return;
  recoveryBusy.value = true;
  clear();
  try {
    const result = await apiRequest<{ closedCount: number }>(
      "/api/v1/executions/recovery/close",
      { method: "POST" },
    );
    clearDetail();
    const refreshed = await executionPager.first().catch(() => false);
    showInfo(
      `已批量关闭 ${result.closedCount} 条任务。${refreshed ? "" : "列表刷新失败，请手动刷新。"}`,
    );
  } catch (cause) {
    showError(cause);
  } finally {
    recoveryBusy.value = false;
  }
}

async function recover(action: "retry" | "close") {
  if (detail.value === null || !session.sensitiveActive || recoveryBusy.value)
    return;
  const isRerun =
    ["succeeded", "skipped", "closed"].includes(detail.value.status) ||
    detail.value.deliveries.some((delivery) => delivery.status === "confirmed");
  if (
    !(await confirmAction(
      action === "retry"
        ? isRerun
          ? "确认使用工作流当前最新定义重新执行该消息？若原执行或此前重试已向聊天发送过回复，本次会再次发送一条新回复，原执行历史保留。"
          : "确认使用工作流当前最新定义创建一条新的恢复执行？若此前已有成功的重试记录，本次可能向聊天再次发送新回复；原执行历史会保留。"
        : detail.value.deliveries.some(
              (delivery) => delivery.status === "unknown",
            )
          ? "此消息可能已经发送，请先核对对应聊天。关闭后将不再显示待处理告警，但发送结果仍保留为未知，不会重新发送。确认关闭？"
          : "确认人工关闭这条失败执行？",
    ))
  )
    return;
  recoveryBusy.value = true;
  clear();
  try {
    const result = await apiRequest<ExecutionDetail>(
      `/api/v1/executions/${detail.value.id}/${action}`,
      action === "retry"
        ? {
            method: "POST",
            body: JSON.stringify({
              allowDuplicateDelivery: true,
              useLatestDefinition: true,
            }),
          }
        : { method: "POST" },
    );
    detail.value = result;
    if (await executionPager.refresh()) {
      showInfo(
        action === "retry"
          ? isRerun
            ? "已提交后台重跑，当前详情将自动刷新进度。"
            : "已创建恢复执行并在后台运行，当前详情将自动刷新进度。"
          : "执行已人工关闭。",
      );
    }
  } catch (cause) {
    showError(cause);
  } finally {
    recoveryBusy.value = false;
  }
}

watch(
  () => route.query.attention,
  async () => {
    clearDetail();
    executionPager.clear();
    await changePage(executionPager.first);
    await anchorExecutionEntry();
  },
);
watch(
  () => route.query.executionId,
  async (executionId) => {
    if (typeof executionId === "string") {
      await anchorExecutionEntry();
      await inspect(executionId);
    }
  },
);

// Keep in-flight executions current: refresh the visible page while any row
// is still active, and poll an open active execution detail every 3s until it
// reaches a terminal state.
let activeRefreshTimer: number | null = null;
let detailPollTimer: number | null = null;
let detailPollBusy = false;

async function pollActiveDetail() {
  const current = detail.value;
  if (
    current === null ||
    detailPollBusy ||
    document.visibilityState !== "visible" ||
    !["created", "running"].includes(current.status)
  )
    return;
  const expectedId = current.id;
  const requestId = inspectRequestId;
  detailPollBusy = true;
  try {
    const updated = await apiRequest<ExecutionDetail>(
      `/api/v1/executions/${expectedId}`,
    );
    if (requestId !== inspectRequestId || detail.value?.id !== expectedId)
      return;
    const wasActive = ["created", "running"].includes(detail.value.status);
    detail.value = updated;
    if (wasActive && !["created", "running"].includes(updated.status)) {
      void executionPager.refresh();
    }
  } catch {
    // Transient poll failures are silent; the next tick retries automatically.
  } finally {
    detailPollBusy = false;
  }
}

onMounted(() => {
  if (session.authenticated) void loadSelected();
  activeRefreshTimer = window.setInterval(() => {
    if (
      document.visibilityState !== "visible" ||
      detail.value !== null ||
      executionPager.busy.value ||
      !executions.value.some((item) =>
        ["created", "running", "retrying"].includes(item.status),
      )
    )
      return;
    void executionPager.refresh();
  }, 15_000);
  detailPollTimer = window.setInterval(() => {
    void pollActiveDetail();
  }, 3_000);
});
onBeforeUnmount(() => {
  if (activeRefreshTimer !== null) window.clearInterval(activeRefreshTimer);
  if (detailPollTimer !== null) window.clearInterval(detailPollTimer);
});
watch(
  () => session.authenticated,
  (active) => {
    if (active) void loadSelected();
    else {
      executionPager.clear();
      auditPager.clear();
      clearDetail();
    }
  },
);
watch(
  () => session.sensitiveActive,
  (active) => {
    if (active) void changePage(() => auditPager.first());
    else auditPager.clear();
  },
);
</script>

<template>
  <main class="page-container split-admin-page reveal">
    <aside class="admin-sidebar">
      <div>
        <p class="eyebrow">可追溯</p>
        <h1>执行与审计</h1>
      </div>
      <SectionNavigation
        :items="[
          { id: 'executions', label: '执行记录', icon: FileClock },
          { id: 'ai-usage', label: '用量与缓存', icon: ChartColumn },
          { id: 'audit', label: '审计事件', icon: ShieldCheck },
        ]"
      />
      <div class="sidebar-note">
        普通轨迹只显示元数据、错误码和哈希；原始模型请求与响应需敏感授权后查看。
      </div>
    </aside>
    <div class="admin-workspace">
      <DismissibleMessage
        v-if="message"
        :error="messageIsError"
        @close="clear"
        >{{ message }}</DismissibleMessage
      >
      <section id="executions" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">执行轨迹</p>
            <h2>工作流执行</h2>
            <p v-if="unknownOnly" class="keyline">
              待处理未知发送：仅显示存在未知发送且尚未关闭的执行。请核对聊天后在详情中人工关闭；关闭不代表发送成功。
            </p>
            <p v-else-if="recoveryOnly" class="keyline">
              待恢复执行：仅显示等待重试、失败及死信记录，已关闭记录不再列入。
            </p>
            <p class="keyline">
              回复缓存命中仅统计 ai-chat 对话请求；图片摘要等辅助请求不计入。
            </p>
          </div>
          <div class="row-actions">
            <button
              v-if="recoveryOnly"
              class="button secondary"
              :disabled="
                !session.sensitiveActive ||
                recoveryBusy ||
                busy ||
                !executions.length
              "
              :aria-busy="recoveryBusy"
              :title="
                session.sensitiveActive
                  ? '关闭整个恢复队列，包含所有分页'
                  : '需要敏感操作授权（点击顶栏钥匙图标解锁）'
              "
              @click="closeRecoveryQueue"
            >
              <XCircle :size="16" />{{ recoveryBusy ? "关闭中…" : "批量关闭" }}
            </button>
            <button
              v-if="unknownOnly || recoveryOnly"
              class="button secondary"
              @click="router.replace({ query: {} })"
            >
              查看全部执行
            </button>
            <button
              class="button tiny"
              :class="recoveryOnly ? 'primary' : 'secondary'"
              @click="toggleRecoveryOnly"
            >
              恢复队列</button
            ><button
              class="button secondary"
              :disabled="busy"
              @click="load(false)"
            >
              <RefreshCw :size="16" />刷新
            </button>
          </div>
        </div>
        <div class="table-shell">
          <table class="execution-list-table">
            <thead>
              <tr>
                <th>工作流</th>
                <th>聊天</th>
                <th>调用模型</th>
                <th>回复缓存命中</th>
                <th>状态 / 耗时</th>
                <th>时间</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!executions.length">
                <td colspan="7" class="empty-cell">
                  {{
                    unknownOnly
                      ? "暂无待处理未知发送"
                      : recoveryOnly
                        ? "暂无待恢复执行"
                        : "暂无执行"
                  }}
                </td>
              </tr>
              <tr v-for="item in executions" :key="item.id">
                <td>
                  <span v-if="item.triggerEvent" class="keyline"
                    >空闲主动交流</span
                  ><RouterLink
                    v-if="item.workflowId"
                    class="execution-list-name"
                    :to="`/automation/${item.workflowId}`"
                    :title="`打开工作流「${item.workflowName}」`"
                    ><strong>{{ item.workflowName }}</strong></RouterLink
                  ><strong
                    v-else
                    class="execution-list-name"
                    :title="item.workflowName"
                    >{{ item.workflowName }}</strong
                  ><span class="keyline"
                    >v{{ item.workflowVersion }} ·
                    <CopyableId :value="item.id" /></span
                  ><span v-if="item.recoveryAttempt" class="keyline"
                    >恢复 #{{ item.recoveryAttempt }}</span
                  ><span
                    v-if="item.reconciled"
                    class="keyline"
                    title="BlueBubbles 漏推，由消息补录对账补入后触发"
                    >补录触发</span
                  >
                </td>
                <td>
                  <strong>{{
                    item.chatDisplayName || item.providerChatId || "—"
                  }}</strong>
                  <span
                    v-if="item.chatDisplayName && item.providerChatId"
                    class="keyline"
                    >{{ item.providerChatId }}</span
                  >
                </td>
                <td>
                  <ul
                    v-if="item.calledModels?.length"
                    class="execution-model-list"
                    aria-label="按首次调用排序的模型"
                  >
                    <li
                      v-for="model in item.calledModels"
                      :key="model"
                      :title="model"
                    >
                      {{ model }}
                    </li>
                  </ul>
                  <span v-else class="muted">—</span>
                </td>
                <td>
                  <span class="cache-rate-line">
                    <strong>{{ formatCacheRate(item.cacheHitRate) }}</strong>
                  </span>
                  <span v-if="item.cachedPromptTokens !== null" class="keyline"
                    >{{ formatTokenCount(item.cachedPromptTokens) }} /
                    {{ formatTokenCount(item.cacheEligiblePromptTokens) }}</span
                  >
                </td>
                <td>
                  <ExecutionTimingSummary
                    :timing="item.timing"
                    :status="item.status"
                    compact
                  />
                </td>
                <td>{{ formatDateTime(item.createdAt) }}</td>
                <td>
                  <button
                    class="button tiny secondary"
                    :disabled="detailLoadingId === item.id"
                    :aria-busy="detailLoadingId === item.id"
                    @click="inspect(item.id)"
                  >
                    <Search :size="14" />{{
                      detailLoadingId === item.id ? "加载中…" : "详情"
                    }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <CursorPagination
          :page="executionPager.pageNumber.value"
          :item-count="executions.length"
          :busy="executionPager.busy.value"
          :has-previous="executionPager.hasPrevious.value"
          :has-next="executionPager.hasNext.value"
          @previous="changePage(executionPager.previous)"
          @next="changePage(executionPager.next)"
        />
      </section>
      <AiUsagePanel id="ai-usage" />
      <AuditEventsPanel
        :sensitive-active="session.sensitiveActive"
        :audits="audits"
        :page="auditPager.pageNumber.value"
        :busy="auditPager.busy.value"
        :has-previous="auditPager.hasPrevious.value"
        :has-next="auditPager.hasNext.value"
        @previous="changePage(auditPager.previous)"
        @next="changePage(auditPager.next)"
      />
    </div>
  </main>
  <ExecutionDetailDialog
    :detail="detail"
    :sensitive-active="session.sensitiveActive"
    :recovery-busy="recoveryBusy"
    :unknown-only="unknownOnly"
    :return-focus-to="detailReturnFocus"
    @close="clearDetail"
    @recover="recover"
    @feedback="onDialogFeedback"
  />
</template>
