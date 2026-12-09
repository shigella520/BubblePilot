<script setup lang="ts">
import { Image, Save } from "@lucide/vue";
import { onMounted, reactive, ref } from "vue";

import DismissibleMessage from "./DismissibleMessage.vue";
import { useAsyncFeedback } from "../composables/useAsyncFeedback";
import { apiRequest, jsonBody, type ApiSchema } from "../services/api";

type ImageInputSettings = ApiSchema<"ImageInputSettingsView">;
type ImageInputSettingsForm = Omit<
  ImageInputSettings,
  "source" | "version" | "updatedAt" | "trustedLinkPreviewHosts"
>;

const settings = ref<ImageInputSettings | null>(null);
const busy = ref(false);
const saveBusy = ref(false);
const { message, messageIsError, clear, run } = useAsyncFeedback();

const form = reactive<ImageInputSettingsForm>({
  enabled: false,
  includeAttachments: true,
  includeLinkPreviewImages: true,
  maxCurrentAttachments: 4,
  maxHistoryImages: 2,
  maxTotalImages: 6,
  maxImageBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
  fetchTimeoutMs: 15000,
  detail: "high",
});

function apply(value: ImageInputSettings) {
  settings.value = value;
  Object.assign(form, {
    enabled: value.enabled,
    includeAttachments: value.includeAttachments,
    includeLinkPreviewImages: value.includeLinkPreviewImages,
    maxCurrentAttachments: value.maxCurrentAttachments,
    maxHistoryImages: value.maxHistoryImages,
    maxTotalImages: value.maxTotalImages,
    maxImageBytes: value.maxImageBytes,
    maxTotalBytes: value.maxTotalBytes,
    fetchTimeoutMs: value.fetchTimeoutMs,
    detail: value.detail,
  });
}

function load() {
  return run(busy, async () =>
    apply(
      await apiRequest<ImageInputSettings>("/api/v1/ai/image-input/settings"),
    ),
  );
}

function save() {
  if (settings.value === null) return;
  const expectedVersion = settings.value.version;
  return run(
    saveBusy,
    async () =>
      apply(
        await apiRequest<ImageInputSettings>(
          "/api/v1/ai/image-input/settings",
          {
            method: "PUT",
            body: jsonBody({ ...form, expectedVersion }),
          },
        ),
      ),
    { successMessage: "原生图片输入全局配置已保存并立即生效。" },
  );
}

onMounted(load);
</script>

<template>
  <section id="image-input-settings" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">图片输入</p>
        <h2>原生图片输入</h2>
      </div>
      <span class="state-badge">全局配置</span>
    </div>
    <DismissibleMessage v-if="message" :error="messageIsError" @close="clear">{{
      message
    }}</DismissibleMessage>
    <p class="panel-description">
      启用后，AI
      对话可按下方来源设置携带聊天图片，也可接收已授权工具返回的图片。
      两类图片共用总数量和体积额度；工具图片需要支持视觉的模型，失败时明确说明，不能静默去图后声称已看图。
    </p>
    <form
      v-if="settings"
      class="settings-form boxed-form"
      @submit.prevent="save"
    >
      <h3><Image :size="18" />图片来源与质量</h3>
      <div class="field-grid">
        <label class="checkbox-field"
          ><input v-model="form.enabled" type="checkbox" /><span
            >启用原生图片输入</span
          ></label
        >
        <label class="checkbox-field"
          ><input v-model="form.includeAttachments" type="checkbox" /><span
            >包含图片附件</span
          ></label
        >
        <label class="checkbox-field"
          ><input
            v-model="form.includeLinkPreviewImages"
            type="checkbox"
          /><span>包含链接卡片主图</span></label
        >
        <label
          ><span>图片细节等级</span
          ><select v-model="form.detail">
            <option value="high">high（推荐）</option>
            <option value="low">low（低成本）</option>
            <option value="auto">auto（由 Provider 决定）</option>
          </select></label
        >
      </div>
      <p class="panel-description">
        图片与插件共用可信 Fake-IP 域名，请前往
        <RouterLink :to="{ path: '/settings', hash: '#network' }"
          >系统设置 → 外部网络</RouterLink
        >
        管理。
      </p>
      <details class="advanced-settings">
        <summary>高级限制（通常无需修改）</summary>
        <p class="panel-description">
          用于限制图片数量、内存占用和下载等待时间。默认值适合大多数部署。
        </p>
        <div class="field-grid">
          <label
            ><span>当前消息最多附件</span
            ><input
              v-model.number="form.maxCurrentAttachments"
              type="number"
              min="1"
              max="10"
              required
          /></label>
          <label
            ><span>最近历史图片数</span
            ><input
              v-model.number="form.maxHistoryImages"
              type="number"
              min="0"
              max="10"
              required
          /></label>
          <label
            ><span>单次最多图片</span
            ><input
              v-model.number="form.maxTotalImages"
              type="number"
              min="1"
              max="20"
              required
          /></label>
          <label
            ><span>单张图片上限（字节，默认 10 MiB）</span
            ><input
              v-model.number="form.maxImageBytes"
              type="number"
              min="1024"
              max="52428800"
              step="1024"
              required
          /></label>
          <label
            ><span>单次图片总上限（字节，默认 20 MiB）</span
            ><input
              v-model.number="form.maxTotalBytes"
              type="number"
              min="1024"
              max="104857600"
              step="1024"
              required
          /></label>
          <label
            ><span>下载超时（毫秒）</span
            ><input
              v-model.number="form.fetchTimeoutMs"
              type="number"
              min="1000"
              max="60000"
              step="500"
              required
          /></label>
        </div>
      </details>
      <div class="form-actions">
        <button class="button secondary" type="submit" :disabled="saveBusy">
          <Save :size="16" />{{ saveBusy ? "保存中…" : "保存图片配置" }}
        </button>
      </div>
    </form>
  </section>
</template>
