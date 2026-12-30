<script setup lang="ts">
import { Puzzle, ShieldCheck } from "@lucide/vue";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import InteractionPolicyPanel from "../components/InteractionPolicyPanel.vue";
import PluginAuthorizationPanel from "../components/PluginAuthorizationPanel.vue";
import { apiRequest } from "../services/api";

interface WorkflowSummary {
  id: string;
  name: string;
  status: string;
  botNickname?: string | null;
}

const route = useRoute();
const router = useRouter();

const workflows = ref<WorkflowSummary[]>([]);
const selectedWorkflowId = ref(
  typeof route.query.workflowId === "string" ? route.query.workflowId : "",
);

const activeTab = computed<"interaction" | "plugins">(() =>
  route.query.tab === "plugins" ? "plugins" : "interaction",
);

function syncRoute(tab: "interaction" | "plugins", workflowId: string) {
  void router.replace({
    path: "/permissions",
    query: {
      tab,
      ...(workflowId ? { workflowId } : {}),
    },
  });
}

function setTab(tab: "interaction" | "plugins") {
  syncRoute(tab, selectedWorkflowId.value);
}

function selectWorkflow(id: string) {
  selectedWorkflowId.value = id;
  syncRoute(activeTab.value, id);
}

async function loadWorkflows() {
  try {
    const list = await apiRequest<WorkflowSummary[]>("/api/v1/workflows");
    workflows.value = list;
    if (
      !selectedWorkflowId.value ||
      !list.some((item) => item.id === selectedWorkflowId.value)
    ) {
      const preferred =
        list.find((item) => item.status === "active") ?? list[0];
      selectedWorkflowId.value = preferred?.id ?? "";
    }
  } catch {
    workflows.value = [];
  }
}

watch(
  () => route.query.workflowId,
  (value) => {
    if (typeof value === "string" && value !== selectedWorkflowId.value) {
      selectedWorkflowId.value = value;
    }
  },
);

onMounted(() => void loadWorkflows());
</script>

<template>
  <main class="page-container permissions-page reveal">
    <header class="permissions-hero">
      <div>
        <p class="card-kicker">权限中心</p>
        <h1>能力授权</h1>
        <p class="panel-description">
          按角色工作流统一管理「互动能力边界」与「外部插件授权」。聊天级监听开关与记忆管理员仍在「消息」管理，所有权限变更即时生效。
        </p>
      </div>
      <div class="permissions-tabs" role="tablist" aria-label="能力授权分类">
        <button
          type="button"
          role="tab"
          class="perm-tab"
          :class="{ active: activeTab === 'interaction' }"
          :aria-selected="activeTab === 'interaction'"
          @click="setTab('interaction')"
        >
          <ShieldCheck :size="16" />互动能力授权
        </button>
        <button
          type="button"
          role="tab"
          class="perm-tab"
          :class="{ active: activeTab === 'plugins' }"
          :aria-selected="activeTab === 'plugins'"
          @click="setTab('plugins')"
        >
          <Puzzle :size="16" />外部插件授权
        </button>
      </div>
    </header>

    <div v-if="workflows.length" class="shared-workflow-bar">
      <span class="shared-workflow-label">当前角色工作流</span>
      <div class="shared-workflow-pills" role="tablist" aria-label="选择工作流">
        <button
          v-for="wf in workflows"
          :key="wf.id"
          type="button"
          role="tab"
          class="shared-workflow-pill"
          :class="{ active: wf.id === selectedWorkflowId }"
          :aria-selected="wf.id === selectedWorkflowId"
          @click="selectWorkflow(wf.id)"
        >
          <span>{{ wf.name }}</span>
          <span v-if="wf.botNickname" class="pill-nickname">{{
            wf.botNickname
          }}</span>
          <span v-if="wf.status !== 'active'" class="pill-status">未启用</span>
        </button>
      </div>
    </div>

    <InteractionPolicyPanel
      v-if="activeTab === 'interaction'"
      :workflow-id="selectedWorkflowId || undefined"
    />
    <PluginAuthorizationPanel
      v-else
      :workflow-id="selectedWorkflowId || undefined"
    />
  </main>
</template>

<style scoped>
.permissions-page {
  display: grid;
  gap: var(--bubblepilot-space-4);
}
.permissions-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--bubblepilot-space-4);
}
.permissions-hero h1 {
  margin: 2px 0 var(--bubblepilot-space-2);
}
.permissions-tabs {
  display: inline-flex;
  padding: 4px;
  border-radius: var(--bubblepilot-radius-sm);
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
  gap: 4px;
}
.perm-tab {
  display: inline-flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  border: 0;
  background: transparent;
  color: var(--bubblepilot-muted);
  font: inherit;
  font-size: var(--bubblepilot-text-md);
  font-weight: 600;
  padding: 8px 16px;
  border-radius: 11px;
  cursor: pointer;
}
.perm-tab.active {
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  box-shadow: var(--bubblepilot-shadow-soft);
}
.shared-workflow-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-3) var(--bubblepilot-space-4);
  border-radius: var(--bubblepilot-radius-md);
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface);
}
.shared-workflow-label {
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  color: var(--bubblepilot-muted);
}
.shared-workflow-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.shared-workflow-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
  color: var(--bubblepilot-text);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 500;
  cursor: pointer;
}
.shared-workflow-pill.active {
  border-color: var(--bubblepilot-accent);
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-accent);
  font-weight: 600;
}
.pill-nickname,
.pill-status {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
</style>
