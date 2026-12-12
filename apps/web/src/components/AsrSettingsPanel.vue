<script setup lang="ts">
import {
  CheckCircle2,
  Mic,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  TestTube2,
  Trash2,
  XCircle,
} from "@lucide/vue";
import { onMounted, reactive, ref } from "vue";

import DismissibleMessage from "./DismissibleMessage.vue";
import { useAsyncFeedback } from "../composables/useAsyncFeedback";
import { apiRequest, jsonBody } from "../services/api";
import { useSessionStore } from "../stores/session";

interface AsrProvider {
  id: string;
  name: string;
  protocol: "dashscope";
  endpoint: string;
  model: string;
  requestFormat: "auto" | "input-audio" | "audio";
  apiKeyConfigured: boolean;
  polish: boolean;
  requestTimeoutMs: number;
  maxAudioBytes: number;
  vocabulary: string[];
  enabled: boolean;
  version: number;
}
interface AsrTestResult {
  status: "connected" | "failed";
  durationMs: number;
  code: string | null;
  message: string;
}
const defaults = {
  name: "",
  protocol: "dashscope" as const,
  endpoint: "https://dashscope.aliyuncs.com",
  model: "qwen-audio-3.1-asr-flash",
  requestFormat: "auto" as "auto" | "input-audio" | "audio",
  apiKey: "",
  polish: true,
  requestTimeoutMs: 30_000,
  maxAudioMiB: 10,
  vocabulary: "",
  enabled: true,
};

const session = useSessionStore();
const busy = ref(false);
const saveBusy = ref(false);
const testingId = ref<string | null>(null);
const providers = ref<AsrProvider[]>([]);
const editing = ref<AsrProvider | null>(null);
const formOpen = ref(false);
const tests = ref<Record<string, AsrTestResult>>({});
const { message, messageIsError, clear, run } = useAsyncFeedback();
const form = reactive({ ...defaults });

function load() {
  return run(busy, async () => {
    providers.value = await apiRequest<AsrProvider[]>("/api/v1/asr/providers");
  });
}

function startCreate() {
  editing.value = null;
  Object.assign(form, defaults);
  formOpen.value = true;
}

function startEdit(provider: AsrProvider) {
  editing.value = provider;
  Object.assign(form, {
    name: provider.name,
    protocol: provider.protocol,
    endpoint: provider.endpoint,
    model: provider.model,
    requestFormat: provider.requestFormat,
    apiKey: "",
    polish: provider.polish,
    requestTimeoutMs: provider.requestTimeoutMs,
    maxAudioMiB: Math.round(provider.maxAudioBytes / 1_048_576),
    vocabulary: provider.vocabulary.join("\n"),
    enabled: provider.enabled,
  });
  formOpen.value = true;
}

async function test(id: string) {
  testingId.value = id;
  try {
    tests.value = {
      ...tests.value,
      [id]: await apiRequest<AsrTestResult>(
        `/api/v1/asr/providers/${id}/test`,
        { method: "POST" },
      ),
    };
  } finally {
    testingId.value = null;
  }
}

function save() {
  if (!session.sensitiveActive) return;
  const target = editing.value;
  const body = {
    name: form.name,
    protocol: form.protocol,
    endpoint: form.endpoint,
    model: form.model,
    requestFormat: form.requestFormat,
    ...(form.apiKey ? { apiKey: form.apiKey } : {}),
    polish: form.polish,
    requestTimeoutMs: form.requestTimeoutMs,
    maxAudioBytes: form.maxAudioMiB * 1_048_576,
    vocabulary: form.vocabulary
      .split(/\n|,|，/u)
      .map((term) => term.trim())
      .filter(Boolean),
    enabled: form.enabled,
    ...(target ? { expectedVersion: target.version } : {}),
  };
  return run(
    saveBusy,
    async () => {
      const saved = await apiRequest<AsrProvider>(
        target ? `/api/v1/asr/providers/${target.id}` : "/api/v1/asr/providers",
        { method: target ? "PUT" : "POST", body: jsonBody(body) },
      );
      formOpen.value = false;
      editing.value = null;
      await load();
      // Probe right away so a wrong key, region or model is found early.
      await test(saved.id);
    },
    { successMessage: "语音识别服务已保存，并已自动测试连接。" },
  );
}

function remove(provider: AsrProvider) {
  if (!session.sensitiveActive) return;
  if (!window.confirm(`删除语音识别服务「${provider.name}」？`)) return;
  return run(
    busy,
    async () => {
      await apiRequest(`/api/v1/asr/providers/${provider.id}`, {
        method: "DELETE",
      });
      providers.value = providers.value.filter((p) => p.id !== provider.id);
    },
    { successMessage: "语音识别服务已删除。" },
  );
}

onMounted(load);
</script>

<template>
  <section id="asr-settings" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">语音识别</p>
        <h2>语音识别服务</h2>
      </div>
      <button class="button secondary" :disabled="busy" @click="load">
        <RefreshCw :size="16" />刷新
      </button>
    </div>
    <DismissibleMessage v-if="message" :error="messageIsError" @close="clear">{{
      message
    }}</DismissibleMessage>
    <p class="panel-description">
      与 AI Provider
      一样由你自行添加服务，工作流中的“语音转写”节点从这里选择一个服务。首版接入协议为阿里云百炼（DashScope）HTTP，模型名可填写任何兼容该协议的语音识别模型（已验证
      qwen-audio-3.1-asr-flash）。润色仅 Qwen-Audio 3.1 请求格式支持；Qwen3-ASR
      不支持润色，且可能对静音输出“嗯”等文本；润色后不保留原始转写，并可能误改否定、人名等关键信息。API
      Key 加密保存，接口不回显原值。
    </p>
    <div class="form-actions">
      <button
        class="button primary"
        type="button"
        :disabled="!session.sensitiveActive"
        @click="startCreate"
      >
        <Plus :size="16" />添加语音识别服务
      </button>
      <span v-if="!session.sensitiveActive" class="panel-description"
        >添加、修改、删除和测试需要先完成敏感操作解锁。</span
      >
    </div>

    <div v-if="providers.length" class="provider-list">
      <article
        v-for="provider in providers"
        :key="provider.id"
        class="provider-card-simple"
      >
        <div class="provider-main">
          <header>
            <strong>{{ provider.name }}</strong
            ><span
              class="table-status"
              :class="provider.enabled ? 'healthy' : 'danger'"
              >{{ provider.enabled ? "已启用" : "已停用" }}</span
            >
          </header>
          <p class="keyline">
            {{ provider.model }} · {{ provider.endpoint }} · 润色{{
              provider.polish ? "开启" : "关闭"
            }}
            · 超时 {{ provider.requestTimeoutMs }} ms · 上限
            {{ Math.round(provider.maxAudioBytes / 1_048_576) }} MiB
            <span v-if="provider.vocabulary.length">
              · 热词 {{ provider.vocabulary.length }} 个</span
            >
          </p>
          <p
            v-if="tests[provider.id]"
            class="panel-description"
            role="status"
            :class="
              tests[provider.id]!.status === 'connected'
                ? 'test-ok'
                : 'test-failed'
            "
          >
            <CheckCircle2
              v-if="tests[provider.id]!.status === 'connected'"
              :size="15"
            />
            <XCircle v-else :size="15" />
            {{ tests[provider.id]!.message }}（{{
              tests[provider.id]!.durationMs
            }}
            ms）<small v-if="tests[provider.id]!.code" class="diagnostic-code"
              >诊断：{{ tests[provider.id]!.code }}</small
            >
          </p>
        </div>
        <div class="row-actions">
          <button
            class="button tiny secondary"
            type="button"
            :disabled="!session.sensitiveActive || testingId === provider.id"
            @click="test(provider.id)"
          >
            <TestTube2 :size="14" />{{
              testingId === provider.id ? "测试中…" : "测试"
            }}
          </button>
          <button
            class="button tiny secondary"
            type="button"
            :disabled="!session.sensitiveActive"
            @click="startEdit(provider)"
          >
            <Pencil :size="14" />编辑
          </button>
          <button
            class="button tiny danger-ghost"
            type="button"
            :disabled="!session.sensitiveActive"
            @click="remove(provider)"
          >
            <Trash2 :size="14" />删除
          </button>
        </div>
      </article>
    </div>
    <p v-else-if="!busy" class="panel-description">尚未添加语音识别服务。</p>

    <form
      v-if="formOpen"
      class="settings-form boxed-form"
      @submit.prevent="save"
    >
      <h3>
        <Mic :size="18" />{{ editing ? `编辑「${editing.name}」` : "添加服务" }}
      </h3>
      <div class="field-grid">
        <label
          ><span>名称</span><input v-model="form.name" required maxlength="100"
        /></label>
        <label
          ><span>接入协议</span
          ><select v-model="form.protocol">
            <option value="dashscope">阿里云百炼 DashScope HTTP</option>
          </select></label
        >
        <label
          ><span>端点（需与 API Key 地域一致）</span
          ><input v-model="form.endpoint" type="url" required
        /></label>
        <label
          ><span>模型名</span
          ><input
            v-model="form.model"
            required
            maxlength="200"
            placeholder="qwen-audio-3.1-asr-flash"
        /></label>
        <label
          ><span>请求格式</span
          ><select v-model="form.requestFormat">
            <option value="auto">自动识别（推荐）</option>
            <option value="input-audio">
              Qwen-Audio 3.1（input_audio，支持润色与热词）
            </option>
            <option value="audio">Qwen3-ASR（audio，不支持润色）</option>
          </select></label
        >
        <label
          ><span>API Key</span
          ><input
            v-model="form.apiKey"
            type="password"
            autocomplete="new-password"
            :required="!editing"
            :placeholder="editing ? '已配置，留空则保持不变' : '必填'"
        /></label>
        <label
          ><span>单次请求超时（毫秒）</span
          ><input
            v-model.number="form.requestTimeoutMs"
            type="number"
            min="5000"
            max="120000"
            step="1000"
            required
        /></label>
        <label
          ><span>单条语音大小上限（MiB）</span
          ><input
            v-model.number="form.maxAudioMiB"
            type="number"
            min="1"
            max="20"
            required
        /></label>
        <label
          ><span>开启润色（去除语气词与口头纠正）</span
          ><input v-model="form.polish" type="checkbox"
        /></label>
        <label
          ><span>启用</span><input v-model="form.enabled" type="checkbox"
        /></label>
        <label class="wide-field"
          ><span>热词（每行一个，如 Bot 名称、成员名）</span
          ><textarea v-model="form.vocabulary" rows="3" maxlength="2000" />
        </label>
      </div>
      <div class="form-actions">
        <button
          class="button secondary"
          type="button"
          @click="formOpen = false"
        >
          取消
        </button>
        <button
          class="button primary"
          type="submit"
          :disabled="saveBusy || !session.sensitiveActive"
        >
          <Save :size="16" />{{ saveBusy ? "保存中…" : "保存" }}
        </button>
      </div>
    </form>
  </section>
</template>
