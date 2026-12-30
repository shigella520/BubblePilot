<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import {
  Grid2x2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  SlidersVertical,
} from "@lucide/vue";
import AdminFormDialog from "./AdminFormDialog.vue";
import DismissibleMessage from "./DismissibleMessage.vue";
import ToggleSwitch from "./ToggleSwitch.vue";
import { apiAllPages, apiRequest, errorMessage } from "../services/api";
import { useSessionStore } from "../stores/session";

type ToolRiskTier = "read" | "write" | "destructive";
type ChatScope = "all" | "chat";
type ViewMode = "by-plugin" | "matrix";
type PresetKey = "off" | "deny" | "enabled" | "read" | "write" | "destructive";

interface PluginSummary {
  id: string;
  name: string;
  enabled: boolean;
  metadata?: { description?: string };
}

interface WorkflowSummary {
  id: string;
  name: string;
  status: string;
}

interface ChatSummary {
  id: string;
  displayName: string | null;
  providerChatId: string;
  type: string;
  enabled: boolean;
  messageCount: number;
}

interface ApprovedTool {
  server: string;
  hash: string;
  definition: { name: string; description: string };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  riskTier?: ToolRiskTier;
  riskSource?: "meta" | "annotations" | "default";
}

interface PluginDetail {
  id: string;
  name: string;
  config: {
    tools: ApprovedTool[];
    disabledTools: string[];
    toolRiskOverrides?: Record<string, ToolRiskTier>;
  };
}

interface AuthorizationRule {
  id: string;
  pluginId: string;
  workflowId: string;
  chatScope: ChatScope;
  chatId: string | null;
  allowRead: boolean;
  allowWrite: boolean;
  allowDestructive: boolean;
  extraAllowedTools: string[];
  excludedTools: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  pluginName?: string;
  workflowName?: string;
  chatDisplayName?: string | null;
}

interface FineTuneForm {
  pluginId: string;
  workflowId: string;
  chatScope: ChatScope;
  chatId: string | null;
  hasExistingRule: boolean;
  existingRuleId: string | null;
  allowRead: boolean;
  allowWrite: boolean;
  allowDestructive: boolean;
  extraAllowedTools: string[];
  excludedTools: string[];
  enabled: boolean;
}

interface TierCounts {
  read: number;
  write: number;
  destructive: number;
  total: number;
}

interface PresetOption {
  key: PresetKey;
  label: string;
  tone: "neutral" | "danger" | "read" | "write" | "destructive";
}

const riskLabel: Record<ToolRiskTier, string> = {
  read: "只读",
  write: "写入",
  destructive: "高危",
};

const props = defineProps<{
  workflowId?: string;
}>();

const session = useSessionStore();
const busy = ref(false);
const savingKey = ref("");
const error = ref("");
const notice = ref("");

const rules = ref<AuthorizationRule[]>([]);
const plugins = ref<PluginSummary[]>([]);
const workflows = ref<WorkflowSummary[]>([]);
const chats = ref<ChatSummary[]>([]);
const pluginDetails = ref<Record<string, PluginDetail>>({});

const selectedWorkflowId = ref(props.workflowId ?? "");
const selectedPluginId = ref("");
const viewMode = ref<ViewMode>("by-plugin");
const showAllChatsInMatrix = ref(false);

const newOverrideChatId = ref("");
const newOverridePreset = ref<PresetKey>("read");

const fineTuneOpen = ref(false);
const fineTuneBusy = ref(false);
const fineTuneForm = ref<FineTuneForm | null>(null);

function effectiveToolRisk(
  detail: PluginDetail,
  tool: ApprovedTool,
): ToolRiskTier {
  const key = `${tool.server}/${tool.definition.name}`;
  const override = detail.config.toolRiskOverrides?.[key];
  if (override) return override;
  if (tool.riskTier) return tool.riskTier;
  if (tool.annotations?.destructiveHint) return "destructive";
  if (tool.annotations?.readOnlyHint) return "read";
  return "write";
}

function pluginActiveTools(pluginId: string) {
  const detail = pluginDetails.value[pluginId];
  if (!detail) return [];
  const disabled = new Set(detail.config.disabledTools ?? []);
  return detail.config.tools
    .map((tool) => {
      const key = `${tool.server}/${tool.definition.name}`;
      return {
        key,
        name: tool.definition.name,
        server: tool.server,
        description: tool.definition.description,
        risk: effectiveToolRisk(detail, tool),
        disabled: disabled.has(key),
      };
    })
    .filter((tool) => !tool.disabled);
}

function pluginTierCounts(pluginId: string): TierCounts {
  const counts: TierCounts = { read: 0, write: 0, destructive: 0, total: 0 };
  for (const tool of pluginActiveTools(pluginId)) {
    counts[tool.risk] += 1;
    counts.total += 1;
  }
  return counts;
}

function presetOptionsFor(pluginId: string, scope: ChatScope): PresetOption[] {
  const counts = pluginTierCounts(pluginId);
  const first: PresetOption =
    scope === "all"
      ? { key: "off", label: "未授权", tone: "neutral" }
      : { key: "deny", label: "明确拒绝", tone: "danger" };

  if (counts.total === 0) {
    return [first, { key: "enabled", label: "允许", tone: "read" }];
  }

  const options: PresetOption[] = [first];
  if (counts.read > 0) {
    options.push({ key: "read", label: "仅只读", tone: "read" });
  }
  if (counts.write > 0) {
    options.push({
      key: "write",
      label: counts.read > 0 ? "读 + 写" : "写入",
      tone: "write",
    });
  }
  if (counts.destructive > 0) {
    options.push({
      key: "destructive",
      label: counts.read > 0 || counts.write > 0 ? "全权限（含高危）" : "高危",
      tone: "destructive",
    });
  }
  return options;
}

function defaultNewOverridePreset(pluginId: string): PresetKey {
  const counts = pluginTierCounts(pluginId);
  if (counts.total === 0) return "enabled";
  if (counts.read > 0) return "read";
  if (counts.write > 0) return "write";
  return "destructive";
}

function ruleMatchesPreset(
  rule: AuthorizationRule | null,
  pluginId: string,
  scope: ChatScope,
): PresetKey | "custom" {
  if (!rule) return "off";
  if (!rule.enabled) return scope === "chat" ? "deny" : "off";
  if (rule.extraAllowedTools.length > 0 || rule.excludedTools.length > 0) {
    return "custom";
  }
  const counts = pluginTierCounts(pluginId);
  if (counts.total === 0) return "enabled";

  const hasRead = counts.read > 0 && rule.allowRead;
  const hasWrite = counts.write > 0 && rule.allowWrite;
  const hasDestructive = counts.destructive > 0 && rule.allowDestructive;

  if (!hasRead && !hasWrite && !hasDestructive) {
    return scope === "chat" ? "deny" : "off";
  }
  if (hasDestructive) {
    const expectsRead = counts.read === 0 || hasRead;
    const expectsWrite = counts.write === 0 || hasWrite;
    return expectsRead && expectsWrite ? "destructive" : "custom";
  }
  if (hasWrite) {
    const expectsRead = counts.read === 0 || hasRead;
    return expectsRead ? "write" : "custom";
  }
  return "read";
}

function presetPayload(
  preset: PresetKey,
  pluginId: string,
): {
  enabled: boolean;
  allowRead: boolean;
  allowWrite: boolean;
  allowDestructive: boolean;
} {
  const counts = pluginTierCounts(pluginId);
  if (preset === "off" || preset === "deny") {
    return {
      enabled: false,
      allowRead: false,
      allowWrite: false,
      allowDestructive: false,
    };
  }
  if (preset === "enabled") {
    return {
      enabled: true,
      allowRead: true,
      allowWrite: false,
      allowDestructive: false,
    };
  }
  if (preset === "read") {
    return {
      enabled: true,
      allowRead: true,
      allowWrite: false,
      allowDestructive: false,
    };
  }
  if (preset === "write") {
    return {
      enabled: true,
      allowRead: counts.read > 0,
      allowWrite: true,
      allowDestructive: false,
    };
  }
  return {
    enabled: true,
    allowRead: counts.read > 0 || true,
    allowWrite: counts.write > 0,
    allowDestructive: true,
  };
}

function effectiveSummary(
  rule: AuthorizationRule | null,
  pluginId: string,
): {
  label: string;
  tone: "none" | "deny" | "read" | "write" | "destructive";
  hasCustom: boolean;
} {
  if (!rule) {
    return { label: "未授权", tone: "none", hasCustom: false };
  }
  if (!rule.enabled) {
    return {
      label: rule.chatScope === "chat" ? "明确拒绝" : "未授权",
      tone: rule.chatScope === "chat" ? "deny" : "none",
      hasCustom: false,
    };
  }
  const hasCustom =
    rule.extraAllowedTools.length > 0 || rule.excludedTools.length > 0;
  const counts = pluginTierCounts(pluginId);
  if (counts.total === 0) {
    return { label: "已启用", tone: "read", hasCustom };
  }
  const effRead = counts.read > 0 && rule.allowRead;
  const effWrite = counts.write > 0 && rule.allowWrite;
  const effDest = counts.destructive > 0 && rule.allowDestructive;

  if (effDest) {
    const label = effRead || effWrite ? "含高危" : "仅高危";
    return { label, tone: "destructive", hasCustom };
  }
  if (effWrite) {
    return {
      label: effRead ? "读 + 写" : "写入",
      tone: "write",
      hasCustom,
    };
  }
  if (effRead) {
    return { label: "仅只读", tone: "read", hasCustom };
  }
  if (rule.extraAllowedTools.length > 0) {
    return {
      label: `微调(${rule.extraAllowedTools.length})`,
      tone: "write",
      hasCustom: true,
    };
  }
  return { label: "无可用工具", tone: "none", hasCustom };
}

const sortedChats = computed(() =>
  [...chats.value].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.messageCount !== b.messageCount)
      return b.messageCount - a.messageCount;
    return chatLabel(a).localeCompare(chatLabel(b), "zh-CN");
  }),
);

const chatMap = computed(
  () => new Map(chats.value.map((chat) => [chat.id, chat])),
);

const pluginMap = computed(
  () => new Map(plugins.value.map((plugin) => [plugin.id, plugin])),
);

function chatLabel(chat: ChatSummary): string {
  const base = chat.displayName?.trim() || chat.providerChatId;
  return chat.type === "group" ? base : `${base}（私聊）`;
}

function chatNameById(chatId: string | null, fallback?: string | null): string {
  if (!chatId) return "未知聊天";
  const found = chatMap.value.get(chatId);
  if (found) return chatLabel(found);
  return fallback || chatId;
}

function shortPluginName(name: string): string {
  return name.replace(/^bubblepilot-/u, "");
}

const workflowRules = computed(() =>
  rules.value.filter((rule) => rule.workflowId === selectedWorkflowId.value),
);

function findRule(
  pluginId: string,
  scope: ChatScope,
  chatId: string | null = null,
): AuthorizationRule | null {
  return (
    workflowRules.value.find(
      (r) =>
        r.pluginId === pluginId &&
        r.chatScope === scope &&
        (scope === "all" ? r.chatId === null : r.chatId === chatId),
    ) ?? null
  );
}

function pluginRulesInWorkflow(pluginId: string) {
  return workflowRules.value.filter((r) => r.pluginId === pluginId);
}

const selectedPlugin = computed(
  () => pluginMap.value.get(selectedPluginId.value) ?? null,
);

const selectedDefaultRule = computed(() =>
  selectedPluginId.value ? findRule(selectedPluginId.value, "all") : null,
);

const selectedChatOverrides = computed(() =>
  selectedPluginId.value
    ? workflowRules.value
        .filter(
          (r) =>
            r.pluginId === selectedPluginId.value && r.chatScope === "chat",
        )
        .sort((a, b) =>
          chatNameById(a.chatId, a.chatDisplayName).localeCompare(
            chatNameById(b.chatId, b.chatDisplayName),
            "zh-CN",
          ),
        )
    : [],
);

const overriddenChatIds = computed(
  () =>
    new Set(
      selectedChatOverrides.value
        .map((r) => r.chatId)
        .filter((id): id is string => Boolean(id)),
    ),
);

const availableChatsForOverride = computed(() =>
  sortedChats.value.filter((chat) => !overriddenChatIds.value.has(chat.id)),
);

const availableMonitoredChats = computed(() =>
  availableChatsForOverride.value.filter((chat) => chat.enabled),
);

const availableOtherChats = computed(() =>
  availableChatsForOverride.value.filter((chat) => !chat.enabled),
);

const inheritedMonitoredCount = computed(
  () => availableMonitoredChats.value.length,
);

const matrixChats = computed(() => {
  const overriddenAny = new Set(
    workflowRules.value
      .filter((r) => r.chatScope === "chat" && r.chatId)
      .map((r) => r.chatId as string),
  );
  if (showAllChatsInMatrix.value) return sortedChats.value;
  return sortedChats.value.filter(
    (chat) => chat.enabled || overriddenAny.has(chat.id),
  );
});

interface TricolorState {
  read: boolean;
  write: boolean;
  destructive: boolean;
  readAllowed: number;
  writeAllowed: number;
  destructiveAllowed: number;
  totalAllowed: number;
  totalTools: number;
}

function effectiveTricolor(
  rule: AuthorizationRule | null,
  pluginId: string,
): TricolorState {
  const tools = pluginActiveTools(pluginId);
  const state: TricolorState = {
    read: false,
    write: false,
    destructive: false,
    readAllowed: 0,
    writeAllowed: 0,
    destructiveAllowed: 0,
    totalAllowed: 0,
    totalTools: tools.length,
  };
  if (!rule || !rule.enabled) return state;
  if (tools.length === 0) {
    state.read = rule.allowRead;
    return state;
  }
  const extra = new Set(rule.extraAllowedTools);
  const excluded = new Set(rule.excludedTools);
  for (const tool of tools) {
    if (excluded.has(tool.key)) continue;
    const tierAllowed =
      (tool.risk === "read" && rule.allowRead) ||
      (tool.risk === "write" && rule.allowWrite) ||
      (tool.risk === "destructive" && rule.allowDestructive);
    if (!tierAllowed && !extra.has(tool.key)) continue;
    state.totalAllowed += 1;
    if (tool.risk === "read") {
      state.read = true;
      state.readAllowed += 1;
    } else if (tool.risk === "write") {
      state.write = true;
      state.writeAllowed += 1;
    } else {
      state.destructive = true;
      state.destructiveAllowed += 1;
    }
  }
  return state;
}

function tricolorTooltip(
  tri: TricolorState,
  summary: { label: string },
  modeLabel: string,
): string {
  if (tri.totalTools === 0) return `${summary.label}（${modeLabel}）`;
  const parts: string[] = [];
  if (tri.readAllowed > 0) parts.push(`只读 ${tri.readAllowed}`);
  if (tri.writeAllowed > 0) parts.push(`写入 ${tri.writeAllowed}`);
  if (tri.destructiveAllowed > 0) parts.push(`高危 ${tri.destructiveAllowed}`);
  if (!parts.length) return `${summary.label}（${modeLabel}）`;
  return `${modeLabel} · 已放行 ${parts.join(" / ")}（共 ${tri.totalAllowed}/${tri.totalTools} 个工具）`;
}

function matrixCellState(pluginId: string, chatId: string | null) {
  if (chatId === null) {
    const allRule = findRule(pluginId, "all");
    const summary = effectiveSummary(allRule, pluginId);
    const tricolor = effectiveTricolor(allRule, pluginId);
    return {
      rule: allRule,
      isOverride: false,
      isInherited: false,
      summary,
      tricolor,
      hasFlavors: tricolor.read || tricolor.write || tricolor.destructive,
      tooltip: tricolorTooltip(tricolor, summary, "默认策略"),
    };
  }
  const chatRule = findRule(pluginId, "chat", chatId);
  if (chatRule) {
    const summary = effectiveSummary(chatRule, pluginId);
    const tricolor = effectiveTricolor(chatRule, pluginId);
    return {
      rule: chatRule,
      isOverride: true,
      isInherited: false,
      summary,
      tricolor,
      hasFlavors: tricolor.read || tricolor.write || tricolor.destructive,
      tooltip: tricolorTooltip(tricolor, summary, "指定聊天覆盖"),
    };
  }
  const allRule = findRule(pluginId, "all");
  const summary = effectiveSummary(allRule, pluginId);
  const tricolor = effectiveTricolor(allRule, pluginId);
  return {
    rule: allRule,
    isOverride: false,
    isInherited: Boolean(allRule?.enabled),
    summary,
    tricolor,
    hasFlavors: tricolor.read || tricolor.write || tricolor.destructive,
    tooltip: tricolorTooltip(tricolor, summary, "继承默认"),
  };
}

function tierSummaryText(pluginId: string): string {
  const counts = pluginTierCounts(pluginId);
  if (counts.total === 0) return "无 MCP 工具";
  const parts: string[] = [];
  if (counts.read > 0) parts.push(`${counts.read} 只读`);
  if (counts.write > 0) parts.push(`${counts.write} 写入`);
  if (counts.destructive > 0) parts.push(`${counts.destructive} 高危`);
  return parts.join(" · ");
}

async function loadAll() {
  busy.value = true;
  error.value = "";
  try {
    const [ruleList, pluginList, workflowList, chatList] = await Promise.all([
      apiRequest<AuthorizationRule[]>("/api/v1/plugin-authorizations"),
      apiRequest<PluginSummary[]>("/api/v1/plugins"),
      apiRequest<WorkflowSummary[]>("/api/v1/workflows"),
      apiAllPages<ChatSummary>("/api/v1/chats?limit=100").catch(() => []),
    ]);
    rules.value = ruleList;
    plugins.value = pluginList;
    workflows.value = workflowList;
    chats.value = chatList;

    if (props.workflowId) {
      selectedWorkflowId.value = props.workflowId;
    } else if (
      !selectedWorkflowId.value ||
      !workflowList.some((w) => w.id === selectedWorkflowId.value)
    ) {
      const preferred =
        workflowList.find((w) => w.status === "active") ?? workflowList[0];
      selectedWorkflowId.value = preferred?.id ?? "";
    }
    if (
      !selectedPluginId.value ||
      !pluginList.some((p) => p.id === selectedPluginId.value)
    ) {
      selectedPluginId.value = pluginList[0]?.id ?? "";
    }

    // Load tool inventories for all installed plugins so tiers reflect actual capabilities.
    const detailResults = await Promise.all(
      pluginList.map((plugin) =>
        apiRequest<PluginDetail>(`/api/v1/plugins/${plugin.id}`).catch(
          () => null,
        ),
      ),
    );
    const nextDetails: Record<string, PluginDetail> = {};
    for (const detail of detailResults) {
      if (detail) nextDetails[detail.id] = detail;
    }
    pluginDetails.value = nextDetails;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

watch(
  [selectedPluginId, pluginDetails],
  ([pluginId]) => {
    if (!pluginId) return;
    const validKeys = presetOptionsFor(pluginId, "chat").map((o) => o.key);
    if (!validKeys.includes(newOverridePreset.value)) {
      newOverridePreset.value = defaultNewOverridePreset(pluginId);
    }
  },
  { immediate: true },
);

watch(
  () => props.workflowId,
  (id) => {
    if (id) {
      selectedWorkflowId.value = id;
    }
  },
);

watch(selectedPluginId, () => {
  newOverrideChatId.value = "";
});

async function refreshRulesOnly() {
  rules.value = await apiRequest<AuthorizationRule[]>(
    "/api/v1/plugin-authorizations",
  );
}

function ensureUnlocked(): boolean {
  if (session.sensitiveActive) return true;
  session.requestUnlock();
  return false;
}

async function applyPreset(
  pluginId: string,
  scope: ChatScope,
  chatId: string | null,
  preset: PresetKey,
) {
  if (!selectedWorkflowId.value || savingKey.value) return;
  if (!ensureUnlocked()) return;

  const key = `${pluginId}:${scope}:${chatId ?? "all"}`;
  savingKey.value = key;
  error.value = "";
  notice.value = "";
  try {
    const existing = findRule(pluginId, scope, chatId);
    if (scope === "all" && preset === "off") {
      if (existing) {
        await apiRequest(`/api/v1/plugin-authorizations/${existing.id}`, {
          method: "DELETE",
        });
      }
      await refreshRulesOnly();
      notice.value = "已关闭默认授权。";
      return;
    }

    const tiers = presetPayload(preset, pluginId);
    await apiRequest<AuthorizationRule>("/api/v1/plugin-authorizations", {
      method: "PUT",
      body: JSON.stringify({
        pluginId,
        workflowId: selectedWorkflowId.value,
        chatScope: scope,
        chatId: scope === "chat" ? chatId : null,
        allowRead: tiers.allowRead,
        allowWrite: tiers.allowWrite,
        allowDestructive: tiers.allowDestructive,
        extraAllowedTools: [],
        excludedTools: [],
        enabled: tiers.enabled,
      }),
    });
    await refreshRulesOnly();
    notice.value =
      scope === "all" ? "默认策略已更新。" : "指定聊天覆盖策略已更新。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    savingKey.value = "";
  }
}

async function addChatOverride() {
  if (!selectedPluginId.value || !newOverrideChatId.value) return;
  const targetChatId = newOverrideChatId.value;
  await applyPreset(
    selectedPluginId.value,
    "chat",
    targetChatId,
    newOverridePreset.value,
  );
  if (!error.value) {
    newOverrideChatId.value = "";
  }
}

async function revertChatOverride(rule: AuthorizationRule) {
  if (savingKey.value) return;
  if (!ensureUnlocked()) return;

  const key = `${rule.pluginId}:chat:${rule.chatId ?? ""}`;
  savingKey.value = key;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest(`/api/v1/plugin-authorizations/${rule.id}`, {
      method: "DELETE",
    });
    await refreshRulesOnly();
    notice.value = `已移除「${chatNameById(rule.chatId, rule.chatDisplayName)}」的覆盖规则，现自动继承默认策略。`;
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    savingKey.value = "";
  }
}

function openFineTune(
  pluginId: string,
  scope: ChatScope,
  chatId: string | null,
) {
  if (!selectedWorkflowId.value) return;
  const existing = findRule(pluginId, scope, chatId);
  const inherited =
    !existing && scope === "chat" ? findRule(pluginId, "all") : null;
  const seed = existing ?? inherited;
  const counts = pluginTierCounts(pluginId);

  fineTuneForm.value = {
    pluginId,
    workflowId: selectedWorkflowId.value,
    chatScope: scope,
    chatId,
    hasExistingRule: Boolean(existing),
    existingRuleId: existing?.id ?? null,
    allowRead: seed ? seed.allowRead : counts.read > 0,
    allowWrite: seed ? seed.allowWrite : false,
    allowDestructive: seed ? seed.allowDestructive : false,
    extraAllowedTools: seed ? [...seed.extraAllowedTools] : [],
    excludedTools: seed ? [...seed.excludedTools] : [],
    enabled: seed ? seed.enabled : true,
  };
  fineTuneOpen.value = true;
}

const fineTuneTools = computed(() =>
  fineTuneForm.value ? pluginActiveTools(fineTuneForm.value.pluginId) : [],
);

const fineTuneCounts = computed(() =>
  fineTuneForm.value
    ? pluginTierCounts(fineTuneForm.value.pluginId)
    : { read: 0, write: 0, destructive: 0, total: 0 },
);

function fineTuneTierAllows(tier: ToolRiskTier): boolean {
  if (!fineTuneForm.value) return false;
  if (tier === "read") return fineTuneForm.value.allowRead;
  if (tier === "write") return fineTuneForm.value.allowWrite;
  return fineTuneForm.value.allowDestructive;
}

function fineTuneToolMode(key: string): "follow" | "allow" | "exclude" {
  if (!fineTuneForm.value) return "follow";
  if (fineTuneForm.value.excludedTools.includes(key)) return "exclude";
  if (fineTuneForm.value.extraAllowedTools.includes(key)) return "allow";
  return "follow";
}

function setFineTuneToolMode(key: string, mode: string) {
  if (!fineTuneForm.value) return;
  fineTuneForm.value.extraAllowedTools =
    fineTuneForm.value.extraAllowedTools.filter((item) => item !== key);
  fineTuneForm.value.excludedTools = fineTuneForm.value.excludedTools.filter(
    (item) => item !== key,
  );
  if (mode === "allow") {
    fineTuneForm.value.extraAllowedTools = [
      ...fineTuneForm.value.extraAllowedTools,
      key,
    ];
  } else if (mode === "exclude") {
    fineTuneForm.value.excludedTools = [
      ...fineTuneForm.value.excludedTools,
      key,
    ];
  }
}

const fineTuneAllowedCount = computed(() => {
  const f = fineTuneForm.value;
  if (!f || !f.enabled) return 0;
  const extra = new Set(f.extraAllowedTools);
  const excluded = new Set(f.excludedTools);
  return fineTuneTools.value.filter(
    (tool) =>
      !excluded.has(tool.key) &&
      (fineTuneTierAllows(tool.risk) || extra.has(tool.key)),
  ).length;
});

async function saveFineTune() {
  const f = fineTuneForm.value;
  if (!f || fineTuneBusy.value) return;
  fineTuneBusy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest<AuthorizationRule>("/api/v1/plugin-authorizations", {
      method: "PUT",
      body: JSON.stringify({
        pluginId: f.pluginId,
        workflowId: f.workflowId,
        chatScope: f.chatScope,
        chatId: f.chatScope === "chat" ? f.chatId : null,
        allowRead: f.allowRead,
        allowWrite: f.allowWrite,
        allowDestructive: f.allowDestructive,
        extraAllowedTools: f.extraAllowedTools,
        excludedTools: f.excludedTools,
        enabled: f.enabled,
      }),
    });
    fineTuneOpen.value = false;
    await refreshRulesOnly();
    notice.value = "授权策略与工具微调已保存。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    fineTuneBusy.value = false;
  }
}

async function deleteFineTuneRule() {
  const f = fineTuneForm.value;
  if (!f?.existingRuleId || fineTuneBusy.value) return;
  fineTuneBusy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await apiRequest(`/api/v1/plugin-authorizations/${f.existingRuleId}`, {
      method: "DELETE",
    });
    fineTuneOpen.value = false;
    await refreshRulesOnly();
    notice.value =
      f.chatScope === "chat"
        ? "已恢复继承默认策略。"
        : "已移除该默认授权策略。";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    fineTuneBusy.value = false;
  }
}

onMounted(() => void loadAll());
</script>

<template>
  <section id="plugin-authorizations" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">权限控制</p>
        <h2>插件授权策略</h2>
      </div>
      <div class="auth-head-actions">
        <div class="view-switcher" role="tablist" aria-label="授权视图切换">
          <button
            type="button"
            role="tab"
            class="view-tab"
            :class="{ active: viewMode === 'by-plugin' }"
            :aria-selected="viewMode === 'by-plugin'"
            @click="viewMode = 'by-plugin'"
          >
            <SlidersHorizontal :size="15" />按插件配置
          </button>
          <button
            type="button"
            role="tab"
            class="view-tab"
            :class="{ active: viewMode === 'matrix' }"
            :aria-selected="viewMode === 'matrix'"
            @click="viewMode = 'matrix'"
          >
            <Grid2x2 :size="15" />聊天生效矩阵
          </button>
        </div>
        <button
          type="button"
          class="button secondary"
          :disabled="busy"
          @click="loadAll"
        >
          <RefreshCw :size="16" />刷新
        </button>
      </div>
    </div>

    <p class="panel-description">
      先选择工作流，再配置每个插件的「默认策略」与「指定聊天覆盖」。指定聊天规则（含明确拒绝）优先覆盖默认策略；仅展示插件实际具备的风险分层。
    </p>

    <div v-if="!session.sensitiveActive" class="unlock-banner">
      <span class="unlock-text">
        <Lock :size="15" aria-hidden="true" />
        当前为只读浏览模式；点击修改权限前需先验证敏感操作密码。
      </span>
      <button
        type="button"
        class="button secondary tiny"
        @click="session.requestUnlock()"
      >
        立即解锁
      </button>
    </div>

    <DismissibleMessage v-if="notice" @close="notice = ''">{{
      notice
    }}</DismissibleMessage>
    <DismissibleMessage v-if="error" error @close="error = ''">{{
      error
    }}</DismissibleMessage>

    <!-- Workflow primary axis switcher (hidden when controlled by PermissionsView) -->
    <div v-if="!props.workflowId && workflows.length" class="workflow-bar">
      <span class="workflow-bar-label">目标工作流</span>
      <div class="workflow-pills" role="tablist" aria-label="选择工作流">
        <button
          v-for="wf in workflows"
          :key="wf.id"
          type="button"
          role="tab"
          class="workflow-pill"
          :class="{ active: wf.id === selectedWorkflowId }"
          :aria-selected="wf.id === selectedWorkflowId"
          @click="selectedWorkflowId = wf.id"
        >
          <span>{{ wf.name }}</span>
          <span v-if="wf.status !== 'active'" class="workflow-pill-state"
            >未启用</span
          >
        </button>
      </div>
    </div>

    <p v-if="!workflows.length && !busy" class="empty-cell">
      暂无工作流，请先创建工作流后再配置插件授权。
    </p>
    <p v-else-if="!plugins.length && !busy" class="empty-cell">
      暂无已安装插件，请先在「已安装插件」中导入插件。
    </p>

    <!-- VIEW 1: By-Plugin Master-Detail Workbench -->
    <div v-else-if="viewMode === 'by-plugin'" class="workbench">
      <aside class="plugin-rail" aria-label="插件列表">
        <button
          v-for="plugin in plugins"
          :key="plugin.id"
          type="button"
          class="rail-item"
          :class="{ active: plugin.id === selectedPluginId }"
          @click="selectedPluginId = plugin.id"
        >
          <span class="rail-item-top">
            <strong class="rail-name">{{
              shortPluginName(plugin.name)
            }}</strong>
            <span v-if="!plugin.enabled" class="mini-badge tone-danger"
              >停用</span
            >
            <span
              v-else
              class="mini-badge"
              :class="`tone-${effectiveSummary(findRule(plugin.id, 'all'), plugin.id).tone}`"
            >
              {{
                effectiveSummary(findRule(plugin.id, "all"), plugin.id).label
              }}
            </span>
          </span>
          <span class="rail-item-sub">
            <span>{{ tierSummaryText(plugin.id) }}</span>
            <span
              v-if="
                pluginRulesInWorkflow(plugin.id).filter(
                  (r) => r.chatScope === 'chat',
                ).length
              "
              class="override-count"
            >
              +{{
                pluginRulesInWorkflow(plugin.id).filter(
                  (r) => r.chatScope === "chat",
                ).length
              }}
              聊天覆盖
            </span>
          </span>
        </button>
      </aside>

      <div v-if="selectedPlugin" class="plugin-stage">
        <header class="stage-head">
          <div>
            <div class="stage-title-row">
              <ShieldCheck :size="18" aria-hidden="true" />
              <h3>{{ selectedPlugin.name }}</h3>
              <span v-if="!selectedPlugin.enabled" class="table-status danger"
                >插件已停用</span
              >
            </div>
            <p class="stage-sub">
              能力分布：{{ tierSummaryText(selectedPlugin.id) }}
              <template v-if="selectedPlugin.metadata?.description">
                · {{ selectedPlugin.metadata.description }}
              </template>
            </p>
          </div>
        </header>

        <!-- Default Rule Block -->
        <section class="scope-card">
          <div class="scope-card-head">
            <div>
              <h4>默认策略（全部聊天）</h4>
              <small>未单独配置覆盖规则的聊天均继承此默认权限。</small>
            </div>
            <button
              type="button"
              class="button secondary tiny"
              :disabled="Boolean(savingKey)"
              @click="openFineTune(selectedPlugin.id, 'all', null)"
            >
              <SlidersVertical :size="14" />单工具微调
            </button>
          </div>

          <div class="preset-row">
            <div class="preset-group" role="group" aria-label="默认权限级别">
              <button
                v-for="opt in presetOptionsFor(selectedPlugin.id, 'all')"
                :key="opt.key"
                type="button"
                class="preset-btn"
                :class="[
                  `tone-${opt.tone}`,
                  {
                    active:
                      ruleMatchesPreset(
                        selectedDefaultRule,
                        selectedPlugin.id,
                        'all',
                      ) === opt.key,
                  },
                ]"
                :disabled="Boolean(savingKey)"
                @click="applyPreset(selectedPlugin.id, 'all', null, opt.key)"
              >
                {{ opt.label }}
              </button>
            </div>
            <span
              v-if="
                ruleMatchesPreset(
                  selectedDefaultRule,
                  selectedPlugin.id,
                  'all',
                ) === 'custom'
              "
              class="mini-badge tone-write"
              >已自定义微调</span
            >
            <span
              v-if="savingKey === `${selectedPlugin.id}:all:all`"
              class="saving-hint"
              >保存中…</span
            >
          </div>
        </section>

        <!-- Chat Overrides Block -->
        <section class="scope-card">
          <div class="scope-card-head">
            <div>
              <h4>指定聊天覆盖</h4>
              <small
                >针对特定群聊或私聊单独提权、降权或明确拒绝（覆盖上方默认策略）。</small
              >
            </div>
          </div>

          <div v-if="availableChatsForOverride.length" class="add-override-bar">
            <select
              v-model="newOverrideChatId"
              class="inline-select"
              aria-label="选择要添加覆盖的聊天"
              :disabled="Boolean(savingKey)"
            >
              <option value="">选择群聊或私聊…</option>
              <optgroup
                v-if="availableMonitoredChats.length"
                label="已监听聊天"
              >
                <option
                  v-for="chat in availableMonitoredChats"
                  :key="chat.id"
                  :value="chat.id"
                >
                  {{ chatLabel(chat) }}
                </option>
              </optgroup>
              <optgroup v-if="availableOtherChats.length" label="其他聊天">
                <option
                  v-for="chat in availableOtherChats"
                  :key="chat.id"
                  :value="chat.id"
                >
                  {{ chatLabel(chat) }}（未监听）
                </option>
              </optgroup>
            </select>
            <select
              v-model="newOverridePreset"
              class="inline-select narrow"
              aria-label="初始覆盖权限级别"
              :disabled="Boolean(savingKey)"
            >
              <option
                v-for="opt in presetOptionsFor(selectedPlugin.id, 'chat')"
                :key="opt.key"
                :value="opt.key"
              >
                {{ opt.label }}
              </option>
            </select>
            <button
              type="button"
              class="button primary tiny"
              :disabled="!newOverrideChatId || Boolean(savingKey)"
              @click="addChatOverride"
            >
              <Plus :size="14" />添加覆盖
            </button>
          </div>

          <div v-if="selectedChatOverrides.length" class="override-rows">
            <div
              v-for="rule in selectedChatOverrides"
              :key="rule.id"
              class="override-row"
            >
              <div class="override-row-info">
                <strong>{{
                  chatNameById(rule.chatId, rule.chatDisplayName)
                }}</strong>
                <span
                  v-if="
                    ruleMatchesPreset(rule, selectedPlugin.id, 'chat') ===
                    'custom'
                  "
                  class="mini-badge tone-write"
                  >自定义微调</span
                >
              </div>
              <div class="override-row-controls">
                <div class="preset-group compact">
                  <button
                    v-for="opt in presetOptionsFor(selectedPlugin.id, 'chat')"
                    :key="opt.key"
                    type="button"
                    class="preset-btn"
                    :class="[
                      `tone-${opt.tone}`,
                      {
                        active:
                          ruleMatchesPreset(rule, selectedPlugin.id, 'chat') ===
                          opt.key,
                      },
                    ]"
                    :disabled="Boolean(savingKey)"
                    @click="
                      applyPreset(
                        selectedPlugin.id,
                        'chat',
                        rule.chatId,
                        opt.key,
                      )
                    "
                  >
                    {{ opt.label }}
                  </button>
                </div>
                <div class="override-row-actions">
                  <button
                    type="button"
                    class="button secondary tiny"
                    :disabled="Boolean(savingKey)"
                    title="单工具微调"
                    @click="
                      openFineTune(selectedPlugin.id, 'chat', rule.chatId)
                    "
                  >
                    微调
                  </button>
                  <button
                    type="button"
                    class="button danger-ghost tiny"
                    :disabled="Boolean(savingKey)"
                    title="删除覆盖并恢复继承默认策略"
                    @click="revertChatOverride(rule)"
                  >
                    <RotateCcw :size="13" />恢复继承
                  </button>
                </div>
              </div>
            </div>
          </div>

          <p class="inherit-footnote">
            <template v-if="inheritedMonitoredCount > 0">
              其余
              {{ inheritedMonitoredCount }} 个已监听聊天自动继承默认策略（{{
                effectiveSummary(selectedDefaultRule, selectedPlugin.id).label
              }}）。
            </template>
            <template v-else-if="!selectedChatOverrides.length">
              尚未添加指定聊天覆盖，所有聊天均按上方默认策略执行。
            </template>
          </p>
        </section>
      </div>
    </div>

    <!-- VIEW 2: Chat × Plugin Effective Matrix -->
    <div v-else class="matrix-view">
      <div class="matrix-toolbar">
        <span class="matrix-legend">
          <span class="tricolor-bar legend-bar" aria-hidden="true">
            <span class="flavor flavor-read">读</span>
            <span class="flavor flavor-write">写</span>
            <span class="flavor flavor-destructive">危</span>
          </span>
          <span class="matrix-tip">三色标识 = 已放行分层</span>
          <span class="legend-chip is-override">实框 = 指定聊天覆盖</span>
          <span class="legend-chip is-inherited">虚框 = 继承默认</span>
          <span class="matrix-tip">点击单元格直接修改</span>
        </span>
        <label class="matrix-toggle">
          <input v-model="showAllChatsInMatrix" type="checkbox" />
          <span>显示未监听聊天</span>
        </label>
      </div>

      <div class="matrix-scroll">
        <table class="matrix-table">
          <thead>
            <tr>
              <th class="sticky-col">聊天范围 \ 插件</th>
              <th v-for="plugin in plugins" :key="plugin.id">
                <div class="matrix-col-head">
                  <strong>{{ shortPluginName(plugin.name) }}</strong>
                  <small>{{
                    plugin.enabled ? tierSummaryText(plugin.id) : "插件已停用"
                  }}</small>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <!-- Default Row -->
            <tr class="matrix-default-row">
              <th class="sticky-col">
                <strong>全部聊天（默认）</strong>
                <small>未覆盖聊天继承此行</small>
              </th>
              <td v-for="plugin in plugins" :key="plugin.id">
                <button
                  type="button"
                  class="matrix-cell is-default"
                  :class="{
                    'is-empty': !matrixCellState(plugin.id, null).hasFlavors,
                  }"
                  :title="matrixCellState(plugin.id, null).tooltip"
                  @click="openFineTune(plugin.id, 'all', null)"
                >
                  <span
                    v-if="matrixCellState(plugin.id, null).hasFlavors"
                    class="tricolor-bar"
                  >
                    <span
                      v-if="matrixCellState(plugin.id, null).tricolor.read"
                      class="flavor flavor-read"
                      >读</span
                    >
                    <span
                      v-if="matrixCellState(plugin.id, null).tricolor.write"
                      class="flavor flavor-write"
                      >写</span
                    >
                    <span
                      v-if="
                        matrixCellState(plugin.id, null).tricolor.destructive
                      "
                      class="flavor flavor-destructive"
                      >危</span
                    >
                  </span>
                  <span v-else class="matrix-empty-label">{{
                    matrixCellState(plugin.id, null).summary.label
                  }}</span>
                  <small
                    v-if="matrixCellState(plugin.id, null).summary.hasCustom"
                    class="matrix-sub"
                    >微调</small
                  >
                </button>
              </td>
            </tr>

            <!-- Chat Rows -->
            <tr v-for="chat in matrixChats" :key="chat.id">
              <th class="sticky-col">
                <strong>{{ chatLabel(chat) }}</strong>
                <small>{{ chat.enabled ? "已监听" : "未监听" }}</small>
              </th>
              <td v-for="plugin in plugins" :key="plugin.id">
                <button
                  type="button"
                  class="matrix-cell"
                  :class="{
                    'is-override': matrixCellState(plugin.id, chat.id)
                      .isOverride,
                    'is-inherited': matrixCellState(plugin.id, chat.id)
                      .isInherited,
                    'is-deny':
                      matrixCellState(plugin.id, chat.id).summary.tone ===
                      'deny',
                    'is-empty': !matrixCellState(plugin.id, chat.id).hasFlavors,
                  }"
                  :title="matrixCellState(plugin.id, chat.id).tooltip"
                  @click="openFineTune(plugin.id, 'chat', chat.id)"
                >
                  <span
                    v-if="matrixCellState(plugin.id, chat.id).hasFlavors"
                    class="tricolor-bar"
                  >
                    <span
                      v-if="matrixCellState(plugin.id, chat.id).tricolor.read"
                      class="flavor flavor-read"
                      >读</span
                    >
                    <span
                      v-if="matrixCellState(plugin.id, chat.id).tricolor.write"
                      class="flavor flavor-write"
                      >写</span
                    >
                    <span
                      v-if="
                        matrixCellState(plugin.id, chat.id).tricolor.destructive
                      "
                      class="flavor flavor-destructive"
                      >危</span
                    >
                  </span>
                  <span
                    v-else
                    class="matrix-empty-label"
                    :class="{
                      'is-deny':
                        matrixCellState(plugin.id, chat.id).summary.tone ===
                        'deny',
                    }"
                    >{{
                      matrixCellState(plugin.id, chat.id).summary.label
                    }}</span
                  >
                  <small
                    v-if="matrixCellState(plugin.id, chat.id).isOverride"
                    class="matrix-sub is-override"
                  >
                    覆盖{{
                      matrixCellState(plugin.id, chat.id).summary.hasCustom
                        ? "·微调"
                        : ""
                    }}
                  </small>
                  <small
                    v-else-if="matrixCellState(plugin.id, chat.id).isInherited"
                    class="matrix-sub"
                  >
                    继承
                  </small>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Lightweight Fine-Tune / Matrix Cell Editor Dialog -->
    <AdminFormDialog
      v-if="fineTuneOpen && fineTuneForm"
      :sensitive-required="true"
      :title="`${shortPluginName(pluginMap.get(fineTuneForm.pluginId)?.name ?? '')} · ${
        fineTuneForm.chatScope === 'all'
          ? '默认策略（全部聊天）'
          : chatNameById(fineTuneForm.chatId)
      }`"
      :busy="fineTuneBusy"
      :draft="fineTuneForm"
      @close="fineTuneOpen = false"
    >
      <div class="finetune-editor">
        <div class="auth-switch-row">
          <div>
            <strong>{{
              fineTuneForm.chatScope === "chat"
                ? "允许该聊天调用此插件"
                : "启用默认授权"
            }}</strong>
            <small>
              {{
                fineTuneForm.chatScope === "chat"
                  ? "关闭后将作为「明确拒绝」覆盖规则生效，不会回退到默认策略。"
                  : "关闭后未单独覆盖的聊天将不可调用此插件。"
              }}
            </small>
          </div>
          <ToggleSwitch v-model="fineTuneForm.enabled" label="启用此策略" />
        </div>

        <fieldset v-if="fineTuneCounts.total > 0" class="tier-fieldset">
          <legend>行为分层授权（仅展示该插件具备的分层）</legend>
          <label v-if="fineTuneCounts.read > 0" class="tier-check">
            <input v-model="fineTuneForm.allowRead" type="checkbox" />
            <span class="mini-badge tone-read">只读（read）</span>
            <small>{{ fineTuneCounts.read }} 个工具</small>
          </label>
          <label v-if="fineTuneCounts.write > 0" class="tier-check">
            <input v-model="fineTuneForm.allowWrite" type="checkbox" />
            <span class="mini-badge tone-write">写入（write）</span>
            <small>{{ fineTuneCounts.write }} 个工具</small>
          </label>
          <label v-if="fineTuneCounts.destructive > 0" class="tier-check">
            <input v-model="fineTuneForm.allowDestructive" type="checkbox" />
            <span class="mini-badge tone-destructive">高危（destructive）</span>
            <small>{{ fineTuneCounts.destructive }} 个工具</small>
          </label>
        </fieldset>

        <div v-if="fineTuneTools.length" class="tool-override-panel">
          <div class="tool-override-head">
            <strong>单工具微调</strong>
            <small
              >预计放行 {{ fineTuneAllowedCount }} /
              {{ fineTuneTools.length }} 个工具</small
            >
          </div>
          <div class="override-list">
            <div
              v-for="tool in fineTuneTools"
              :key="tool.key"
              class="override-item"
            >
              <div class="override-meta">
                <strong>{{ tool.name }}</strong>
                <span class="mini-badge" :class="`tone-${tool.risk}`">{{
                  riskLabel[tool.risk]
                }}</span>
              </div>
              <select
                class="inline-select compact"
                :value="fineTuneToolMode(tool.key)"
                :aria-label="`${tool.name} 微调策略`"
                @change="
                  setFineTuneToolMode(
                    tool.key,
                    ($event.target as HTMLSelectElement).value,
                  )
                "
              >
                <option value="follow">
                  跟随分层（{{
                    fineTuneTierAllows(tool.risk) ? "允许" : "拒绝"
                  }}）
                </option>
                <option value="allow">额外放行</option>
                <option value="exclude">单独排除</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      <template #actions>
        <button
          v-if="fineTuneForm.hasExistingRule"
          type="button"
          class="button danger-ghost"
          :disabled="fineTuneBusy"
          @click="deleteFineTuneRule"
        >
          {{
            fineTuneForm.chatScope === "chat" ? "恢复继承默认" : "清除默认策略"
          }}
        </button>
        <button
          type="button"
          class="button primary"
          :disabled="fineTuneBusy"
          @click="saveFineTune"
        >
          {{ fineTuneBusy ? "正在保存…" : "保存策略" }}
        </button>
      </template>
    </AdminFormDialog>
  </section>
</template>

<style scoped>
.auth-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.view-switcher {
  display: inline-flex;
  padding: 3px;
  border-radius: 12px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
  gap: 2px;
}
.view-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  color: var(--bubblepilot-muted);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 9px;
  cursor: pointer;
}
.view-tab.active {
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  box-shadow: var(--bubblepilot-shadow-soft);
}
.unlock-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-2) var(--bubblepilot-space-3);
  margin-bottom: var(--bubblepilot-space-3);
  border-radius: 12px;
  border: 1px solid var(--bubblepilot-warning-line);
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
  font-size: var(--bubblepilot-text-sm);
}
.unlock-text {
  display: inline-flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.workflow-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-3) 0;
  margin-bottom: var(--bubblepilot-space-3);
  border-bottom: 1px solid var(--bubblepilot-line);
}
.workflow-bar-label {
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  color: var(--bubblepilot-muted);
}
.workflow-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.workflow-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  cursor: pointer;
}
.workflow-pill.active {
  border-color: var(--bubblepilot-accent);
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-accent);
}
.workflow-pill-state {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
  font-weight: 500;
}

/* Workbench: Left plugin rail + Right detail stage */
.workbench {
  display: grid;
  grid-template-columns: minmax(210px, 260px) minmax(0, 1fr);
  gap: var(--bubblepilot-space-4);
  align-items: start;
}
.plugin-rail {
  display: grid;
  gap: var(--bubblepilot-space-2);
}
.rail-item {
  width: 100%;
  text-align: left;
  border: 1px solid var(--bubblepilot-line);
  border-radius: 12px;
  background: var(--bubblepilot-surface);
  padding: 10px 12px;
  display: grid;
  gap: 4px;
  cursor: pointer;
  color: var(--bubblepilot-text);
  font: inherit;
}
.rail-item:hover {
  border-color: var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
}
.rail-item.active {
  border-color: var(--bubblepilot-accent);
  background: var(--bubblepilot-info-bg);
}
.rail-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
}
.rail-name {
  font-size: var(--bubblepilot-text-md);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.rail-item-sub {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.override-count {
  color: var(--bubblepilot-accent);
  font-weight: 600;
}
.plugin-stage {
  display: grid;
  gap: var(--bubblepilot-space-4);
  min-width: 0;
}
.stage-head {
  padding-bottom: var(--bubblepilot-space-2);
  border-bottom: 1px solid var(--bubblepilot-line);
}
.stage-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.stage-title-row h3 {
  margin: 0;
  font-size: var(--bubblepilot-text-lg);
}
.stage-sub {
  margin: 6px 0 0;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
  line-height: 1.5;
}
.scope-card {
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface);
  padding: var(--bubblepilot-space-4);
  display: grid;
  gap: var(--bubblepilot-space-3);
  min-width: 0;
}
.scope-card-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--bubblepilot-space-2);
}
.scope-card-head h4 {
  margin: 0 0 2px;
  font-size: var(--bubblepilot-text-md);
}
.scope-card-head small {
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
}
.preset-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.preset-group {
  display: inline-flex;
  flex-wrap: wrap;
  padding: 3px;
  border-radius: 11px;
  border: 1px solid var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface-subtle);
  gap: 3px;
}
.preset-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--bubblepilot-muted);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 8px;
  cursor: pointer;
}
.preset-group.compact .preset-btn {
  font-size: var(--bubblepilot-text-xs);
  padding: 5px 9px;
}
.preset-btn:hover:not(:disabled) {
  color: var(--bubblepilot-text);
}
.preset-btn.active.tone-neutral {
  background: var(--bubblepilot-surface);
  border-color: var(--bubblepilot-line-strong);
  color: var(--bubblepilot-text);
}
.preset-btn.active.tone-danger {
  background: var(--bubblepilot-danger-bg);
  border-color: var(--bubblepilot-danger-line);
  color: var(--bubblepilot-danger);
}
.preset-btn.active.tone-read {
  background: var(--bubblepilot-success-bg);
  border-color: var(--bubblepilot-success-line);
  color: var(--bubblepilot-success);
}
.preset-btn.active.tone-write {
  background: var(--bubblepilot-warning-bg);
  border-color: var(--bubblepilot-warning-line);
  color: var(--bubblepilot-warning);
}
.preset-btn.active.tone-destructive {
  background: var(--bubblepilot-danger-bg);
  border-color: var(--bubblepilot-danger-line);
  color: var(--bubblepilot-danger);
}
.saving-hint {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}

.add-override-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-2);
  border-radius: 12px;
  background: var(--bubblepilot-surface-subtle);
}
.inline-select {
  width: auto;
  min-width: 180px;
  flex: 1 1 200px;
  padding: 7px 10px;
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: 9px;
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font: inherit;
  font-size: var(--bubblepilot-text-sm);
}
.inline-select.narrow {
  flex: 0 1 150px;
  min-width: 120px;
}
.inline-select.compact {
  flex: 0 0 auto;
  min-width: 150px;
  padding: 5px 8px;
}
.override-rows {
  display: grid;
  gap: var(--bubblepilot-space-2);
}
.override-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--bubblepilot-line);
  background: var(--bubblepilot-surface-subtle);
}
.override-row-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  min-width: 0;
}
.override-row-info strong {
  font-size: var(--bubblepilot-text-md);
  overflow-wrap: anywhere;
}
.override-row-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.override-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.inherit-footnote {
  margin: 0;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}

/* Badges */
.mini-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  border: 1px solid var(--bubblepilot-neutral-line);
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-neutral);
  white-space: nowrap;
}
.mini-badge.tone-read {
  border-color: var(--bubblepilot-success-line);
  background: var(--bubblepilot-success-bg);
  color: var(--bubblepilot-success);
}
.mini-badge.tone-write {
  border-color: var(--bubblepilot-warning-line);
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
}
.mini-badge.tone-destructive,
.mini-badge.tone-danger,
.mini-badge.tone-deny {
  border-color: var(--bubblepilot-danger-line);
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
}

/* Matrix View */
.matrix-view {
  display: grid;
  gap: var(--bubblepilot-space-3);
}
.matrix-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.matrix-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.legend-chip {
  padding: 2px 8px;
  border-radius: 8px;
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
}
.legend-chip.is-override {
  border: 1px solid var(--bubblepilot-accent);
}
.legend-chip.is-inherited {
  border: 1px dashed var(--bubblepilot-line-strong);
  color: var(--bubblepilot-muted);
}
.matrix-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
  cursor: pointer;
}
.matrix-toggle input {
  width: auto;
}
.matrix-scroll {
  overflow-x: auto;
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface);
}
.matrix-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--bubblepilot-text-sm);
}
.matrix-table th,
.matrix-table td {
  padding: 10px;
  border-bottom: 1px solid var(--bubblepilot-line);
  text-align: left;
  vertical-align: middle;
}
.matrix-table thead th {
  background: var(--bubblepilot-surface-subtle);
  font-weight: 600;
}
.matrix-table .sticky-col {
  position: sticky;
  left: 0;
  background: var(--bubblepilot-surface);
  min-width: 170px;
  max-width: 220px;
  border-right: 1px solid var(--bubblepilot-line);
  z-index: 1;
}
.matrix-table thead .sticky-col,
.matrix-default-row .sticky-col {
  background: var(--bubblepilot-surface-subtle);
}
.matrix-table .sticky-col strong {
  display: block;
  overflow-wrap: anywhere;
}
.matrix-table .sticky-col small {
  display: block;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 400;
  color: var(--bubblepilot-muted);
}
.matrix-col-head {
  display: grid;
  gap: 2px;
  min-width: 108px;
}
.matrix-col-head small {
  font-size: var(--bubblepilot-text-xs);
  font-weight: 400;
  color: var(--bubblepilot-muted);
}
.matrix-default-row td {
  background: var(--bubblepilot-surface-subtle);
}
.matrix-cell {
  width: 100%;
  min-width: 104px;
  padding: 5px 6px;
  border-radius: 11px;
  border: 1px dashed var(--bubblepilot-line-strong);
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-muted);
  display: grid;
  justify-items: center;
  gap: 3px;
  text-align: center;
  font: inherit;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  cursor: pointer;
}
.matrix-cell:hover {
  border-color: var(--bubblepilot-accent);
}
.matrix-cell.is-default,
.matrix-cell.is-override {
  border-style: solid;
}
.matrix-cell.is-override {
  border-color: var(--bubblepilot-accent);
  box-shadow: var(--bubblepilot-shadow-soft);
}
.matrix-cell.is-inherited {
  opacity: 0.82;
}
.matrix-cell.is-deny {
  border-color: var(--bubblepilot-danger-line);
  background: var(--bubblepilot-danger-bg);
}

/* Neapolitan tricolor permission bar ("三色雪糕") */
.tricolor-bar {
  display: inline-flex;
  align-items: stretch;
  width: 100%;
  min-height: 22px;
  border-radius: 999px;
  overflow: hidden;
  border: 1px solid var(--bubblepilot-line-strong);
}
.tricolor-bar.legend-bar {
  width: auto;
  min-height: 20px;
}
.tricolor-bar.legend-bar .flavor {
  padding: 1px 8px;
}
.flavor {
  flex: 1 1 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 6px;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.02em;
}
.flavor + .flavor {
  border-left: 1px solid var(--bubblepilot-surface);
}
.flavor-read {
  background: var(--bubblepilot-success-bg);
  color: var(--bubblepilot-success);
}
.flavor-write {
  background: var(--bubblepilot-warning-bg);
  color: var(--bubblepilot-warning);
}
.flavor-destructive {
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
}
.matrix-empty-label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 22px;
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.matrix-empty-label.is-deny {
  color: var(--bubblepilot-danger);
}
.matrix-sub {
  font-size: var(--bubblepilot-text-xs);
  font-weight: 500;
  color: var(--bubblepilot-muted);
  line-height: 1.1;
}
.matrix-sub.is-override {
  color: var(--bubblepilot-accent);
  font-weight: 600;
}

/* Fine-tune Dialog */
.finetune-editor {
  display: grid;
  gap: var(--bubblepilot-space-4);
}
.auth-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-3);
  border: 1px solid var(--bubblepilot-line);
  border-radius: 12px;
  background: var(--bubblepilot-surface-subtle);
}
.auth-switch-row small {
  display: block;
  margin-top: var(--bubblepilot-space-1);
  color: var(--bubblepilot-muted);
  line-height: 1.5;
}
.tier-fieldset {
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: 12px;
  padding: var(--bubblepilot-space-3);
  margin: 0;
  display: grid;
  gap: var(--bubblepilot-space-2);
}
.tier-fieldset legend {
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
  padding: 0 var(--bubblepilot-space-2);
}
.tier-check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  cursor: pointer;
}
.tier-check input {
  width: auto;
}
.tier-check small {
  color: var(--bubblepilot-muted);
}
.tool-override-panel {
  border: 1px solid var(--bubblepilot-line);
  border-radius: 12px;
  padding: var(--bubblepilot-space-3);
  display: grid;
  gap: var(--bubblepilot-space-2);
}
.tool-override-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.tool-override-head small {
  color: var(--bubblepilot-muted);
}
.override-list {
  display: grid;
  gap: var(--bubblepilot-space-2);
}
.override-item {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-2);
  border-radius: 10px;
  background: var(--bubblepilot-surface-subtle);
}
.override-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
  min-width: 0;
}
.override-meta strong {
  font-size: var(--bubblepilot-text-sm);
  overflow-wrap: anywhere;
}

@media (max-width: 860px) {
  .workbench {
    grid-template-columns: 1fr;
  }
  .plugin-rail {
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  }
}
</style>
