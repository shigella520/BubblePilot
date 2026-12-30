<script setup lang="ts">
import { Puzzle, ShieldCheck, Workflow } from "@lucide/vue";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import InteractionPolicyPanel from "../components/InteractionPolicyPanel.vue";
import PluginAuthorizationPanel from "../components/PluginAuthorizationPanel.vue";
import { apiRequest, errorMessage } from "../services/api";

interface WorkflowSummary {
  id: string;
  name: string;
  status: string;
  botNickname?: string | null;
}

const route = useRoute();
const router = useRouter();

const loading = ref(true);
const error = ref("");
const workflows = ref<WorkflowSummary[]>([]);
const selectedWorkflowId = ref(
  typeof route.query.workflowId === "string" ? route.query.workflowId : "",
);

const tabs = [
  { key: "interaction", label: "互动能力授权", icon: ShieldCheck },
  { key: "plugins", label: "外部插件授权", icon: Puzzle },
] as const;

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

function navigateTabs(event: KeyboardEvent) {
  const tablist = event.currentTarget as HTMLElement;
  const other = activeTab.value === "interaction" ? "plugins" : "interaction";
  const key =
    event.key === "Home"
      ? "interaction"
      : event.key === "End"
        ? "plugins"
        : other;
  tablist.querySelector<HTMLButtonElement>("#tab-" + key)?.focus();
  setTab(key);
}

function selectWorkflow(id: string) {
  selectedWorkflowId.value = id;
  syncRoute(activeTab.value, id);
}

async function loadWorkflows() {
  loading.value = true;
  error.value = "";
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
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    loading.value = false;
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
        <h1>能力授权</h1>
        <p class="panel-description">
          授权修改即时生效，无需重新发布。聊天监听和记忆管理员在<RouterLink
            to="/messages"
            >「消息」</RouterLink
          >中管理。
        </p>
      </div>
      <label v-if="workflows.length" class="workflow-picker">
        <span><Workflow :size="14" />角色工作流</span>
        <select
          :value="selectedWorkflowId"
          @change="selectWorkflow(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="wf in workflows" :key="wf.id" :value="wf.id">
            {{ wf.name }}{{ wf.botNickname ? " · " + wf.botNickname : ""
            }}{{ wf.status !== "active" ? "（未启用）" : "" }}
          </option>
        </select>
      </label>
    </header>
    <div class="admin-panel permissions-body">
      <div
        class="permissions-tabs"
        role="tablist"
        aria-label="能力授权分类"
        @keydown.left.prevent="navigateTabs"
        @keydown.right.prevent="navigateTabs"
        @keydown.home.prevent="navigateTabs"
        @keydown.end.prevent="navigateTabs"
      >
        <button
          v-for="tab in tabs"
          :id="'tab-' + tab.key"
          :key="tab.key"
          type="button"
          role="tab"
          :tabindex="activeTab === tab.key ? 0 : -1"
          :aria-selected="activeTab === tab.key"
          aria-controls="authorization-panel"
          @click="setTab(tab.key)"
        >
          <component :is="tab.icon" :size="17" />{{ tab.label }}
        </button>
      </div>
      <div
        id="authorization-panel"
        role="tabpanel"
        :aria-labelledby="'tab-' + activeTab"
      >
        <p v-if="loading" role="status" class="empty-cell">
          正在加载角色工作流…
        </p>
        <div v-else-if="error" class="empty-cell" role="alert">
          {{ error }}
          <button class="button secondary" type="button" @click="loadWorkflows">
            重试
          </button>
        </div>
        <p v-else-if="!workflows.length" class="empty-cell">
          暂无角色工作流，请先在<RouterLink to="/automation"
            >「自动化」</RouterLink
          >中创建工作流。
        </p>
        <InteractionPolicyPanel
          v-else-if="activeTab === 'interaction'"
          :workflow-id="selectedWorkflowId"
        />
        <PluginAuthorizationPanel v-else :workflow-id="selectedWorkflowId" />
      </div>
    </div>
  </main>
</template>

<style scoped>
.permissions-hero {
  display: grid;
  grid-template-columns: 1fr minmax(260px, 30%);
  align-items: center;
  gap: var(--bubblepilot-space-4);
  margin: 0 var(--bubblepilot-space-2) var(--bubblepilot-space-5);
}
h1 {
  margin: 0;
}
.panel-description {
  margin: var(--bubblepilot-space-1) 0 0;
}
a {
  color: var(--bubblepilot-text);
  font-weight: 600;
}
a:hover {
  text-decoration: underline;
}
.workflow-picker span,
.permissions-tabs button {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.workflow-picker span {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-neutral);
}
.workflow-picker select {
  border-radius: var(--bubblepilot-radius-sm);
  font-weight: 600;
  text-overflow: ellipsis;
}
.permissions-body {
  padding: 0 var(--bubblepilot-space-5) var(--bubblepilot-space-5);
}
.permissions-tabs {
  display: flex;
  gap: var(--bubblepilot-space-5);
  border-bottom: 1px solid var(--bubblepilot-line-strong);
}
.permissions-tabs button {
  position: relative;
  padding: var(--bubblepilot-space-4) var(--bubblepilot-space-1);
  background: transparent;
  cursor: pointer;
  color: var(--bubblepilot-muted);
  font-weight: 650;
  justify-content: center;
}
.permissions-tabs button:hover,
.permissions-tabs [aria-selected="true"] {
  color: var(--bubblepilot-text);
}
.permissions-tabs [aria-selected="true"] svg {
  color: var(--bubblepilot-accent);
}
.permissions-tabs [aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 -1px;
  height: 3px;
  border-radius: 3px;
  background: var(--bubblepilot-accent);
}
.permissions-tabs button:focus-visible {
  outline: 2px solid var(--bubblepilot-accent);
  outline-offset: -2px;
  border-radius: var(--bubblepilot-radius-sm);
}
@media (max-width: 760px) {
  .permissions-hero {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--bubblepilot-space-3);
    margin-bottom: var(--bubblepilot-space-4);
  }
  .permissions-body {
    padding: 0 var(--bubblepilot-space-3) var(--bubblepilot-space-4);
  }
  .permissions-tabs {
    gap: var(--bubblepilot-space-2);
  }
  .permissions-tabs button {
    flex: 1;
    gap: var(--bubblepilot-space-1);
    font-size: var(--bubblepilot-text-md);
  }
}
</style>
