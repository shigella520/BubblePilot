<script setup lang="ts">
import { RefreshCw, Save, Search } from "@lucide/vue";
import { onMounted, reactive, ref } from "vue";

import DismissibleMessage from "./DismissibleMessage.vue";
import { useAsyncFeedback } from "../composables/useAsyncFeedback";
import { apiRequest, jsonBody, type ApiSchema } from "../services/api";

type WebSearchSettings = ApiSchema<"WebSearchSettingsView">;
type WebSearchSettingsForm = Pick<
  WebSearchSettings,
  | "maxAttempts"
  | "attemptTimeoutMs"
  | "retryDelayMs"
  | "maxResults"
  | "failurePolicy"
  | "sourceDisplay"
>;

const status = ref({ enabled: false, backend: "searxng", ready: false });
const settings = ref<WebSearchSettings | null>(null);
const busy = ref(false);
const saveBusy = ref(false);
const { message, messageIsError, clear, run } = useAsyncFeedback();

const form = reactive<WebSearchSettingsForm>({
  maxAttempts: 2,
  attemptTimeoutMs: 8000,
  retryDelayMs: 300,
  maxResults: 5,
  failurePolicy: "mode-default",
  sourceDisplay: "full",
});

function apply(value: WebSearchSettings) {
  settings.value = value;
  Object.assign(form, {
    maxAttempts: value.maxAttempts,
    attemptTimeoutMs: value.attemptTimeoutMs,
    retryDelayMs: value.retryDelayMs,
    maxResults: value.maxResults,
    failurePolicy: value.failurePolicy,
    sourceDisplay: value.sourceDisplay ?? "full",
  });
}

function load() {
  return run(busy, async () => {
    const [nextStatus, nextSettings] = await Promise.all([
      apiRequest<{ enabled: boolean; backend: string; ready: boolean }>(
        "/api/v1/ai/search/status",
      ),
      apiRequest<WebSearchSettings>("/api/v1/ai/search/settings"),
    ]);
    status.value = nextStatus;
    apply(nextSettings);
  });
}

function save() {
  if (settings.value === null) return;
  const expectedVersion = settings.value.version;
  return run(
    saveBusy,
    async () =>
      apply(
        await apiRequest<WebSearchSettings>("/api/v1/ai/search/settings", {
          method: "PUT",
          body: jsonBody({ ...form, expectedVersion }),
        }),
      ),
    { successMessage: "联网搜索全局配置已保存并立即生效。" },
  );
}

onMounted(load);
</script>

<template>
  <section id="search-settings" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">联网搜索</p>
        <h2>联网搜索全局配置</h2>
      </div>
      <button class="button secondary" :disabled="busy" @click="load">
        <RefreshCw :size="16" />刷新
      </button>
    </div>
    <DismissibleMessage v-if="message" :error="messageIsError" @close="clear">{{
      message
    }}</DismissibleMessage>
    <p class="panel-description">
      统一控制所有工作流的 SearXNG HTTP
      重试、超时、结果数量、失败处理与引用来源样式。保存后立即生效。
    </p>
    <p class="keyline">
      搜索后端：{{ status.backend }} ·
      {{
        !status.enabled
          ? "实例安全开关已关闭"
          : status.ready
            ? "可用"
            : "不可用"
      }}
      <span v-if="settings">
        · 配置来源：{{
          settings.source === "database" ? "数据库" : "系统默认"
        }}
        · 版本 {{ settings.version }}
      </span>
    </p>
    <form
      v-if="settings"
      class="settings-form boxed-form"
      @submit.prevent="save"
    >
      <h3><Search :size="18" />工具执行参数</h3>
      <div class="field-grid search-limits">
        <label
          ><span>单个查询尝试次数</span
          ><input
            v-model.number="form.maxAttempts"
            type="number"
            min="1"
            max="5"
            required
        /></label>
        <label
          ><span>最大结果数</span
          ><input
            v-model.number="form.maxResults"
            type="number"
            min="1"
            max="20"
            required
        /></label>
        <label
          ><span>单次请求超时（毫秒）</span
          ><input
            v-model.number="form.attemptTimeoutMs"
            type="number"
            min="1000"
            max="60000"
            step="500"
            required
        /></label>
        <label
          ><span>重试基础退避（毫秒）</span
          ><input
            v-model.number="form.retryDelayMs"
            type="number"
            min="0"
            max="5000"
            step="50"
            required
        /></label>
      </div>
      <div class="field-grid search-output">
        <label
          ><span>搜索失败处理</span
          ><select v-model="form.failurePolicy">
            <option value="mode-default">
              默认：搜索失败后继续回答（推荐）
            </option>
            <option value="continue">搜索失败后继续回答</option>
            <option value="fail">首次搜索失败时终止 AI 节点</option>
          </select></label
        >
        <label
          ><span>引用来源展示样式</span
          ><select v-model="form.sourceDisplay">
            <option value="full">完整来源（标题与链接）</option>
            <option value="compact">精简来源（仅域名与标题）</option>
            <option value="hidden">隐藏来源（仅自然融入回答）</option>
          </select></label
        >
      </div>
      <p class="panel-description search-note">
        内部 HTTP 重试不占用 Agent 工具调用次数。只重试超时、连接失败和 HTTP
        429/502/503/504。每次 HTTP 尝试都独立使用上述单次超时。
      </p>
      <div class="form-actions">
        <button class="button secondary" type="submit" :disabled="saveBusy">
          <Save :size="16" />{{ saveBusy ? "保存中…" : "保存全局配置" }}
        </button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.search-limits {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.search-output {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
}
.search-note {
  margin: 0;
}
@media (min-width: 1140px) {
  .search-limits {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@media (max-width: 680px) {
  .boxed-form {
    padding: var(--bubblepilot-space-3);
  }
}
</style>
