<script setup lang="ts">
import { Save } from "@lucide/vue";
import { onMounted, reactive, ref } from "vue";

import DismissibleMessage from "./DismissibleMessage.vue";
import { useAsyncFeedback } from "../composables/useAsyncFeedback";
import { apiRequest, jsonBody, type ApiSchema } from "../services/api";
import { formatDateTime } from "../utils/format";

type ContextSettings = ApiSchema<"ConversationContextSettingsView">;

const defaults = {
  includeFromMe: true,
  baseMessageWindow: 10,
  redundancyMessageWindow: 10,
  characterLimit: 6000,
  orderingDelayMs: 1000,
};

const settings = ref<ContextSettings | null>(null);
const busy = ref(false);
const saveBusy = ref(false);
const { message, messageIsError, clear, run } = useAsyncFeedback();
const form = reactive({ ...defaults });

function apply(value: ContextSettings) {
  settings.value = value;
  Object.assign(form, {
    includeFromMe: value.includeFromMe,
    baseMessageWindow: value.baseMessageWindow,
    redundancyMessageWindow: value.redundancyMessageWindow,
    characterLimit: value.characterLimit,
    orderingDelayMs: value.orderingDelayMs,
  });
}

function load() {
  return run(busy, async () =>
    apply(await apiRequest<ContextSettings>("/api/v1/ai/context/settings")),
  );
}

function save() {
  if (settings.value === null) return;
  const expectedVersion = settings.value.version;
  return run(
    saveBusy,
    async () =>
      apply(
        await apiRequest<ContextSettings>("/api/v1/ai/context/settings", {
          method: "PUT",
          body: jsonBody({ ...form, expectedVersion }),
        }),
      ),
    { successMessage: "聊天上下文配置已保存，将用于后续执行。" },
  );
}

onMounted(load);
</script>

<template>
  <section id="context-settings" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">上下文</p>
        <h2>聊天上下文配置</h2>
      </div>
      <span class="state-badge">全局配置</span>
    </div>
    <DismissibleMessage v-if="message" :error="messageIsError" @close="clear">{{
      message
    }}</DismissibleMessage>
    <p class="panel-description">
      历史原文达到基础窗口与缓冲窗口之和时，批量移出最早的缓冲窗口消息，回到基础窗口。当前触发消息单独追加。字符保护可能让实际保留条数少于基础窗口；移出上下文不会删除归档或索引。稳定前缀有助于缓存复用，实际命中取决于模型服务。
    </p>
    <form
      v-if="settings"
      class="settings-form boxed-form"
      @submit.prevent="save"
    >
      <div class="field-grid">
        <label
          ><span>包含本账号消息</span
          ><input v-model="form.includeFromMe" type="checkbox"
        /></label>
        <label
          ><span>基础消息窗口</span
          ><input
            v-model.number="form.baseMessageWindow"
            type="number"
            min="1"
            max="50"
            required
        /></label>
        <label
          ><span>历史上下文字符保护值</span
          ><input
            v-model.number="form.characterLimit"
            type="number"
            min="100"
            max="60000"
            required
        /></label>
        <label
          ><span>缓冲消息窗口</span
          ><input
            v-model.number="form.redundancyMessageWindow"
            type="number"
            min="1"
            max="50"
            required
        /></label>
        <label
          ><span>乱序消息等待（毫秒）</span
          ><input
            v-model.number="form.orderingDelayMs"
            type="number"
            min="0"
            max="5000"
            step="100"
            required
        /></label>
      </div>
      <p class="panel-description">
        BlueBubbles
        异步推送消息，紧挨着发送的图片或文字可能比触发消息晚入库。加载上下文前会等到触发消息入库满该时长再固定历史范围，让这些消息进入本轮上下文；前面节点已耗时足够时不再额外等待。设为
        0 关闭；空闲和定时任务不等待。每轮回复最多因此延迟该时长。
      </p>
      <p class="panel-description">
        来源：{{ settings.source === "database" ? "已保存配置" : "默认值" }} ·
        版本 {{ settings.version }} · 更新于
        {{
          settings.updatedAt ? formatDateTime(settings.updatedAt) : "尚未保存"
        }}
      </p>
      <div class="form-actions">
        <button
          class="button secondary"
          type="button"
          :disabled="saveBusy"
          @click="Object.assign(form, defaults)"
        >
          恢复默认值（保存后生效）
        </button>
        <button class="button secondary" type="submit" :disabled="saveBusy">
          <Save :size="16" />{{ saveBusy ? "保存中…" : "保存上下文配置" }}
        </button>
      </div>
    </form>
  </section>
</template>
