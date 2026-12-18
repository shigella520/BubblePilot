<script setup lang="ts">
import {
  withAsrProviderOptions,
  type AsrProviderOption,
} from "../utils/workflow-block-options";
import { useDirtyGuard } from "../composables/useDirtyGuard";
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call */
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CircleDot,
  Download,
  LoaderCircle,
  Power,
} from "@lucide/vue";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";

import AdminDetailDialog from "../components/AdminDetailDialog.vue";
import DismissibleMessage from "../components/DismissibleMessage.vue";
import BotIdentityPanel from "../components/workflow/BotIdentityPanel.vue";
import WorkflowEditor from "../components/workflow/WorkflowEditor.vue";
import { apiAllPages, apiRequest, errorMessage } from "../services/api";

import { selectWorkflowVersion } from "../utils/workflow-version";

const route = useRoute();
const router = useRouter();
const workflowId = computed(() => String(route.params.workflowId ?? ""));
// `/automation/new` is a static route, so it has no `workflowId` param.
// Check the full route as well to avoid treating a new workflow as a missing
// existing workflow and showing a misleading not-found error.
const isNew = computed(
  () => route.path === "/automation/new" || workflowId.value === "new",
);
const blocks = ref<any[]>([]);
const workflowName = ref("");
const definition = ref<any | undefined>(undefined);
const workflowStatus = ref("draft");
const publishedVersion = ref<number | null>(null);
const candidateVersion = ref<number | null>(null);
const busy = ref(false);
const loadFailed = ref(false);
const enableBusy = ref(false);
const message = ref("");
const messageIsError = ref(false);
const idleConfirmation = ref<{
  chats: string[];
  action: () => Promise<void>;
} | null>(null);
function confirmIdle(
  nextDefinition: any,
  action: () => Promise<void>,
): boolean {
  const triggerConfig = nextDefinition?.nodes?.find(
    (node: any) => node.type === "message-trigger",
  )?.config;
  const enabled = [triggerConfig?.idle, triggerConfig?.scheduled].filter(
    (value) => value?.enabled,
  );
  if (!enabled.length) return false;
  const choices =
    blocks.value
      .find((block: any) => block.type === "message-trigger")
      ?.config?.find((field: any) => field.name === "chatIds")?.options ?? [];
  idleConfirmation.value = {
    chats: [
      ...new Set<string>(enabled.flatMap((value) => value.chatIds ?? [])),
    ].map(
      (id: string) =>
        choices.find((choice: any) => choice.value === id)?.label ?? id,
    ),
    action,
  };
  return true;
}
async function approveIdle() {
  const pending = idleConfirmation.value;
  idleConfirmation.value = null;
  await pending?.action();
}
const saveState = ref<"saved" | "dirty" | "saving" | "error">("saved");
// An unsaved or failed save must not be lost by navigating away.
useDirtyGuard(() => saveState.value === "dirty" || saveState.value === "error");

interface AiRouteOption {
  id: string;
  name: string;
}

interface ChatOption {
  providerChatId: string;
  displayName: string;
}

function enrichActionBlocks(
  actionBlocks: any[],
  aiRoutes: AiRouteOption[],
  chats: ChatOption[],
) {
  return actionBlocks.map((block) => ({
    ...block,
    config: block.config.map((item: any) => {
      if (block.type === "ai-chat" && item.name === "providerRouteId") {
        return {
          ...item,
          options: aiRoutes.map((aiRoute) => ({
            value: aiRoute.id,
            label: aiRoute.name,
          })),
        };
      }
      if (block.type === "message-trigger" && item.name === "chatIds") {
        return {
          ...item,
          options: chats.map((chat) => ({
            value: chat.providerChatId,
            label: chat.displayName || chat.providerChatId,
          })),
        };
      }
      return item;
    }),
  }));
}

const applyVersionDefinition = (versions: any[]) => {
  const requestedVersion = Number(route.query.version);
  const candidate = selectWorkflowVersion(
    versions,
    publishedVersion.value,
    Number.isInteger(requestedVersion) && requestedVersion > 0
      ? requestedVersion
      : undefined,
  );
  if (candidate) {
    workflowName.value = candidate.workflowName;
    definition.value = candidate.definition;
    candidateVersion.value = candidate.version;
  }
};

async function load() {
  busy.value = true;
  loadFailed.value = false;
  message.value = "";
  try {
    const editingExisting = !isNew.value;
    const [actionBlocks, aiRoutes, asrProviders, chats, workflows, versions] =
      await Promise.all([
        apiRequest<any[]>("/api/v1/workflows/action-blocks"),
        apiRequest<AiRouteOption[]>("/api/v1/ai/routes"),
        apiRequest<AsrProviderOption[]>("/api/v1/asr/providers"),
        apiAllPages<ChatOption>("/api/v1/chats?limit=100"),
        editingExisting
          ? apiRequest<any[]>("/api/v1/workflows")
          : Promise.resolve(null),
        editingExisting
          ? apiRequest<any[]>(`/api/v1/workflows/${workflowId.value}/versions`)
          : Promise.resolve(null),
      ]);
    blocks.value = withAsrProviderOptions(
      enrichActionBlocks(actionBlocks, aiRoutes, chats),
      asrProviders,
    );
    if (editingExisting) {
      const workflow = workflows?.find((item) => item.id === workflowId.value);
      if (!workflow) throw new Error("工作流不存在或已删除。");
      workflowName.value = workflow.name;
      workflowStatus.value = workflow.status;
      publishedVersion.value = workflow.publishedVersion;
      if (versions) applyVersionDefinition(versions);
    }
  } catch (cause) {
    // Never render an editable empty canvas that would save to a missing id.
    loadFailed.value = true;
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    busy.value = false;
  }
}

async function create(name: string, nextDefinition: any) {
  saveState.value = "saving";
  try {
    const version = await apiRequest<any>("/api/v1/workflows", {
      method: "POST",
      body: JSON.stringify({
        name: name || "新工作流",
        definition: nextDefinition,
      }),
      headers: { "content-type": "application/json" },
    });
    message.value = "工作流已保存。点击右上角「启用」后开始接收消息。";
    messageIsError.value = false;
    saveState.value = "saved";
    candidateVersion.value = version.version;
    workflowName.value = version.workflowName ?? name;
    definition.value = version.definition ?? nextDefinition;
    await router.replace(`/automation/${version.workflowId}`);
  } catch (cause) {
    saveState.value = "error";
    message.value = errorMessage(cause);
    messageIsError.value = true;
  }
}

async function saveVersion(
  name: string,
  nextDefinition: any,
  approved = false,
) {
  if (saveState.value === "saving") return;
  if (!approved && workflowStatus.value === "active") {
    const snapshot = JSON.parse(JSON.stringify(nextDefinition));
    if (confirmIdle(snapshot, () => saveVersion(name, snapshot, true))) return;
  }
  if (isNew.value) return create(name, nextDefinition);
  saveState.value = "saving";
  try {
    const version = await apiRequest<any>(
      `/api/v1/workflows/${workflowId.value}/versions`,
      {
        method: "POST",
        body: JSON.stringify({ name, definition: nextDefinition }),
        headers: { "content-type": "application/json" },
      },
    );
    candidateVersion.value = version.version;
    definition.value = version.definition ?? nextDefinition;
    workflowName.value = name;
    if (workflowStatus.value === "active") {
      try {
        await apiRequest(
          `/api/v1/workflows/${workflowId.value}/versions/${version.version}/publish`,
          { method: "POST" },
        );
        publishedVersion.value = version.version;
      } catch (publishError) {
        // The saved edit stays a draft; the previous live version keeps serving.
        saveState.value = "error";
        message.value = `已保存草稿 v${version.version}，但发布失败，线上仍为 v${publishedVersion.value ?? "-"}：${errorMessage(publishError)}`;
        messageIsError.value = true;
        return;
      }
    }
    saveState.value = "saved";
    message.value =
      workflowStatus.value === "active"
        ? `已保存并发布 v${version.version}，新消息将使用此版本。`
        : `已保存 v${version.version}。点击右上角「启用」后开始接收消息。`;
    messageIsError.value = false;
  } catch (cause) {
    saveState.value = "error";
    message.value = errorMessage(cause);
    messageIsError.value = true;
  }
}

async function toggleEnabled(approved = false) {
  if (enableBusy.value) return;
  if (
    !approved &&
    workflowStatus.value !== "active" &&
    confirmIdle(definition.value, () => toggleEnabled(true))
  )
    return;
  if (isNew.value || candidateVersion.value === null) {
    message.value = "请先保存工作流，再启用。";
    messageIsError.value = true;
    return;
  }
  enableBusy.value = true;
  try {
    if (
      workflowStatus.value !== "active" &&
      candidateVersion.value !== publishedVersion.value
    ) {
      await apiRequest(
        `/api/v1/workflows/${workflowId.value}/versions/${candidateVersion.value}/publish`,
        {
          method: "POST",
        },
      );
      publishedVersion.value = candidateVersion.value;
    }
    const next = await apiRequest<any>(
      `/api/v1/workflows/${workflowId.value}/enabled`,
      {
        method: "PATCH",
        body: JSON.stringify({ enabled: workflowStatus.value !== "active" }),
        headers: { "content-type": "application/json" },
      },
    );
    workflowStatus.value = next.status;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    enableBusy.value = false;
  }
}

function markDirty() {
  if (saveState.value !== "saving") saveState.value = "dirty";
}

async function exportCurrentVersion() {
  if (isNew.value || candidateVersion.value === null) return;
  if (saveState.value !== "saved") {
    message.value = "请先保存画布修改，再导出，避免导出旧版本。";
    messageIsError.value = true;
    return;
  }
  try {
    const manifest = await apiRequest<Record<string, unknown>>(
      `/api/v1/workflows/${workflowId.value}/versions/${candidateVersion.value}/export`,
    );
    const blobUrl = URL.createObjectURL(
      new Blob([JSON.stringify(manifest, null, 2)], {
        type: "application/json",
      }),
    );
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = `${workflowName.value.replace(/[^a-zA-Z0-9._-]+/gu, "-") || "workflow"}.bubblepilot-workflow.json`;
    anchor.click();
    URL.revokeObjectURL(blobUrl);
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  }
}

onMounted(load);
</script>

<template>
  <main class="workflow-canvas-page">
    <h1 class="sr-only">工作流编辑器：{{ workflowName || "未命名工作流" }}</h1>
    <header class="workflow-canvas-header">
      <button
        class="icon-button"
        type="button"
        title="返回工作流列表"
        aria-label="返回工作流列表"
        @click="router.push('/automation')"
      >
        <ArrowLeft :size="18" />
      </button>
      <div class="workflow-canvas-title">
        <span class="eyebrow">工作流编辑器</span>
        <input
          v-model="workflowName"
          aria-label="工作流名称"
          maxlength="120"
          placeholder="未命名工作流"
          @input="markDirty"
        />
      </div>
      <span class="workflow-save-state" :class="saveState" role="status">
        <LoaderCircle v-if="saveState === 'saving'" :size="14" class="spin" />
        <AlertCircle v-else-if="saveState === 'error'" :size="14" />
        <CircleDot v-else-if="saveState === 'dirty'" :size="14" />
        <Check v-else :size="14" />
        {{
          saveState === "saving"
            ? "保存中"
            : saveState === "error"
              ? "保存失败"
              : saveState === "dirty"
                ? "有未保存修改"
                : "已保存"
        }}
      </span>
      <span
        v-if="!isNew && candidateVersion !== null"
        class="workflow-version-info"
        :title="
          workflowStatus === 'active'
            ? '已启用：保存会直接发布为线上版本'
            : '未启用：保存不影响线上'
        "
        >编辑 v{{ candidateVersion
        }}{{
          workflowStatus === "active" && publishedVersion !== null
            ? ` · 线上 v${publishedVersion}`
            : " · 未启用"
        }}</span
      >
      <div class="workflow-canvas-actions">
        <BotIdentityPanel
          v-if="!isNew"
          :key="workflowId"
          :workflow-id="workflowId"
        />
        <button
          class="button secondary"
          type="button"
          :disabled="isNew || candidateVersion === null"
          @click="exportCurrentVersion"
        >
          <Download :size="16" />导出当前版本
        </button>
        <button
          class="button secondary"
          type="button"
          :disabled="isNew || candidateVersion === null || enableBusy"
          @click="toggleEnabled()"
        >
          <Power :size="16" />{{
            workflowStatus === "active" ? "停用" : "启用"
          }}
        </button>
      </div>
    </header>
    <AdminDetailDialog
      v-if="idleConfirmation"
      title="确认允许角色主动发言"
      size="md"
      @close="idleConfirmation = null"
    >
      <p>
        将向以下
        {{ idleConfirmation.chats.length }}
        个聊天启用配置中的空闲交流或定时提醒。定时提醒按用户指定时间发送，不受空闲免打扰限制。
      </p>
      <ul>
        <li v-for="chat in idleConfirmation.chats" :key="chat">{{ chat }}</li>
      </ul>
      <div class="row-actions">
        <button
          class="button secondary"
          type="button"
          @click="idleConfirmation = null"
        >
          取消</button
        ><button
          class="button primary"
          type="button"
          :disabled="!idleConfirmation.chats.length"
          @click="approveIdle"
        >
          确认并继续
        </button>
      </div>
    </AdminDetailDialog>
    <!-- After the dialog so a toast raised as it closes is not placed in it.
      A load failure is explained by the error state below, not twice. -->
    <DismissibleMessage
      v-if="message && !loadFailed"
      :error="messageIsError"
      @close="message = ''"
      >{{ message }}</DismissibleMessage
    >
    <section v-if="loadFailed && !busy" class="workflow-canvas-main">
      <div class="load-error-state" role="alert">
        <h2>无法加载工作流</h2>
        <p>{{ message || "工作流不存在、已删除或服务暂不可用。" }}</p>
        <div class="row-actions">
          <button
            class="button secondary"
            type="button"
            @click="router.push('/automation')"
          >
            返回工作流列表</button
          ><button class="button primary" type="button" @click="load">
            重试
          </button>
        </div>
      </div>
    </section>
    <section v-else-if="!busy" class="workflow-canvas-main">
      <WorkflowEditor
        :blocks="blocks"
        :workflow-id="isNew ? '' : workflowId"
        :workflow-name="workflowName"
        :definition="definition"
        :save-label="workflowStatus === 'active' ? '保存并发布' : '保存'"
        @create="create"
        @version="saveVersion"
        @change="markDirty"
      />
    </section>
    <div v-else class="loading-screen">正在加载工作流…</div>
  </main>
</template>
