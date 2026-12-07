<script setup lang="ts">
import { enumLabel } from "../utils/status-labels";
import { confirmAction } from "../services/confirm";
import { partialFailureMessage, settleAll } from "../utils/settle";
import { formatDateTime } from "../utils/format";
import AdminFormDialog from "../components/AdminFormDialog.vue";
import SectionNavigation from "../components/SectionNavigation.vue";
import AgentSettingsPanel from "../components/AgentSettingsPanel.vue";
import MemorySettingsPanel from "../components/MemorySettingsPanel.vue";
import MemoryJobsPanel from "../components/MemoryJobsPanel.vue";
import {
  Activity,
  Bot,
  ChevronDown,
  ChevronUp,
  Cpu,
  Globe,
  GripVertical,
  Image,
  ListChecks,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Route,
  Save,
  Search,
  TestTube2,
  Trash2,
} from "@lucide/vue";
import { computed, onMounted, reactive, ref, watch } from "vue";

import {
  apiRequest,
  diagnosticSeparator,
  errorMessage,
  jsonBody,
  parseJsonObject,
} from "../services/api";
import DismissibleMessage from "../components/DismissibleMessage.vue";

interface Provider {
  id: string;
  name: string;
  apiKind: "chat-completions" | "responses";
  baseUrl: string;
  model: string;
  secretConfigured: boolean;
  parameters: Record<string, string | number | boolean>;
  requestTimeoutMs: number;
  reasoningEffort?: ReasoningEffort;
  reasoningPassthrough?: "disabled" | "same-provider";
  sessionAffinity?: "disabled" | "session-id-header";
  toolSchemaMode?: "strict" | "compatible";
  enabled: boolean;
  sortOrder: number;
  version: number;
  capabilities: {
    functionCalling: boolean;
    hostedWebSearch: boolean;
    imageInput?: boolean;
  };
  capabilityProbe: {
    functionCalling: "verified" | "failed" | "unknown";
    hostedWebSearch: "verified" | "failed" | "unknown";
    imageInput?: "verified" | "failed" | "unknown";
    checkedAt: string | null;
  };
  health: {
    state: string;
    consecutiveFailures: number;
    degradedUntil: string | null;
    lastErrorCode: string | null;
  };
}
interface AiRoute {
  createdAt: string;
  id: string;
  name: string;
  providerIds: string[];
  configuredProviderIds: string[];
  effectiveProviderIds: string[];
  unavailableProviderIds: string[];
  fallbackEnabled: boolean;
  retryPolicy: { maxRounds: number; initialDelayMs: number };
  degradePolicy: { failureThreshold: number; cooldownMs: number };
  enabled: boolean;
  version: number;
}
interface WebSearchSettings {
  maxAttempts: number;
  attemptTimeoutMs: number;
  retryDelayMs: number;
  maxResults: number;
  failurePolicy: "mode-default" | "fail" | "continue";
  source: "defaults" | "database";
  version: number;
  updatedAt: string | null;
}
interface ImageInputSettings {
  enabled: boolean;
  includeAttachments: boolean;
  includeLinkPreviewImages: boolean;
  trustedLinkPreviewHosts: string[];
  maxCurrentAttachments: number;
  maxHistoryImages: number;
  maxTotalImages: number;
  maxImageBytes: number;
  maxTotalBytes: number;
  fetchTimeoutMs: number;
  detail: "low" | "high" | "auto";
  source: "defaults" | "database";
  version: number;
  updatedAt: string | null;
}
interface ContextSettings {
  includeFromMe: boolean;
  baseMessageWindow: number;
  characterLimit: number;
  redundancyMessageWindow: number;
  source: "defaults" | "database";
  version: number;
  updatedAt: string | null;
}
type ImageInputSettingsForm = Omit<
  ImageInputSettings,
  "source" | "version" | "updatedAt" | "trustedLinkPreviewHosts"
>;
type WebSearchSettingsForm = Pick<
  WebSearchSettings,
  | "maxAttempts"
  | "attemptTimeoutMs"
  | "retryDelayMs"
  | "maxResults"
  | "failurePolicy"
>;
interface ProviderForm {
  id: string;
  expectedVersion: number;
  name: string;
  apiKind: Provider["apiKind"];
  baseUrl: string;
  model: string;
  secret: string;
  parameters: string;
  requestTimeoutMs: number;
  reasoningEffort: ReasoningEffort;
  reasoningPassthrough: "disabled" | "same-provider";
  sessionAffinity: "disabled" | "session-id-header";
  toolSchemaMode: "strict" | "compatible";
  enabled: boolean;
  functionCalling: boolean;
  hostedWebSearch: boolean;
  imageInput: boolean;
}
type ReasoningEffort =
  "default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

function probeLabel(value: "verified" | "failed" | "unknown") {
  return value === "verified"
    ? "已验证"
    : value === "failed"
      ? "失败"
      : "未探测";
}
const providers = ref<Provider[]>([]);
const routes = ref<AiRoute[]>([]);
const searchStatus = ref({ enabled: false, backend: "searxng", ready: false });
const searchSettings = ref<WebSearchSettings | null>(null);
const searchSettingsBusy = ref(false);
const imageInputSettings = ref<ImageInputSettings | null>(null);
const imageInputSettingsBusy = ref(false);
const contextSettings = ref<ContextSettings | null>(null);
const contextSettingsBusy = ref(false);
const contextSettingsForm = reactive({
  includeFromMe: true,
  baseMessageWindow: 10,
  characterLimit: 6000,
  redundancyMessageWindow: 10,
});
const imageInputSettingsForm = reactive<ImageInputSettingsForm>({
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
const searchSettingsForm = reactive<WebSearchSettingsForm>({
  maxAttempts: 2,
  attemptTimeoutMs: 8000,
  retryDelayMs: 300,
  maxResults: 5,
  failurePolicy: "mode-default",
});
const message = ref("");
const messageIsError = ref(false);
// A cleared message also clears the error tone, so a later success message
// never inherits the red style of an earlier failure.
watch(message, (value) => {
  if (!value) messageIsError.value = false;
});
const busy = ref(false);
const draggedId = ref<string | null>(null);
const providerToggleBusyIds = reactive(new Set<string>());
const providerTestBusyIds = reactive(new Set<string>());
const providerResetBusyIds = reactive(new Set<string>());
const providerDeleteBusyIds = reactive(new Set<string>());
const providerOrderBusy = ref(false);
const providerDialog = ref(false);
const routeDialog = ref(false);
const providerFormBusy = ref(false);
const routeFormBusy = ref(false);
const routeToggleBusyIds = reactive(new Set<string>());
const routeDeleteBusyIds = reactive(new Set<string>());
const providerForm = reactive<ProviderForm>({
  id: "",
  expectedVersion: 0,
  name: "",
  apiKind: "chat-completions",
  baseUrl: "",
  model: "",
  secret: "",
  parameters: "{}",
  requestTimeoutMs: 30000,
  reasoningEffort: "default",
  reasoningPassthrough: "disabled",
  sessionAffinity: "disabled",
  toolSchemaMode: "strict",
  enabled: true,
  functionCalling: false,
  hostedWebSearch: false,
  imageInput: false,
});
const routeForm = reactive({
  id: "",
  expectedVersion: 0,
  name: "",
  providerIds: [] as string[],
  fallbackEnabled: true,
  maxRounds: 2,
  initialDelayMs: 500,
  failureThreshold: 3,
  cooldownMs: 60000,
  enabled: true,
});
const providerNames = computed(
  () => new Map(providers.value.map((item) => [item.id, item.name])),
);
const healthLabels: Record<string, string> = {
  healthy: "健康",
  degraded: "已降级",
  "half-open": "恢复探测",
};

function healthLabel(state: string) {
  return healthLabels[state] ?? state;
}

function applySearchSettings(value: WebSearchSettings) {
  searchSettings.value = value;
  Object.assign(searchSettingsForm, {
    maxAttempts: value.maxAttempts,
    attemptTimeoutMs: value.attemptTimeoutMs,
    retryDelayMs: value.retryDelayMs,
    maxResults: value.maxResults,
    failurePolicy: value.failurePolicy,
  });
}
function applyContextSettings(value: ContextSettings) {
  contextSettings.value = value;
  Object.assign(contextSettingsForm, {
    includeFromMe: value.includeFromMe,
    baseMessageWindow: value.baseMessageWindow,
    redundancyMessageWindow: value.redundancyMessageWindow,
    characterLimit: value.characterLimit,
  });
}

function applyImageInputSettings(value: ImageInputSettings) {
  imageInputSettings.value = value;
  Object.assign(imageInputSettingsForm, {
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

function routeToggleLabel(item: AiRoute) {
  if (routeToggleBusyIds.has(item.id)) {
    return item.enabled ? "停用中…" : "启用中…";
  }
  return item.enabled ? "已启用" : "已停用";
}

function moveRouteProvider(providerId: string, offset: -1 | 1) {
  const currentIndex = routeForm.providerIds.indexOf(providerId);
  const nextIndex = currentIndex + offset;
  if (
    currentIndex < 0 ||
    nextIndex < 0 ||
    nextIndex >= routeForm.providerIds.length
  ) {
    return;
  }
  const ordered = [...routeForm.providerIds];
  [ordered[currentIndex], ordered[nextIndex]] = [
    ordered[nextIndex],
    ordered[currentIndex],
  ];
  routeForm.providerIds = ordered;
}

async function load() {
  busy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    const { values, failed } = await settleAll({
      providers: () => apiRequest<Provider[]>("/api/v1/ai/providers"),
      routes: () => apiRequest<AiRoute[]>("/api/v1/ai/routes"),
      searchStatus: () =>
        apiRequest<{ enabled: boolean; backend: string; ready: boolean }>(
          "/api/v1/ai/search/status",
        ),
      searchSettings: () =>
        apiRequest<WebSearchSettings>("/api/v1/ai/search/settings"),
      imageSettings: () =>
        apiRequest<ImageInputSettings>("/api/v1/ai/image-input/settings"),
      contextSettings: () =>
        apiRequest<ContextSettings>("/api/v1/ai/context/settings"),
    });
    if (values.providers) providers.value = values.providers;
    if (values.routes) routes.value = values.routes;
    if (values.searchStatus) searchStatus.value = values.searchStatus;
    if (values.searchSettings) applySearchSettings(values.searchSettings);
    if (values.imageSettings) applyImageInputSettings(values.imageSettings);
    if (values.contextSettings) applyContextSettings(values.contextSettings);
    if (failed.length) {
      message.value = partialFailureMessage(
        failed,
        {
          providers: "Provider 列表",
          routes: "路由",
          searchStatus: "联网搜索状态",
          searchSettings: "联网搜索设置",
          imageSettings: "图片输入设置",
          contextSettings: "聊天上下文设置",
        },
        errorMessage,
      );
      messageIsError.value = true;
    }
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    busy.value = false;
  }
}
async function saveContextSettings() {
  if (contextSettingsBusy.value || contextSettings.value === null) return;
  contextSettingsBusy.value = true;
  try {
    const saved = await apiRequest<ContextSettings>(
      "/api/v1/ai/context/settings",
      {
        method: "PUT",
        body: jsonBody({
          ...contextSettingsForm,
          expectedVersion: contextSettings.value.version,
        }),
      },
    );
    applyContextSettings(saved);
    message.value = "聊天上下文配置已保存，将用于后续执行。";
    messageIsError.value = false;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    contextSettingsBusy.value = false;
  }
}
async function saveImageInputSettings() {
  if (imageInputSettingsBusy.value || imageInputSettings.value === null) return;
  imageInputSettingsBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    const saved = await apiRequest<ImageInputSettings>(
      "/api/v1/ai/image-input/settings",
      {
        method: "PUT",
        body: jsonBody({
          ...imageInputSettingsForm,
          expectedVersion: imageInputSettings.value.version,
        }),
      },
    );
    applyImageInputSettings(saved);
    message.value = "原生图片输入全局配置已保存并立即生效。";
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    imageInputSettingsBusy.value = false;
  }
}

async function saveSearchSettings() {
  if (searchSettingsBusy.value || searchSettings.value === null) return;
  searchSettingsBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    const saved = await apiRequest<WebSearchSettings>(
      "/api/v1/ai/search/settings",
      {
        method: "PUT",
        body: jsonBody({
          ...searchSettingsForm,
          expectedVersion: searchSettings.value.version,
        }),
      },
    );
    applySearchSettings(saved);
    message.value = "联网搜索全局配置已保存并立即生效。";
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    searchSettingsBusy.value = false;
  }
}
function resetProvider() {
  Object.assign(providerForm, {
    id: "",
    expectedVersion: 0,
    name: "",
    apiKind: "chat-completions",
    baseUrl: "",
    model: "",
    secret: "",
    parameters: "{}",
    requestTimeoutMs: 30000,
    reasoningEffort: "default",
    reasoningPassthrough: "disabled",
    sessionAffinity: "disabled",
    toolSchemaMode: "strict",
    enabled: true,
    functionCalling: false,
    hostedWebSearch: false,
    imageInput: false,
  });
}
function editProvider(item: Provider) {
  Object.assign(providerForm, {
    id: item.id,
    expectedVersion: item.version,
    name: item.name,
    apiKind: item.apiKind,
    baseUrl: item.baseUrl,
    model: item.model,
    secret: "",
    parameters: JSON.stringify(item.parameters, null, 2),
    requestTimeoutMs: item.requestTimeoutMs,
    reasoningEffort: item.reasoningEffort ?? "default",
    reasoningPassthrough: item.reasoningPassthrough ?? "disabled",
    sessionAffinity: item.sessionAffinity ?? "disabled",
    toolSchemaMode: item.toolSchemaMode ?? "strict",
    enabled: item.enabled,
    functionCalling: item.capabilities?.functionCalling ?? false,
    hostedWebSearch: item.capabilities?.hostedWebSearch ?? false,
    imageInput: item.capabilities?.imageInput ?? false,
  });
  message.value = "";
  providerDialog.value = true;
}
async function saveProvider() {
  if (providerFormBusy.value) return;
  const isUpdate = providerForm.id !== "";
  providerFormBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    const payload = {
      name: providerForm.name,
      apiKind: providerForm.apiKind,
      baseUrl: providerForm.baseUrl,
      model: providerForm.model,
      ...(providerForm.secret ? { secret: providerForm.secret } : {}),
      parameters: parseJsonObject(providerForm.parameters),
      requestTimeoutMs: providerForm.requestTimeoutMs,
      reasoningEffort: providerForm.reasoningEffort,
      reasoningPassthrough: providerForm.reasoningPassthrough,
      sessionAffinity: providerForm.sessionAffinity,
      toolSchemaMode: providerForm.toolSchemaMode,
      enabled: providerForm.enabled,
      capabilities: {
        functionCalling: providerForm.functionCalling,
        hostedWebSearch: providerForm.hostedWebSearch,
        imageInput: providerForm.imageInput,
      },
      ...(providerForm.id
        ? { expectedVersion: providerForm.expectedVersion }
        : {}),
    };
    const saved = await apiRequest<Provider>(
      providerForm.id
        ? `/api/v1/ai/providers/${providerForm.id}`
        : "/api/v1/ai/providers",
      { method: providerForm.id ? "PUT" : "POST", body: jsonBody(payload) },
    );
    providers.value = [
      ...providers.value.filter((item) => item.id !== saved.id),
      saved,
    ].sort((left, right) => left.sortOrder - right.sortOrder);
    providerDialog.value = false;
    resetProvider();
    message.value = `已${isUpdate ? "更新" : "创建"} AI Provider「${saved.name}」。`;
    messageIsError.value = false;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    providerFormBusy.value = false;
  }
}
async function providerAction(
  item: Provider,
  action: "toggle" | "test" | "reset" | "delete",
) {
  if (action === "toggle" && providerToggleBusyIds.has(item.id)) return;
  if (action === "test" && providerTestBusyIds.has(item.id)) return;
  if (action === "reset" && providerResetBusyIds.has(item.id)) return;
  if (action === "delete" && providerDeleteBusyIds.has(item.id)) return;
  if (
    action === "delete" &&
    !(await confirmAction(`确认删除 AI Provider「${item.name}」？`))
  )
    return;
  if (action === "toggle") {
    message.value = "";
    messageIsError.value = false;
    providerToggleBusyIds.add(item.id);
  }
  if (action === "test") {
    message.value = "";
    messageIsError.value = false;
    providerTestBusyIds.add(item.id);
  }
  if (action === "reset") {
    message.value = "";
    messageIsError.value = false;
    providerResetBusyIds.add(item.id);
  }
  if (action === "delete") {
    message.value = "";
    messageIsError.value = false;
    providerDeleteBusyIds.add(item.id);
  }
  try {
    let feedback: string | null = null;
    let feedbackIsError = false;
    if (action === "toggle") {
      const updated = await apiRequest<Provider>(
        `/api/v1/ai/providers/${item.id}/enabled`,
        {
          method: "PATCH",
          body: jsonBody({
            enabled: !item.enabled,
            expectedVersion: item.version,
          }),
        },
      );
      providers.value = providers.value.map((provider) =>
        provider.id === updated.id ? updated : provider,
      );
      feedback = `已${updated.enabled ? "启用" : "停用"} AI Provider「${updated.name}」。`;
    }
    if (action === "test") {
      const result = await apiRequest<{
        success: boolean;
        model: string;
        message: string;
        durationMs: number;
        errorCode: string | null;
        checks: Array<{
          name:
            | "connectivity"
            | "functionCalling"
            | "hostedWebSearch"
            | "imageInput";
          status: "verified" | "failed" | "unknown";
          attempts: number;
          durationMs: number;
          errorCode: string | null;
          httpStatus: number | null;
          providerRequestId: string | null;
          responsePreview: string | null;
        }>;
      }>(`/api/v1/ai/providers/${item.id}/test`, { method: "POST" });
      const allVerified = result.checks.every(
        (check) => check.status === "verified",
      );
      feedback = result.success
        ? `AI Provider「${item.name}」${allVerified ? "测试通过" : "连接正常，但部分能力未通过"}：${result.message}（${result.model} · ${result.durationMs} ms）。`
        : `AI Provider「${item.name}」连接测试失败：${result.message}（${result.durationMs} ms）。${
            result.errorCode === null
              ? ""
              : `${diagnosticSeparator}${result.errorCode}`
          }`;
      feedbackIsError = !result.success || !allVerified;
      const imageMismatch = result.checks.find(
        (check) =>
          check.name === "imageInput" &&
          check.errorCode === "AI_IMAGE_PROBE_MISMATCH" &&
          check.responsePreview !== null,
      );
      if (imageMismatch?.responsePreview) {
        feedback += ` 固定图片探测回复：${imageMismatch.responsePreview}`;
      }
      // Refresh provider health only; reloading the page would discard
      // unsaved edits in the other settings forms.
      providers.value = await apiRequest<Provider[]>("/api/v1/ai/providers");
    }
    if (action === "reset") {
      const updated = await apiRequest<Provider>(
        `/api/v1/ai/providers/${item.id}/health/reset`,
        { method: "POST" },
      );
      providers.value = providers.value.map((provider) =>
        provider.id === updated.id ? updated : provider,
      );
      feedback = `已重置 AI Provider「${updated.name}」健康状态，当前状态：${healthLabel(updated.health.state)}。`;
    }
    if (action === "delete") {
      const deleted = await apiRequest<Provider>(
        `/api/v1/ai/providers/${item.id}?expectedVersion=${item.version}`,
        { method: "DELETE" },
      );
      providers.value = providers.value.filter(
        (provider) => provider.id !== deleted.id,
      );
      if (providerForm.id === deleted.id) resetProvider();
      feedback = `已删除 AI Provider「${deleted.name}」。`;
    }
    if (feedback !== null) {
      message.value = feedback;
      messageIsError.value = feedbackIsError;
    }
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    if (action === "toggle") providerToggleBusyIds.delete(item.id);
    if (action === "test") providerTestBusyIds.delete(item.id);
    if (action === "reset") providerResetBusyIds.delete(item.id);
    if (action === "delete") providerDeleteBusyIds.delete(item.id);
  }
}
async function dropProvider(targetId: string) {
  if (
    providerOrderBusy.value ||
    draggedId.value === null ||
    draggedId.value === targetId
  )
    return;
  const sourceId = draggedId.value;
  draggedId.value = null;
  const ordered = [...providers.value];
  const source = ordered.findIndex((item) => item.id === sourceId);
  const target = ordered.findIndex((item) => item.id === targetId);
  if (source < 0 || target < 0) return;
  const [moved] = ordered.splice(source, 1);
  if (moved) ordered.splice(target, 0, moved);
  await saveProviderOrder(ordered);
}

async function moveProvider(providerId: string, offset: -1 | 1) {
  if (providerOrderBusy.value) return;
  const ordered = [...providers.value];
  const source = ordered.findIndex((item) => item.id === providerId);
  const target = source + offset;
  if (source < 0 || target < 0 || target >= ordered.length) return;
  const [moved] = ordered.splice(source, 1);
  if (moved) ordered.splice(target, 0, moved);
  await saveProviderOrder(ordered);
}

async function saveProviderOrder(ordered: Provider[]) {
  if (providerOrderBusy.value) return;
  providerOrderBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    providers.value = await apiRequest<Provider[]>(
      "/api/v1/ai/providers/reorder",
      {
        method: "PUT",
        body: jsonBody({
          providers: ordered.map((item) => ({
            id: item.id,
            expectedVersion: item.version,
          })),
        }),
      },
    );
    message.value = "已保存 Provider 固定顺序。";
    messageIsError.value = false;
  } catch (cause) {
    const failure = errorMessage(cause);
    await load();
    message.value = failure;
    messageIsError.value = true;
  } finally {
    providerOrderBusy.value = false;
  }
}
function resetRoute() {
  Object.assign(routeForm, {
    id: "",
    expectedVersion: 0,
    name: "",
    providerIds: [],
    fallbackEnabled: true,
    maxRounds: 2,
    initialDelayMs: 500,
    failureThreshold: 3,
    cooldownMs: 60000,
    enabled: true,
  });
}
function editRoute(item: AiRoute) {
  message.value = "";
  routeDialog.value = true;
  Object.assign(routeForm, {
    id: item.id,
    expectedVersion: item.version,
    name: item.name,
    providerIds: [...item.providerIds],
    fallbackEnabled: item.fallbackEnabled,
    maxRounds: item.retryPolicy.maxRounds,
    initialDelayMs: item.retryPolicy.initialDelayMs,
    failureThreshold: item.degradePolicy.failureThreshold,
    cooldownMs: item.degradePolicy.cooldownMs,
    enabled: item.enabled,
  });
}
async function saveRoute() {
  if (routeFormBusy.value) return;
  const isUpdate = routeForm.id !== "";
  routeFormBusy.value = true;
  message.value = "";
  messageIsError.value = false;
  try {
    const payload = {
      name: routeForm.name,
      providerIds: routeForm.providerIds,
      fallbackEnabled: routeForm.fallbackEnabled,
      retryPolicy: {
        maxRounds: routeForm.maxRounds,
        initialDelayMs: routeForm.initialDelayMs,
      },
      degradePolicy: {
        failureThreshold: routeForm.failureThreshold,
        cooldownMs: routeForm.cooldownMs,
      },
      enabled: routeForm.enabled,
      ...(routeForm.id ? { expectedVersion: routeForm.expectedVersion } : {}),
    };
    const saved = await apiRequest<AiRoute>(
      routeForm.id ? `/api/v1/ai/routes/${routeForm.id}` : "/api/v1/ai/routes",
      { method: routeForm.id ? "PUT" : "POST", body: jsonBody(payload) },
    );
    routes.value = [
      ...routes.value.filter((item) => item.id !== saved.id),
      saved,
    ];
    routeDialog.value = false;
    resetRoute();
    message.value = `已${isUpdate ? "更新" : "创建"} Provider 路由「${saved.name}」。`;
    messageIsError.value = false;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    routeFormBusy.value = false;
  }
}
async function toggleRoute(item: AiRoute) {
  if (routeToggleBusyIds.has(item.id)) return;
  routeToggleBusyIds.add(item.id);
  message.value = "";
  messageIsError.value = false;
  try {
    const updated = await apiRequest<AiRoute>(
      `/api/v1/ai/routes/${item.id}/enabled`,
      {
        method: "PATCH",
        body: jsonBody({
          enabled: !item.enabled,
          expectedVersion: item.version,
        }),
      },
    );
    routes.value = routes.value.map((route) =>
      route.id === updated.id ? updated : route,
    );
    message.value = `已${updated.enabled ? "启用" : "停用"} Provider 路由「${updated.name}」。`;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    routeToggleBusyIds.delete(item.id);
  }
}
async function deleteRoute(item: AiRoute) {
  if (
    routeDeleteBusyIds.has(item.id) ||
    !(await confirmAction(`确认删除 Provider 路由「${item.name}」？`))
  )
    return;
  routeDeleteBusyIds.add(item.id);
  message.value = "";
  messageIsError.value = false;
  try {
    const deleted = await apiRequest<AiRoute>(
      `/api/v1/ai/routes/${item.id}?expectedVersion=${item.version}`,
      { method: "DELETE" },
    );
    routes.value = routes.value.filter((route) => route.id !== deleted.id);
    if (routeForm.id === deleted.id) resetRoute();
    message.value = `已删除 Provider 路由「${deleted.name}」。`;
    messageIsError.value = false;
  } catch (cause) {
    message.value = errorMessage(cause);
    messageIsError.value = true;
  } finally {
    routeDeleteBusyIds.delete(item.id);
  }
}
onMounted(async () => {
  await load();
});
</script>

<template>
  <main class="page-container split-admin-page reveal">
    <aside class="admin-sidebar">
      <div>
        <p class="eyebrow">路由</p>
        <h1>AI 服务</h1>
      </div>
      <SectionNavigation
        :items="[
          { id: 'agent-settings', label: 'Agent 执行配置', icon: Cpu },
          { id: 'memory-settings', label: '长期检索', icon: Search },
          { id: 'memory-jobs', label: '索引任务', icon: ListChecks },
          { id: 'search-settings', label: '联网搜索', icon: Globe },
          { id: 'context-settings', label: '聊天上下文', icon: MessageCircle },
          { id: 'image-input-settings', label: '原生图片输入', icon: Image },
          { id: 'providers', label: 'Provider', icon: Bot },
          { id: 'routes', label: '路由策略', icon: Route },
        ]"
      />
      <div class="sidebar-note">
        固定顺序由管理员配置；自动降级只影响当前有效顺序，不会改写人工排序。
      </div>
    </aside>
    <div class="admin-workspace">
      <AgentSettingsPanel />
      <MemorySettingsPanel />
      <MemoryJobsPanel id="memory-jobs" embedded />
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
        <p class="panel-description">
          统一控制所有工作流的 SearXNG HTTP
          重试、超时、结果数量和失败兜底；保存后立即生效，无需重新部署容器。
        </p>
        <p class="keyline">
          搜索后端：{{ searchStatus.backend }} ·
          {{
            !searchStatus.enabled
              ? "实例安全开关已关闭"
              : searchStatus.ready
                ? "可用"
                : "不可用"
          }}
          <span v-if="searchSettings">
            · 配置来源：{{
              searchSettings.source === "database" ? "数据库" : "系统默认"
            }}
            · 版本 {{ searchSettings.version }}
          </span>
        </p>
        <form
          v-if="searchSettings"
          class="settings-form boxed-form"
          @submit.prevent="saveSearchSettings"
        >
          <h3><Search :size="18" />工具执行参数</h3>
          <div class="field-grid">
            <label
              ><span>单个查询尝试次数</span
              ><input
                v-model.number="searchSettingsForm.maxAttempts"
                type="number"
                min="1"
                max="5"
                required
            /></label>
            <label
              ><span>最大结果数</span
              ><input
                v-model.number="searchSettingsForm.maxResults"
                type="number"
                min="1"
                max="20"
                required
            /></label>
            <label
              ><span>单次请求超时（毫秒）</span
              ><input
                v-model.number="searchSettingsForm.attemptTimeoutMs"
                type="number"
                min="1000"
                max="60000"
                step="500"
                required
            /></label>
            <label
              ><span>重试基础退避（毫秒）</span
              ><input
                v-model.number="searchSettingsForm.retryDelayMs"
                type="number"
                min="0"
                max="5000"
                step="50"
                required
            /></label>
            <label
              ><span>搜索失败处理</span
              ><select v-model="searchSettingsForm.failurePolicy">
                <option value="mode-default">
                  默认：搜索失败后继续回答（推荐）
                </option>
                <option value="continue">搜索失败后继续回答</option>
                <option value="fail">首次搜索失败时终止 AI 节点</option>
              </select></label
            >
          </div>
          <p class="panel-description">
            内部 HTTP 重试不占用 Agent 工具调用次数。只重试超时、连接失败和 HTTP
            429/502/503/504。每次 HTTP 尝试都独立使用上述单次超时。
          </p>
          <div class="form-actions">
            <button
              class="button secondary"
              type="submit"
              :disabled="searchSettingsBusy"
            >
              <Save :size="16" />{{
                searchSettingsBusy ? "保存中…" : "保存全局配置"
              }}
            </button>
          </div>
        </form>
      </section>
      <section id="context-settings" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">上下文</p>
            <h2>聊天上下文配置</h2>
          </div>
          <span class="state-badge">全局配置</span>
        </div>
        <p class="panel-description">
          历史原文达到基础窗口与缓冲窗口之和时，批量移出最早的缓冲窗口消息，回到基础窗口。当前触发消息单独追加。字符保护可能让实际保留条数少于基础窗口；移出上下文不会删除归档或索引。稳定前缀有助于缓存复用，实际命中取决于模型服务。
        </p>
        <form
          v-if="contextSettings"
          class="settings-form boxed-form"
          @submit.prevent="saveContextSettings"
        >
          <div class="field-grid">
            <label
              ><span>包含本账号消息</span
              ><input
                v-model="contextSettingsForm.includeFromMe"
                type="checkbox"
            /></label>
            <label
              ><span>基础消息窗口</span
              ><input
                v-model.number="contextSettingsForm.baseMessageWindow"
                type="number"
                min="1"
                max="50"
                required
            /></label>
            <label
              ><span>历史上下文字符保护值</span
              ><input
                v-model.number="contextSettingsForm.characterLimit"
                type="number"
                min="100"
                max="60000"
                required
            /></label>
            <label
              ><span>缓冲消息窗口</span
              ><input
                v-model.number="contextSettingsForm.redundancyMessageWindow"
                type="number"
                min="1"
                max="50"
                required
            /></label>
          </div>
          <p class="panel-description">
            来源：{{
              contextSettings.source === "database" ? "已保存配置" : "默认值"
            }}
            · 版本 {{ contextSettings.version }} · 更新于
            {{
              contextSettings.updatedAt
                ? formatDateTime(contextSettings.updatedAt)
                : "尚未保存"
            }}
          </p>
          <div class="form-actions">
            <button
              class="button secondary"
              type="button"
              :disabled="contextSettingsBusy"
              @click="
                Object.assign(contextSettingsForm, {
                  includeFromMe: true,
                  baseMessageWindow: 10,
                  redundancyMessageWindow: 10,
                  characterLimit: 6000,
                })
              "
            >
              恢复默认值（保存后生效）
            </button>
            <button
              class="button secondary"
              type="submit"
              :disabled="contextSettingsBusy"
            >
              <Save :size="16" />{{
                contextSettingsBusy ? "保存中…" : "保存上下文配置"
              }}
            </button>
          </div>
        </form>
      </section>
      <section id="image-input-settings" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">图片输入</p>
            <h2>原生图片输入</h2>
          </div>
          <span class="state-badge">全局配置</span>
        </div>
        <p class="panel-description">
          启用后，AI
          对话可按下方来源设置携带聊天图片，也可接收已授权工具返回的图片。
          两类图片共用总数量和体积额度；工具图片需要支持视觉的模型，失败时明确说明，不能静默去图后声称已看图。
        </p>
        <form
          v-if="imageInputSettings"
          class="settings-form boxed-form"
          @submit.prevent="saveImageInputSettings"
        >
          <h3><Image :size="18" />图片来源与质量</h3>
          <div class="field-grid">
            <label class="checkbox-field"
              ><input
                v-model="imageInputSettingsForm.enabled"
                type="checkbox"
              /><span>启用原生图片输入</span></label
            >
            <label class="checkbox-field"
              ><input
                v-model="imageInputSettingsForm.includeAttachments"
                type="checkbox"
              /><span>包含图片附件</span></label
            >
            <label class="checkbox-field"
              ><input
                v-model="imageInputSettingsForm.includeLinkPreviewImages"
                type="checkbox"
              /><span>包含链接卡片主图</span></label
            >
            <label
              ><span>图片细节等级</span
              ><select v-model="imageInputSettingsForm.detail">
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
                  v-model.number="imageInputSettingsForm.maxCurrentAttachments"
                  type="number"
                  min="1"
                  max="10"
                  required
              /></label>
              <label
                ><span>最近历史图片数</span
                ><input
                  v-model.number="imageInputSettingsForm.maxHistoryImages"
                  type="number"
                  min="0"
                  max="10"
                  required
              /></label>
              <label
                ><span>单次最多图片</span
                ><input
                  v-model.number="imageInputSettingsForm.maxTotalImages"
                  type="number"
                  min="1"
                  max="20"
                  required
              /></label>
              <label
                ><span>单张图片上限（字节，默认 10 MiB）</span
                ><input
                  v-model.number="imageInputSettingsForm.maxImageBytes"
                  type="number"
                  min="1024"
                  max="52428800"
                  step="1024"
                  required
              /></label>
              <label
                ><span>单次图片总上限（字节，默认 20 MiB）</span
                ><input
                  v-model.number="imageInputSettingsForm.maxTotalBytes"
                  type="number"
                  min="1024"
                  max="104857600"
                  step="1024"
                  required
              /></label>
              <label
                ><span>下载超时（毫秒）</span
                ><input
                  v-model.number="imageInputSettingsForm.fetchTimeoutMs"
                  type="number"
                  min="1000"
                  max="60000"
                  step="500"
                  required
              /></label>
            </div>
          </details>
          <div class="form-actions">
            <button
              class="button secondary"
              type="submit"
              :disabled="imageInputSettingsBusy"
            >
              <Save :size="16" />{{
                imageInputSettingsBusy ? "保存中…" : "保存图片配置"
              }}
            </button>
          </div>
        </form>
      </section>
      <section id="providers" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">模型服务</p>
            <h2>AI Provider</h2>
          </div>
          <button class="button secondary" :disabled="busy" @click="load">
            <RefreshCw :size="16" />刷新
          </button>
        </div>
        <p class="panel-description">
          拖拽或使用上下按钮改变固定顺序，启停和连通性测试即时反馈；Secret API
          Key 会在服务端加密保存，列表和接口不会回显原值。
        </p>
        <button
          class="button primary"
          type="button"
          @click="
            resetProvider();
            message = '';
            providerDialog = true;
          "
        >
          <Plus :size="16" />新建 Provider
        </button>
        <div class="provider-list">
          <article
            v-for="item in providers"
            :key="item.id"
            :draggable="!providerOrderBusy"
            @dragstart="draggedId = item.id"
            @dragover.prevent
            @drop="dropProvider(item.id)"
          >
            <div class="provider-order-controls">
              <GripVertical class="drag-handle" :size="20" aria-hidden="true" />
              <button
                class="icon-button"
                type="button"
                :disabled="providerOrderBusy || providers[0]?.id === item.id"
                :aria-label="`上移 ${item.name}`"
                :title="`上移 ${item.name}`"
                @click="moveProvider(item.id, -1)"
              >
                <ChevronUp :size="14" />
              </button>
              <button
                class="icon-button"
                type="button"
                :disabled="
                  providerOrderBusy ||
                  providers[providers.length - 1]?.id === item.id
                "
                :aria-label="`下移 ${item.name}`"
                :title="`下移 ${item.name}`"
                @click="moveProvider(item.id, 1)"
              >
                <ChevronDown :size="14" />
              </button>
            </div>
            <div class="provider-main">
              <header>
                <strong>{{ item.name }}</strong
                ><span class="table-status" :class="item.health.state">{{
                  healthLabel(item.health.state)
                }}</span
                ><span v-if="!item.enabled" class="table-status danger"
                  >已停用</span
                >
              </header>
              <p>
                {{ item.baseUrl }} · {{ enumLabel("apiKind", item.apiKind) }}
              </p>
              <footer>
                <span>{{ item.model }}</span
                ><span>{{ item.requestTimeoutMs / 1000 }}s</span
                ><span
                  v-if="
                    item.reasoningEffort && item.reasoningEffort !== 'default'
                  "
                  >推理强度：{{
                    enumLabel("reasoningEffort", item.reasoningEffort)
                  }}</span
                ><span v-if="item.reasoningPassthrough === 'same-provider'"
                  >多轮思考透传</span
                ><span v-if="item.sessionAffinity === 'session-id-header'"
                  >固定会话与缓存键</span
                ><span>{{
                  item.secretConfigured ? "API Key 已配置" : "API Key 未配置"
                }}</span
                ><span
                  v-if="item.health.lastErrorCode"
                  :title="item.health.lastErrorCode"
                  >最近有失败记录</span
                ><span v-if="item.capabilities.functionCalling"
                  >Function Calling：{{
                    probeLabel(item.capabilityProbe.functionCalling)
                  }}</span
                ><span v-if="item.capabilities.hostedWebSearch"
                  >托管搜索：{{
                    probeLabel(item.capabilityProbe.hostedWebSearch)
                  }}</span
                ><span v-if="item.capabilities.imageInput"
                  >图片输入：{{
                    probeLabel(item.capabilityProbe.imageInput ?? "unknown")
                  }}</span
                >
              </footer>
            </div>
            <div class="row-actions">
              <button
                class="button tiny secondary provider-test-action"
                :disabled="providerTestBusyIds.has(item.id)"
                :aria-busy="providerTestBusyIds.has(item.id)"
                title="使用已保存的配置测试连接与能力"
                @click="providerAction(item, 'test')"
              >
                <TestTube2 :size="14" />{{
                  providerTestBusyIds.has(item.id) ? "测试中…" : "测试"
                }}</button
              ><button
                class="button tiny secondary"
                @click="editProvider(item)"
              >
                <Pencil :size="14" />编辑</button
              ><button
                class="button tiny secondary provider-reset-action"
                :disabled="providerResetBusyIds.has(item.id)"
                :aria-busy="providerResetBusyIds.has(item.id)"
                @click="providerAction(item, 'reset')"
              >
                <Activity :size="14" />{{
                  providerResetBusyIds.has(item.id) ? "重置中…" : "重置"
                }}</button
              ><button
                class="button tiny"
                :class="item.enabled ? 'danger-ghost' : 'secondary'"
                :disabled="providerToggleBusyIds.has(item.id)"
                :aria-busy="providerToggleBusyIds.has(item.id)"
                @click="providerAction(item, 'toggle')"
              >
                {{
                  providerToggleBusyIds.has(item.id)
                    ? item.enabled
                      ? "停用中…"
                      : "启用中…"
                    : item.enabled
                      ? "停用"
                      : "启用"
                }}</button
              ><button
                class="icon-button danger"
                :disabled="providerDeleteBusyIds.has(item.id)"
                :aria-busy="providerDeleteBusyIds.has(item.id)"
                :aria-label="
                  providerDeleteBusyIds.has(item.id)
                    ? `正在删除 ${item.name}`
                    : `删除 ${item.name}`
                "
                :title="
                  providerDeleteBusyIds.has(item.id)
                    ? `正在删除 ${item.name}`
                    : `删除 ${item.name}`
                "
                @click="providerAction(item, 'delete')"
              >
                <RefreshCw
                  v-if="providerDeleteBusyIds.has(item.id)"
                  class="button-spinner"
                  :size="15"
                />
                <Trash2 v-else :size="15" />
              </button>
            </div>
          </article>
          <div v-if="!providers.length" class="empty-panel">
            <Bot :size="28" /><strong>暂无 Provider</strong>
          </div>
        </div>
        <AdminFormDialog
          v-if="providerDialog"
          :sensitive-required="false"
          :title="providerForm.id ? '编辑 Provider' : '新建 Provider'"
          :busy="providerFormBusy"
          :draft="providerForm"
          @close="providerDialog = false"
        >
          <form
            id="provider-form"
            class="settings-form boxed-form"
            @submit.prevent="saveProvider"
          >
            <h3>
              <Plus :size="18" />{{
                providerForm.id ? "编辑 Provider" : "新建 Provider"
              }}
            </h3>
            <div class="field-grid">
              <label
                ><span>名称</span
                ><input v-model.trim="providerForm.name" required /></label
              ><label
                ><span>API 类型</span
                ><select v-model="providerForm.apiKind">
                  <option value="chat-completions">Chat Completions</option>
                  <option value="responses">Responses</option>
                </select></label
              ><label class="wide-field"
                ><span>Base URL</span
                ><input
                  v-model.trim="providerForm.baseUrl"
                  type="url"
                  required /></label
              ><label
                ><span>模型</span
                ><input v-model.trim="providerForm.model" required /></label
              ><label
                ><span>API Key / Secret（Ollama 可留空）</span
                ><input
                  v-model="providerForm.secret"
                  type="password"
                  autocomplete="new-password"
                  placeholder="例如 sk-…；本地 Ollama 无需填写" /></label
              ><label
                ><span>单次请求超时（毫秒）</span
                ><input
                  v-model.number="providerForm.requestTimeoutMs"
                  type="number"
                  min="1000"
                  max="360000"
                  required /></label
              ><label
                ><span>默认推理强度</span
                ><select v-model="providerForm.reasoningEffort">
                  <option value="default">模型默认（推荐）</option>
                  <option value="none">none</option>
                  <option value="minimal">minimal</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                  <option value="xhigh">xhigh</option>
                  <option value="max">max</option>
                </select>
                <small
                  >仅推理模型有效；可用等级由模型与兼容网关决定。</small
                ></label
              ><label class="wide-field"
                ><span>默认参数（JSON）</span
                ><textarea
                  v-model="providerForm.parameters"
                  rows="4"
                ></textarea>
              </label>
              <label
                ><span>多轮思考透传</span
                ><select v-model="providerForm.reasoningPassthrough">
                  <option value="disabled">关闭（默认）</option>
                  <option value="same-provider">同渠道工具循环透传</option>
                </select>
                <small>{{
                  providerForm.apiKind === "responses"
                    ? "开启后请求 reasoning.encrypted_content 并在同渠道多轮工具循环中原样回传 reasoning 项；跨渠道降级自动剥离。"
                    : "开启后在同渠道多轮工具循环中原样回传 reasoning_content / reasoning_details 与工具签名；跨渠道降级自动剥离。"
                }}</small></label
              >
              <label
                ><span>会话亲和</span
                ><select v-model="providerForm.sessionAffinity">
                  <option value="disabled">关闭（默认）</option>
                  <option value="session-id-header">固定会话与缓存键</option>
                </select></label
              >
              <label class="wide-field">
                <span>工具参数模式</span>
                <select v-model="providerForm.toolSchemaMode">
                  <option value="strict">严格模式（默认）</option>
                  <option value="compatible">兼容模式</option>
                </select>
                <small
                  >{{
                    providerForm.toolSchemaMode === "compatible"
                      ? "可选参数未使用时省略，适用于严格模式兼容不佳的渠道。"
                      : "可选参数未使用时传 null，由上游约束参数格式。"
                  }}两种模式均保留服务端参数校验和权限检查。</small
                >
              </label>
              <label class="checkbox-field"
                ><input
                  v-model="providerForm.functionCalling"
                  type="checkbox"
                />
                <span>支持 Function Calling</span></label
              >
              <label class="checkbox-field"
                ><input
                  v-model="providerForm.hostedWebSearch"
                  type="checkbox"
                />
                <span>支持 Provider 托管联网搜索</span></label
              >
              <label class="checkbox-field"
                ><input v-model="providerForm.imageInput" type="checkbox" />
                <span>支持原生图片输入</span></label
              >
            </div>
            <div class="form-actions">
              <button
                class="button primary"
                :disabled="providerFormBusy"
                :aria-busy="providerFormBusy"
              >
                <Save :size="16" />{{
                  providerFormBusy ? "保存中…" : "保存 Provider"
                }}
              </button>
            </div>
          </form>
        </AdminFormDialog>
      </section>
      <section id="routes" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">重试 · 回退 · 降级</p>
            <h2>Provider 路由</h2>
          </div>
          <span class="state-badge">运行策略</span>
        </div>
        <button
          class="button primary"
          type="button"
          @click="
            resetRoute();
            message = '';
            routeDialog = true;
          "
        >
          <Plus :size="16" />新建 路由
        </button>
        <div class="table-shell route-table">
          <table>
            <thead>
              <tr>
                <th>路由名称</th>
                <th>状态</th>
                <th>固定候选</th>
                <th>当前有效</th>
                <th>运行策略</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in routes" :key="item.id">
                <td>
                  <strong>{{ item.name }}</strong>
                </td>
                <td>
                  <button
                    class="switch-button"
                    role="switch"
                    :aria-checked="item.enabled"
                    :class="{ active: item.enabled }"
                    :disabled="routeToggleBusyIds.has(item.id)"
                    :aria-busy="routeToggleBusyIds.has(item.id)"
                    @click="toggleRoute(item)"
                  >
                    <span></span>{{ routeToggleLabel(item) }}
                  </button>
                </td>
                <td>
                  <div class="route-flow">
                    <span
                      v-for="(id, index) in item.configuredProviderIds.length
                        ? item.configuredProviderIds
                        : providers.map((provider) => provider.id)"
                      :key="id"
                      :class="{
                        unavailable: item.unavailableProviderIds.includes(id),
                      }"
                      >{{ index + 1 }} ·
                      {{ providerNames.get(id) || id.slice(0, 8) }}</span
                    >
                  </div>
                </td>
                <td>
                  <div class="route-flow effective">
                    <span
                      v-for="(id, index) in item.effectiveProviderIds"
                      :key="id"
                      >{{ index + 1 }} ·
                      {{ providerNames.get(id) || id.slice(0, 8) }}</span
                    ><span
                      v-if="!item.effectiveProviderIds.length"
                      class="empty"
                      >暂无可用候选</span
                    >
                  </div>
                </td>
                <td>
                  Fallback {{ item.fallbackEnabled ? "开启" : "关闭" }} ·
                  {{ item.retryPolicy.maxRounds }} 轮 ·
                  {{ item.degradePolicy.failureThreshold }} 次失败后冷却
                  {{ item.degradePolicy.cooldownMs / 1000 }}s
                </td>
                <td>{{ formatDateTime(item.createdAt) }}</td>
                <td>
                  <div class="row-actions">
                    <button
                      class="button tiny secondary"
                      @click="editRoute(item)"
                    >
                      编辑策略</button
                    ><button
                      class="icon-button danger"
                      :disabled="routeDeleteBusyIds.has(item.id)"
                      :aria-busy="routeDeleteBusyIds.has(item.id)"
                      :aria-label="
                        routeDeleteBusyIds.has(item.id)
                          ? `正在删除 ${item.name}`
                          : `删除 ${item.name}`
                      "
                      @click="deleteRoute(item)"
                    >
                      <RefreshCw
                        v-if="routeDeleteBusyIds.has(item.id)"
                        class="button-spinner"
                        :size="15"
                      /><Trash2 v-else :size="15" />
                    </button>
                  </div>
                </td>
              </tr>
              <tr v-if="!routes.length">
                <td colspan="7">暂无 Provider 路由</td>
              </tr>
            </tbody>
          </table>
        </div>
        <AdminFormDialog
          v-if="routeDialog"
          :sensitive-required="false"
          :title="routeForm.id ? '编辑 路由' : '新建 路由'"
          :busy="routeFormBusy"
          :draft="routeForm"
          @close="routeDialog = false"
        >
          <form class="settings-form boxed-form" @submit.prevent="saveRoute">
            <h3>
              <Route :size="18" />{{ routeForm.id ? "编辑路由" : "新建路由" }}
            </h3>
            <div class="field-grid">
              <label
                ><span>名称</span
                ><input v-model.trim="routeForm.name" required /></label
              ><label
                ><span>最大轮次</span
                ><input
                  v-model.number="routeForm.maxRounds"
                  type="number"
                  min="1"
                  max="5" /></label
              ><label
                ><span>初始延迟（ms）</span
                ><input
                  v-model.number="routeForm.initialDelayMs"
                  type="number"
                  min="0"
                  max="10000" /></label
              ><label
                ><span>降级阈值</span
                ><input
                  v-model.number="routeForm.failureThreshold"
                  type="number"
                  min="1"
                  max="100" /></label
              ><label
                ><span>冷却时间（ms）</span
                ><input
                  v-model.number="routeForm.cooldownMs"
                  type="number"
                  min="1000"
                  max="3600000" /></label
              ><label class="checkbox-field"
                ><input
                  v-model="routeForm.fallbackEnabled"
                  type="checkbox"
                /><span>启用 Fallback</span></label
              >
              <fieldset class="wide-field">
                <legend>有序候选</legend>
                <div class="candidate-options">
                  <label
                    v-for="item in providers"
                    :key="item.id"
                    class="checkbox-field"
                    ><input
                      v-model="routeForm.providerIds"
                      type="checkbox"
                      :value="item.id"
                    /><span>{{ item.name }}</span></label
                  >
                </div>
                <div
                  v-if="routeForm.providerIds.length"
                  class="selected-provider-order"
                >
                  <div v-for="(id, index) in routeForm.providerIds" :key="id">
                    <span
                      >{{ index + 1 }} · {{ providerNames.get(id) || id }}</span
                    >
                    <div>
                      <button
                        type="button"
                        :disabled="index === 0"
                        :aria-label="`上移 ${providerNames.get(id) || id}`"
                        @click="moveRouteProvider(id, -1)"
                      >
                        ↑</button
                      ><button
                        type="button"
                        :disabled="index === routeForm.providerIds.length - 1"
                        :aria-label="`下移 ${providerNames.get(id) || id}`"
                        @click="moveRouteProvider(id, 1)"
                      >
                        ↓
                      </button>
                    </div>
                  </div>
                </div>
              </fieldset>
            </div>
            <div class="form-actions">
              <button
                class="button primary"
                :disabled="routeFormBusy"
                :aria-busy="routeFormBusy"
              >
                <Save :size="16" />{{ routeFormBusy ? "保存中…" : "保存路由" }}
              </button>
            </div>
          </form>
        </AdminFormDialog>
      </section>
    </div>
    <!-- After the Provider/route dialogs: saving closes the dialog and raises
      the result toast in the same update; it must not go into the closing
      dialog. -->
    <DismissibleMessage
      v-if="message"
      :error="messageIsError"
      @close="message = ''"
      >{{ message }}</DismissibleMessage
    >
  </main>
</template>
