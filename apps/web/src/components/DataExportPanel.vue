<script setup lang="ts">
import { Download, FileJson2, X } from "@lucide/vue";
import { onMounted, reactive, ref, watch } from "vue";

import CursorPagination from "./CursorPagination.vue";
import StatusBadge from "./StatusBadge.vue";
import { useCursorPager } from "../composables/useCursorPager";
import {
  apiPageRequest,
  apiRequest,
  downloadFile,
  errorMessage,
  jsonBody,
} from "../services/api";
import { formatDateTime, formatTime } from "../utils/format";
import { enumLabel } from "../utils/status-labels";

export interface ExportChatOption {
  id: string;
  providerChatId: string;
  displayName: string | null;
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

const props = defineProps<{
  chatOptions: readonly ExportChatOption[];
  sensitiveActive: boolean;
}>();

const emit = defineEmits<{
  feedback: [text: string, isError: boolean];
}>();

function localDateTime(value: Date) {
  const offset = value.getTimezoneOffset() * 60_000;
  return new Date(value.getTime() - offset).toISOString().slice(0, 16);
}

const exportPreview = ref<DataExportJob | null>(null);
const exportConfirmed = ref(false);
const exportPreviewBusy = ref(false);
const exportConfirmBusy = ref(false);
const exportCancelBusyIds = reactive(new Set<string>());
const exportDownloadBusyIds = reactive(new Set<string>());

const exportForm = reactive({
  chatId: "",
  sentFrom: localDateTime(new Date(Date.now() - 24 * 60 * 60 * 1_000)),
  sentTo: localDateTime(new Date()),
  includeMessages: true,
  includeExecutions: true,
});

const exportPager = useCursorPager<DataExportJob>((cursor) => {
  const query = new URLSearchParams({ limit: "10" });
  if (cursor !== null) query.set("cursor", cursor);
  return apiPageRequest<DataExportJob[]>(`/api/v1/exports?${query}`);
});
const exportJobs = exportPager.items;

async function loadExports(reset = false): Promise<boolean> {
  try {
    await (reset ? exportPager.first() : exportPager.refresh());
    return true;
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
    return false;
  }
}

async function changePage(action: () => Promise<boolean>) {
  emit("feedback", "", false);
  try {
    await action();
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  }
}

async function previewExport() {
  if (
    exportPreviewBusy.value ||
    (!exportForm.includeMessages && !exportForm.includeExecutions)
  )
    return;
  exportPreviewBusy.value = true;
  emit("feedback", "", false);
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
    emit(
      "feedback",
      refreshed
        ? "已冻结导出范围，请核对记录数后确认生成。"
        : "已冻结导出范围，但列表刷新失败，请稍后刷新。",
      !refreshed,
    );
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  } finally {
    exportPreviewBusy.value = false;
  }
}

async function confirmExport() {
  if (
    exportPreview.value === null ||
    !exportConfirmed.value ||
    !props.sensitiveActive ||
    exportConfirmBusy.value
  ) {
    return;
  }
  const preview = exportPreview.value;
  exportConfirmBusy.value = true;
  emit("feedback", "", false);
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
    emit(
      "feedback",
      refreshed
        ? "已确认导出，可在有效窗口内下载 JSONL。"
        : "已确认导出，但列表刷新失败，请稍后刷新。",
      !refreshed,
    );
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  } finally {
    exportConfirmBusy.value = false;
  }
}

async function cancelExport(job: DataExportJob) {
  if (!props.sensitiveActive || exportCancelBusyIds.has(job.id)) return;
  exportCancelBusyIds.add(job.id);
  emit("feedback", "", false);
  try {
    const revoked = await apiRequest<DataExportJob>(
      `/api/v1/exports/${job.id}`,
      { method: "DELETE" },
    );
    if (exportPreview.value?.id === job.id) exportPreview.value = null;
    exportJobs.value = exportJobs.value.map((item) =>
      item.id === revoked.id ? revoked : item,
    );
    emit("feedback", "已取消本次导出冻结。", false);
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  } finally {
    exportCancelBusyIds.delete(job.id);
  }
}

async function downloadExport(job: DataExportJob) {
  if (!props.sensitiveActive || exportDownloadBusyIds.has(job.id)) return;
  exportDownloadBusyIds.add(job.id);
  emit("feedback", "", false);
  try {
    const file = await downloadFile(`/api/v1/exports/${job.id}/download`);
    const url = URL.createObjectURL(file.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = file.filename;
    anchor.click();
    URL.revokeObjectURL(url);
    const refreshed = await loadExports();
    emit(
      "feedback",
      refreshed
        ? "导出文件已开始下载。"
        : "导出文件已开始下载，但列表刷新失败，请稍后刷新。",
      !refreshed,
    );
  } catch (cause) {
    emit("feedback", errorMessage(cause), true);
  } finally {
    exportDownloadBusyIds.delete(job.id);
  }
}

watch(
  () => props.sensitiveActive,
  (active) => {
    if (!active) {
      exportPreview.value = null;
      exportConfirmed.value = false;
    }
  },
);

onMounted(() => {
  void loadExports(true);
});
</script>

<template>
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
          <option v-for="chat in chatOptions" :key="chat.id" :value="chat.id">
            {{ chat.displayName || chat.providerChatId }}
          </option>
        </select></label
      ><label
        ><span>开始时间</span
        ><input v-model="exportForm.sentFrom" type="datetime-local" required
      /></label>
      <label
        ><span>结束时间</span
        ><input v-model="exportForm.sentTo" type="datetime-local" required
      /></label>
      <fieldset class="export-types">
        <legend>数据类型</legend>
        <label class="checkbox-field"
          ><input v-model="exportForm.includeMessages" type="checkbox" /><span
            >消息正文与附件元数据</span
          ></label
        ><label class="checkbox-field"
          ><input v-model="exportForm.includeExecutions" type="checkbox" /><span
            >执行摘要</span
          ></label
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
            !sensitiveActive || exportCancelBusyIds.has(exportPreview.id)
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
          <span>执行</span><strong>{{ exportPreview.executionCount }}</strong>
        </div>
        <div>
          <span>总记录</span><strong>{{ exportPreview.recordCount }}</strong>
        </div>
        <div>
          <span>预估大小</span
          ><strong
            >{{ Math.ceil(exportPreview.estimatedBytes / 1024) }} KiB</strong
          >
        </div>
      </div>
      <p>
        快照时间 {{ formatDateTime(exportPreview.snapshotAt) }} · 当前阶段有效至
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
          :disabled="!exportConfirmed || !sensitiveActive || exportConfirmBusy"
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
            !sensitiveActive || exportDownloadBusyIds.has(exportPreview.id)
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
                  !sensitiveActive || exportDownloadBusyIds.has(job.id)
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
</template>
