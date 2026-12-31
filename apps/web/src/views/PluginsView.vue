<script setup lang="ts">
import CopyableId from "../components/CopyableId.vue";
import PluginSettingsPanel from "../components/PluginSettingsPanel.vue";
import ExtensionSidebar from "../components/ExtensionSidebar.vue";
import AdminDetailDialog from "../components/AdminDetailDialog.vue";
import { confirmAction } from "../services/confirm";
import { formatDateTime } from "../utils/format";
import { retainedApprovals } from "../utils/plugin-tool-approval";
import PluginPackageCard from "../components/PluginPackageCard.vue";
import type {
  PluginListItem,
  PluginPackageSummary,
} from "../utils/plugin-overview";
import ToggleSwitch from "../components/ToggleSwitch.vue";
import AdminFormDialog from "../components/AdminFormDialog.vue";
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  Boxes,
  CircleAlert,
  CircleCheck,
  History,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  UploadCloud,
} from "@lucide/vue";
import PluginToolPicker from "../components/PluginToolPicker.vue";
import DismissibleMessage from "../components/DismissibleMessage.vue";
import { pluginErrorMessage, canInspectPlugin } from "../utils/plugin-feedback";
import { apiRequest } from "../services/api";
import { apiUpload } from "../services/upload";
interface Connection {
  url: string;
  allowPrivate: boolean;
  auth: string;
  header: string;
  callTimeoutSeconds?: number;
  secret?: string;
  secretConfigured?: boolean;
}
interface Skill {
  contentHash: string;
  body?: string;
  id: string;
  name: string;
  description: string;
  file: string;
  references: string[];
}
type ToolRiskTier = "read" | "write" | "destructive";
interface Tool {
  server: string;
  hash: string;
  definition: { name: string; description: string };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  ordering?: "chat";
  riskTier?: ToolRiskTier;
  riskSource?: "meta" | "annotations" | "default";
}
interface MatchingInstance {
  id: string;
  name: string;
  packageName: string;
  displayName: string | null;
  instanceNote: string | null;
  version: number;
  packageVersion: string;
}
interface ExistingPackageSummary {
  packageName: string;
  activeHash: string;
  activeVersion: string;
  version: number;
  source: Record<string, unknown>;
  instanceCount: number;
}
interface PackageDetailView {
  packageName: string;
  activeHash: string;
  activeVersion: string;
  source: {
    type?: string;
    url?: string;
    ref?: string;
    directory?: string;
    sha?: string;
  };
  metadata: { description?: string; skills?: number; servers?: number };
  version: number;
  package: Package;
  versions: Array<{
    hash: string;
    packageVersion: string;
    createdAt: string;
  }>;
  instances: PluginListItem[];
}
interface Package {
  name: string;
  version: string;
  description: string;
  hash: string;
  skills: Skill[];
  servers: Array<{
    name: string;
    url: string;
    headers: Record<string, string>;
  }>;
  existingPackage?: ExistingPackageSummary | null;
  matchingInstances?: MatchingInstance[];
}
interface ToolSyncRecord {
  checkedAt: string;
  source: "scheduled" | "call";
  status: "unchanged" | "updated" | "review" | "failed";
  errorCode?: string;
  changes: Array<{ tool: string; kind: string; paths: string[] }>;
}
const syncStatus = {
  unchanged: "定义未变",
  updated: "已自动同步",
  review: "需要审核",
  failed: "检查失败，保留原配置",
};
interface Detail {
  toolSyncLastCheck?: string | null;
  toolSyncHistory?: ToolSyncRecord[];
  pendingReview?: string[];
  id: string;
  name: string;
  packageName?: string;
  displayName?: string | null;
  instanceNote?: string | null;
  packageActiveHash?: string;
  packageActiveVersion?: string;
  outdated?: boolean;
  latestPackageServers?: Array<{
    name: string;
    url: string;
    headers: Record<string, string>;
  }>;
  version: number;
  enabled: boolean;
  revision: string;
  package: Package;
  config: {
    autoSyncTools?: boolean;
    connections: Record<string, Connection>;
    tools: Tool[];
    disabledSkills: string[];
    disabledTools: string[];
    toolOrdering?: Record<string, "chat" | "none">;
    toolRiskOverrides?: Record<string, ToolRiskTier>;
  };
  references: Array<{ workflow_id: string; version: number }>;
  versions: Array<{ hash: string; package_version: string }>;
}
interface ImportTask {
  id: string;
  state: string;
  directories: string[];
  error_code?: string;
  source?: { url?: string; ref?: string; directory?: string; sha?: string };
}
const packages = ref<PluginPackageSummary[]>([]),
  items = ref<PluginListItem[]>([]),
  busy = ref(false),
  error = ref(""),
  notice = ref(""),
  budgetOpen = ref(false),
  showImport = ref(false),
  packageDetailModal = ref<PackageDetailView | null>(null),
  creatingFromPackage = ref<PackageDetailView | null>(null),
  url = ref(""),
  gitRef = ref(""),
  gitDirectory = ref(""),
  task = ref<ImportTask | null>(null),
  directory = ref(""),
  preview = ref<Package | null>(null),
  selected = ref<Detail | null>(null),
  connections = ref<Record<string, Connection>>({}),
  tools = ref<Tool[]>([]),
  approved = ref<string[]>([]),
  progress = ref(0),
  content = ref(""),
  disabledSkills = ref<string[]>([]),
  disabledTools = ref<string[]>([]),
  tested = ref(false);
const previous = ref<Detail | null>(null);
const installMode = ref<"package" | "create" | "upgrade">("create");
const targetPluginId = ref("");
const instanceName = ref("");
const instanceDisplayName = ref("");
const instanceNote = ref("");
const upgradeName = ref("");
const importSource = ref<"git" | "zip">("git");
const connectionChecked = ref(false);
const adoptLatestPackage = ref(false);
const autoSyncTools = ref(false);
const toolOrdering = ref<Record<string, "chat" | "none">>({});
const toolRiskOverrides = ref<Record<string, ToolRiskTier>>({});
const activePackage = computed(
  () =>
    preview.value ??
    creatingFromPackage.value?.package ??
    selected.value?.package,
);
const creating = computed(
  () =>
    !!creatingFromPackage.value ||
    (!!preview.value && installMode.value === "create"),
);
const packageUpgrade = computed(
  () => !!preview.value && installMode.value === "package",
);
const hasConnections = computed(
  () => Object.keys(connections.value).length > 0,
);
const identityChanged = computed(
  () =>
    selected.value &&
    (instanceName.value.trim() !== selected.value.name ||
      instanceDisplayName.value.trim() !== (selected.value.displayName ?? "") ||
      instanceNote.value.trim() !== (selected.value.instanceNote ?? "")),
);
const nameError = computed(() => {
  const name = instanceName.value.trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name))
    return "使用 1～64 位小写字母、数字、点、下划线或短横线，以字母或数字开头。";
  if (
    items.value.some(
      (item) => item.name === name && item.id !== selected.value?.id,
    )
  )
    return "该标识已被使用，请换一个。";
  return "";
});
const ready = computed(
  () =>
    tested.value &&
    (!creating.value || !nameError.value) &&
    (!preview.value ||
      installMode.value !== "upgrade" ||
      previous.value?.id === targetPluginId.value),
);
// Saving the identity or toggling the instance must not mark a connection draft as saved.
const configDraft = computed(() => ({
  connections: connections.value,
  approved: approved.value,
  disabledSkills: disabledSkills.value,
  disabledTools: disabledTools.value,
  autoSyncTools: autoSyncTools.value,
  toolOrdering: toolOrdering.value,
  toolRiskOverrides: toolRiskOverrides.value,
  adoptLatestPackage: adoptLatestPackage.value,
}));
const savedConfig = ref("");
const dialogDraft = computed(() =>
  selected.value
    ? {
        identityChanged: identityChanged.value,
        configChanged: JSON.stringify(configDraft.value) !== savedConfig.value,
      }
    : {
        ...configDraft.value,
        url: url.value,
        gitRef: gitRef.value,
        gitDirectory: gitDirectory.value,
        directory: directory.value,
        instanceName: instanceName.value,
        instanceDisplayName: instanceDisplayName.value,
        instanceNote: instanceNote.value,
      },
);
const submitText = computed(() => {
  if (busy.value) return "处理中…";
  if (creatingFromPackage.value) return "创建实例";
  if (selected.value)
    return adoptLatestPackage.value ? "保存并同步版本" : "保存配置与授权";
  if (packageUpgrade.value) return "升级插件包";
  return installMode.value === "upgrade" ? "升级所选实例" : "确认安装";
});
const route = useRoute();
const router = useRouter();
onMounted(() => {
  if (route.query.tab === "authorizations") {
    void router.replace({
      path: "/permissions",
      query: {
        tab: "plugins",
        ...(typeof route.query.workflowId === "string"
          ? { workflowId: route.query.workflowId }
          : {}),
      },
    });
    return;
  }
  void action(load);
});
/** Workflow id → name, so references show names instead of UUIDs. */
const workflowNames = ref<Record<string, string>>({});
const workflowReferences = computed(() => {
  const groups = new Map<string, number[]>();
  for (const reference of selected.value?.references ?? []) {
    const versions = groups.get(reference.workflow_id) ?? [];
    if (!versions.includes(reference.version)) versions.push(reference.version);
    groups.set(reference.workflow_id, versions);
  }
  return [...groups].map(([id, versions]) => ({
    id,
    versions: versions.sort((a, b) => b - a),
  }));
});
const changes = computed(() => {
  if (!preview.value || !previous.value) return [];
  const old = previous.value.package,
    next = preview.value;
  return [
    ...next.skills
      .filter((s) => !old.skills.some((o) => o.id === s.id))
      .map((s) => `新增 Skill：${s.name}`),
    ...old.skills
      .filter((s) => !next.skills.some((o) => o.id === s.id))
      .map((s) => `移除 Skill：${s.name}`),
    ...next.skills
      .filter((s) =>
        old.skills.some(
          (o) => o.id === s.id && o.contentHash !== s.contentHash,
        ),
      )
      .map((s) => `修改 Skill：${s.name}`),
    ...next.servers
      .filter(
        (s) => !old.servers.some((o) => o.name === s.name && o.url === s.url),
      )
      .map((s) => `新增／修改 MCP：${s.name} → ${s.url}`),
    ...old.servers
      .filter((s) => !next.servers.some((o) => o.name === s.name))
      .map((s) => `移除 MCP：${s.name}`),
    ...tools.value
      .filter(
        (t) =>
          !previous.value!.config.tools.some(
            (o) => o.server === t.server && o.hash === t.hash,
          ),
      )
      .map((t) => `新增／修改工具：${t.server}/${t.definition.name}`),
  ];
});
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});
async function load() {
  // Names are a convenience; references still render with ids if this fails.
  const [pkgList, workflows] = await Promise.all([
    apiRequest<PluginPackageSummary[]>("/api/v1/plugins/packages"),
    apiRequest<Array<{ id: string; name: string }>>("/api/v1/workflows").catch(
      () => null,
    ),
  ]);
  packages.value = pkgList;
  items.value = pkgList.flatMap((pkg) => pkg.instances);
  if (workflows) {
    workflowNames.value = Object.fromEntries(
      workflows.map((workflow) => [workflow.id, workflow.name]),
    );
  }
}
async function action(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await fn();
  } catch (e) {
    error.value = pluginErrorMessage(e);
  } finally {
    busy.value = false;
  }
}
function reset() {
  error.value = "";
  progress.value = 0;
  directory.value = "";
  showImport.value = true;
  upgradeName.value = "";
  importSource.value = "git";
  url.value = "";
  gitRef.value = "";
  gitDirectory.value = "";
  packageDetailModal.value = null;
  creatingFromPackage.value = null;
  task.value = null;
  preview.value = null;
  selected.value = null;
  connections.value = {};
  tools.value = [];
  approved.value = [];
  content.value = "";
  tested.value = false;
  autoSyncTools.value = false;
  toolOrdering.value = {};
  toolRiskOverrides.value = {};
  previous.value = null;
  installMode.value = "create";
  targetPluginId.value = "";
  instanceName.value = "";
  instanceDisplayName.value = "";
  instanceNote.value = "";
  adoptLatestPackage.value = false;
}
function openUpgradePackage(
  pkg: Pick<PluginPackageSummary, "source" | "packageName">,
) {
  reset();
  upgradeName.value = pkg.packageName;
  importSource.value = pkg.source?.type === "zip" ? "zip" : "git";
  url.value =
    pkg.source?.type === "git" && pkg.source.url ? pkg.source.url : "";
  gitRef.value =
    pkg.source?.type === "git" && pkg.source.ref ? pkg.source.ref : "";
  gitDirectory.value =
    pkg.source?.type === "git" && pkg.source.directory
      ? pkg.source.directory
      : "";
}
async function openAddInstance(packageName: string) {
  await action(async () => {
    const detail = await apiRequest<PackageDetailView>(
      `/api/v1/plugins/packages/${encodeURIComponent(packageName)}`,
    );
    reset();
    showImport.value = false;
    creatingFromPackage.value = detail;
    instanceName.value = suggestInstanceName(detail.packageName);
    setup(detail.package);
  });
}
async function openPackageDetail(packageName: string) {
  await action(async () => {
    const detail = await apiRequest<PackageDetailView>(
      `/api/v1/plugins/packages/${encodeURIComponent(packageName)}`,
    );
    showImport.value = false;
    preview.value = null;
    selected.value = null;
    creatingFromPackage.value = null;
    packageDetailModal.value = detail;
  });
}
function clearPreview() {
  preview.value = null;
  previous.value = null;
  connections.value = {};
  tools.value = [];
  approved.value = [];
  tested.value = false;
}
async function stage(file?: File) {
  await action(async () => {
    task.value = null;
    clearPreview();
    directory.value = "";
    progress.value = 0;
    task.value = file
      ? await apiUpload<ImportTask>(
          "/api/v1/plugins/imports",
          (() => {
            const f = new FormData();
            f.append("file", file);
            return f;
          })(),
          (p) => (progress.value = p),
        )
      : await apiRequest("/api/v1/plugins/imports", {
          method: "POST",
          body: JSON.stringify({
            url: url.value.trim(),
            ...(gitRef.value.trim() ? { ref: gitRef.value.trim() } : {}),
            ...(gitDirectory.value.trim()
              ? { directory: gitDirectory.value.trim() }
              : {}),
          }),
        });
    while (task.value!.state === "loading" && !disposed) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      task.value = await apiRequest<ImportTask>(
        `/api/v1/plugins/imports/${task.value!.id}`,
      );
    }
    if (disposed) return;
    if (task.value!.state === "failed")
      throw new Error(task.value!.error_code ?? "导入失败");
    directory.value = task.value!.directories[0] ?? "";
  });
}
function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) void stage(file);
}
function setup(pkg: Pick<Package, "servers">) {
  connectionChecked.value = false;
  connections.value = Object.fromEntries(
    pkg.servers.map((s) => [
      s.name,
      {
        url: s.url,
        allowPrivate: false,
        callTimeoutSeconds: 45,
        auth: Object.keys(s.headers).length
          ? Object.keys(s.headers)[0]?.toLowerCase() === "authorization"
            ? "bearer"
            : "header"
          : "none",
        header: Object.keys(s.headers)[0] ?? "X-Api-Key",
      },
    ]),
  );
  tested.value = !pkg.servers.length;
}
function suggestInstanceName(base: string) {
  const taken = new Set(items.value.map((p) => p.name));
  if (!taken.has(base)) return base;
  for (let i = 2; i <= taken.size + 1; i += 1) {
    const suffix = `-${i}`;
    const candidate = base.slice(0, 64 - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}
async function applyUpgradeTarget(pluginId: string) {
  if (!preview.value) return;
  previous.value = null;
  connections.value = {};
  tested.value = false;
  tools.value = [];
  approved.value = [];
  previous.value = pluginId
    ? await apiRequest<Detail>(`/api/v1/plugins/${pluginId}`)
    : null;
  setup(preview.value);
  for (const [name, c] of Object.entries(
    previous.value?.config.connections ?? {},
  ))
    if (connections.value[name])
      connections.value[name] = {
        url: c.url,
        allowPrivate: c.allowPrivate,
        auth: c.auth,
        header: c.header,
        callTimeoutSeconds: c.callTimeoutSeconds ?? 45,
        ...(c.secretConfigured ? { secretConfigured: true } : {}),
      };
  approved.value =
    previous.value && hasConnections.value
      ? previous.value.config.tools.map(
          (t) => `${t.server}/${t.definition.name}#${t.hash}`,
        )
      : [];
}
async function switchInstallMode(mode: "package" | "create" | "upgrade") {
  if (installMode.value === mode || busy.value) return;
  installMode.value = mode;
  if (!preview.value) return;
  if (mode === "package") {
    previous.value = null;
    connections.value = {};
    tools.value = [];
    approved.value = [];
    tested.value = true;
    return;
  }
  if (mode === "upgrade") {
    const first =
      targetPluginId.value || preview.value.matchingInstances?.[0]?.id || "";
    targetPluginId.value = first;
    await action(() => applyUpgradeTarget(first));
  } else {
    previous.value = null;
    if (
      !instanceName.value ||
      items.value.some((p) => p.name === instanceName.value)
    ) {
      instanceName.value = suggestInstanceName(preview.value.name);
    }
    setup(preview.value);
    tools.value = [];
    approved.value = [];
  }
}
async function inspect() {
  if (!canInspectPlugin(task.value, directory.value)) return;
  await action(async () => {
    preview.value = await apiRequest(
      `/api/v1/plugins/imports/${task.value!.id}/inspect`,
      { method: "POST", body: JSON.stringify({ directory: directory.value }) },
    );
    const pkg = preview.value!;
    if (upgradeName.value && pkg.name !== upgradeName.value) {
      preview.value = null;
      throw new Error(
        `所选目录包含「${pkg.name}」，请选择「${upgradeName.value}」的插件目录。`,
      );
    }
    installMode.value = pkg.existingPackage ? "package" : "create";
    targetPluginId.value = pkg.matchingInstances?.[0]?.id ?? "";
    instanceName.value = suggestInstanceName(pkg.name);
    instanceDisplayName.value = "";
    instanceNote.value = "";
    previous.value = null;
    tools.value = [];
    approved.value = [];
    setup(pkg.existingPackage ? { servers: [] } : pkg);
  });
}
function editInstance(detail: Detail) {
  selected.value = detail;
  preview.value = null;
  showImport.value = false;
  packageDetailModal.value = null;
  creatingFromPackage.value = null;
  previous.value = null;
  instanceName.value = detail.name;
  instanceDisplayName.value = detail.displayName ?? "";
  instanceNote.value = detail.instanceNote ?? "";
  loadConfiguration(detail);
}
function loadConfiguration(detail: Detail) {
  adoptLatestPackage.value = false;
  connectionChecked.value = false;
  connections.value = Object.fromEntries(
    Object.entries(detail.config.connections).map(([name, c]) => [
      name,
      { ...c, callTimeoutSeconds: c.callTimeoutSeconds ?? 45 },
    ]),
  );
  autoSyncTools.value = detail.config.autoSyncTools ?? false;
  tools.value = detail.config.tools;
  approved.value = tools.value.map(
    (t) => `${t.server}/${t.definition.name}#${t.hash}`,
  );
  disabledSkills.value = [...detail.config.disabledSkills];
  disabledTools.value = [...detail.config.disabledTools];
  toolOrdering.value = { ...(detail.config.toolOrdering ?? {}) };
  toolRiskOverrides.value = { ...(detail.config.toolRiskOverrides ?? {}) };
  tested.value = true;
  content.value = "";
  savedConfig.value = JSON.stringify(configDraft.value);
}
async function open(id: string) {
  await action(async () => {
    editInstance(await apiRequest<Detail>(`/api/v1/plugins/${id}`));
  });
}
function connectionPayload() {
  return Object.fromEntries(
    Object.entries(connections.value).map(([name, c]) => [
      name,
      {
        url: c.url,
        allowPrivate: c.allowPrivate,
        auth: c.auth,
        header: c.header,
        callTimeoutSeconds: c.callTimeoutSeconds ?? 45,
        ...(c.secret ? { secret: c.secret } : {}),
      },
    ]),
  );
}
async function test() {
  await action(async () => {
    tested.value = false;
    const approvedBefore = [...approved.value];
    tools.value = await apiRequest("/api/v1/plugins/connections/test", {
      method: "POST",
      body: JSON.stringify({
        connections: connectionPayload(),
        pluginId: selected.value?.id ?? previous.value?.id,
      }),
    });
    // Keys include the definition hash: unchanged tools stay approved, changed
    // or new tools need an explicit review. Never silently revoke everything.
    connectionChecked.value = true;
    approved.value = retainedApprovals(approvedBefore, tools.value);
    tested.value = true;
  });
}
async function install() {
  if (!ready.value) return;
  await action(async () => {
    if (installMode.value === "package" && preview.value) {
      const existingPkg = preview.value.existingPackage;
      if (
        existingPkg &&
        !(await confirmAction(
          `将把插件包「${preview.value.name}」升级至 v${preview.value.version}，并同步 ${existingPkg.instanceCount} 个实例中连接兼容的实例。缺少服务连接的实例将保留原版本。确认继续？`,
          { title: "升级插件包？", confirmText: "确认升级", danger: false },
        ))
      )
        return;
      const result = await apiRequest<{
        package: PackageDetailView;
        syncedInstances: Array<{
          id: string;
          name: string;
          displayName: string | null;
        }>;
        pendingInstances: Array<{
          id: string;
          name: string;
          displayName: string | null;
          missingServers: string[];
        }>;
      }>(`/api/v1/plugins/imports/${task.value!.id}/install-package`, {
        method: "POST",
        body: JSON.stringify({
          directory: directory.value,
          ...(existingPkg ? { expectedVersion: existingPkg.version } : {}),
        }),
      });
      showImport.value = false;
      preview.value = null;
      await load();
      const syncedNames = result.syncedInstances
        .map((i) => i.displayName || i.name)
        .join("、");
      const pendingNames = result.pendingInstances
        .map(
          (i) =>
            `${i.displayName || i.name}（缺少新服务：${i.missingServers.join("、")}）`,
        )
        .join("；");
      notice.value = `插件包「${result.package.packageName}」已更新至 v${result.package.activeVersion}${
        syncedNames ? `，已同步更新实例：${syncedNames}` : ""
      }${pendingNames ? `；以下实例需补配新 MCP 连接后切新版：${pendingNames}` : ""}。`;
      return;
    }
    const isUpgrade = installMode.value === "upgrade" && !!previous.value;
    if (
      isUpgrade &&
      !(await confirmAction(
        `将升级实例「${previous.value!.displayName || previous.value!.name}」并切换后续执行。请确认已检查 Skill、工具和服务地址变化。`,
      ))
    )
      return;
    const data = await apiRequest<Detail>(
      `/api/v1/plugins/imports/${task.value!.id}/install`,
      {
        method: "POST",
        body: JSON.stringify({
          directory: directory.value,
          connections: connectionPayload(),
          approved: approved.value,
          installMode: isUpgrade ? "upgrade" : "create",
          ...(isUpgrade
            ? {
                targetPluginId: previous.value!.id,
                expectedVersion: previous.value!.version,
              }
            : {
                instanceName: instanceName.value.trim() || preview.value!.name,
                displayName: instanceDisplayName.value.trim() || null,
                instanceNote: instanceNote.value.trim() || null,
              }),
        }),
      },
    );
    editInstance(data);
    await load();
    notice.value = isUpgrade
      ? `实例「${data.displayName || data.name}」已升级，后续执行将使用此版本。`
      : `新实例「${data.displayName || data.name}」已安装，后续执行将使用此版本。`;
  });
}
async function createInstanceFromActivePackage() {
  if (!creatingFromPackage.value || !ready.value) return;
  await action(async () => {
    const pkgName = creatingFromPackage.value!.packageName;
    const data = await apiRequest<Detail>(
      `/api/v1/plugins/packages/${encodeURIComponent(pkgName)}/instances`,
      {
        method: "POST",
        body: JSON.stringify({
          instanceName: instanceName.value.trim(),
          displayName: instanceDisplayName.value.trim() || null,
          instanceNote: instanceNote.value.trim() || null,
          connections: connectionPayload(),
          approved: approved.value,
        }),
      },
    );
    editInstance(data);
    await load();
    notice.value = `已基于插件包「${pkgName}」创建新实例「${data.displayName || data.name}」。`;
  });
}
async function rollbackPackageVersion({
  hash,
  packageVersion,
}: PackageDetailView["versions"][number]) {
  if (!packageDetailModal.value) return;
  const pkg = packageDetailModal.value;
  if (
    !(await confirmAction(
      `将把插件包「${pkg.packageName}」回退至 v${packageVersion}，并同步更新其下所有兼容实例。确认继续？`,
      { title: "回退插件包版本？", confirmText: "回退包版本", danger: false },
    ))
  )
    return;
  await action(async () => {
    const res = await apiRequest<{
      package: PackageDetailView;
      syncedInstances: Array<{ name: string; displayName: string | null }>;
      pendingInstances: Array<{ name: string; displayName: string | null }>;
    }>(
      `/api/v1/plugins/packages/${encodeURIComponent(pkg.packageName)}/rollback`,
      {
        method: "POST",
        body: JSON.stringify({ expectedVersion: pkg.version, hash }),
      },
    );
    packageDetailModal.value = res.package;
    await load();
    notice.value = `插件包「${pkg.packageName}」已回退至 v${res.package.activeVersion}，已同步 ${res.syncedInstances.length} 个实例。${res.pendingInstances.length ? "待补配连接：" + res.pendingInstances.map((i) => i.displayName || i.name).join("、") : ""}`;
  });
}
async function removePackage() {
  if (!packageDetailModal.value) return;
  const pkg = packageDetailModal.value;
  if (
    !(await confirmAction(
      `确认卸载插件包「${pkg.packageName}」？仅当包下无任何实例时允许卸载。`,
      { title: "卸载插件包？", confirmText: "卸载插件包", danger: true },
    ))
  )
    return;
  await action(async () => {
    await apiRequest(
      `/api/v1/plugins/packages/${encodeURIComponent(pkg.packageName)}`,
      {
        method: "DELETE",
        body: JSON.stringify({ expectedVersion: pkg.version }),
      },
    );
    packageDetailModal.value = null;
    await load();
    notice.value = `插件包「${pkg.packageName}」已卸载。`;
  });
}
function prepareAdoptLatestPackage() {
  if (!selected.value?.latestPackageServers) return;
  adoptLatestPackage.value = true;
  const current = connections.value;
  setup({ servers: selected.value.latestPackageServers });
  for (const name of Object.keys(connections.value)) {
    if (Object.hasOwn(current, name)) connections.value[name] = current[name]!;
  }
  if (!hasConnections.value) {
    tools.value = [];
    approved.value = [];
  }
}
async function saveInstanceIdentity() {
  if (!selected.value || nameError.value) return;
  await update({
    name: instanceName.value.trim(),
    displayName: instanceDisplayName.value.trim() || null,
    instanceNote: instanceNote.value.trim() || null,
  });
}
async function rollback(revision: string) {
  if (
    !(await confirmAction(
      "后续执行将改用该版本的 Skill 与工具定义，未保存的连接和授权修改将丢失。请在回退后核对工具授权。",
      { title: "回退到此版本？", confirmText: "回退版本", danger: false },
    ))
  )
    return;
  await update({ revision });
}
async function update(body: Record<string, unknown>) {
  await action(async () => {
    selected.value = await apiRequest(`/api/v1/plugins/${selected.value!.id}`, {
      method: "PUT",
      body: JSON.stringify({
        expectedVersion: selected.value!.version,
        ...body,
      }),
    });
    if ("revision" in body) loadConfiguration(selected.value!);
    await load();
    notice.value =
      "revision" in body
        ? "已回退到所选版本。"
        : "enabled" in body
          ? body.enabled
            ? "实例已启用。"
            : "实例已停用，引用它的工作流将无法调用其工具。"
          : "实例信息已保存。";
  });
}
async function save() {
  if (
    !approved.value.length &&
    (selected.value?.config.tools.length ?? 0) > 0 &&
    !(await confirmAction(
      "当前没有勾选任何工具，保存后将撤销此插件全部工具授权，使用它的工作流会失败。确认继续？",
    ))
  )
    return;
  await action(async () => {
    selected.value = await apiRequest(
      `/api/v1/plugins/${selected.value!.id}/config`,
      {
        method: "PUT",
        body: JSON.stringify({
          expectedVersion: selected.value!.version,
          connections: connectionPayload(),
          approved: approved.value,
          disabledSkills: disabledSkills.value,
          disabledTools: disabledTools.value,
          autoSyncTools: autoSyncTools.value,
          toolOrdering: toolOrdering.value,
          toolRiskOverrides: toolRiskOverrides.value,
          ...(adoptLatestPackage.value ? { adoptPackageRevision: true } : {}),
        }),
      },
    );
    loadConfiguration(selected.value!);
    await load();
    notice.value = "配置与工具授权已保存。";
  });
}
async function view(file: string) {
  await action(async () => {
    const r = await apiRequest<{ text: string }>(
      `/api/v1/plugins/${selected.value!.id}/content?file=${encodeURIComponent(file)}`,
    );
    if (!disposed) content.value = r.text;
  });
}
async function remove() {
  if (
    !(await confirmAction(
      `卸载实例「${selected.value!.displayName || selected.value!.name}」？插件包和其他实例将保留。有工作流引用时无法卸载。`,
    ))
  )
    return;
  await action(async () => {
    await apiRequest(`/api/v1/plugins/${selected.value!.id}`, {
      method: "DELETE",
      body: JSON.stringify({ expectedVersion: selected.value!.version }),
    });
    selected.value = null;
    await load();
    notice.value = "实例已卸载，插件包和历史文件仍保留。";
  });
}
</script>
<template>
  <main class="page-container split-admin-page reveal">
    <ExtensionSidebar
      note="执行类工具须由管理员明确授权；插件工具预算限制每次执行加载的工具目录大小。"
    />
    <div class="admin-workspace">
      <section id="plugins" class="admin-panel">
        <div class="panel-head">
          <div>
            <p class="card-kicker">插件</p>
            <h2>已安装插件</h2>
          </div>
          <div class="plugin-actions plugin-toolbar">
            <button
              class="button secondary"
              :disabled="busy"
              @click="action(load)"
            >
              <RefreshCw :size="16" />刷新</button
            ><button
              class="button secondary"
              type="button"
              @click="budgetOpen = true"
            >
              <SlidersHorizontal :size="16" />插件工具预算</button
            ><RouterLink
              class="button secondary authorization-shortcut"
              :to="{ path: '/permissions', query: { tab: 'plugins' } }"
            >
              <ShieldCheck :size="16" />外部插件授权</RouterLink
            ><button class="button primary" :disabled="busy" @click="reset">
              <Plus :size="16" />导入插件包
            </button>
          </div>
        </div>
        <p class="panel-description">
          插件包提供 Skill 和 MCP
          服务定义。每个实例独立配置连接、启停和工具权限，工作流与聊天权限在「外部插件授权」中设置。
        </p>
        <DismissibleMessage v-if="notice" @close="notice = ''">{{
          notice
        }}</DismissibleMessage>
        <DismissibleMessage v-if="error" error @close="error = ''">{{
          error
        }}</DismissibleMessage>
        <div class="plugin-status" role="status">
          <span v-if="busy">正在处理，请稍候…</span>
        </div>
        <div class="package-stack">
          <PluginPackageCard
            v-for="pkg in packages"
            :key="pkg.packageName"
            :pkg="pkg"
            :disabled="busy"
            @open-instance="open"
            @add-instance="openAddInstance"
            @upgrade-package="openUpgradePackage"
            @open-package="openPackageDetail"
          />
        </div>
        <p v-if="!packages.length && !busy" class="empty-cell">
          还没有安装插件包。选择「导入插件包」，从 Git 或 ZIP 安装第一个实例。
        </p>
      </section>
    </div>
    <AdminFormDialog
      v-if="
        showImport ||
        preview ||
        selected ||
        creatingFromPackage ||
        packageDetailModal
      "
      :key="
        selected?.id ??
        (creatingFromPackage ? 'create' : showImport ? 'import' : 'detail')
      "
      fixed-actions
      :sensitive-required="true"
      :title="
        creatingFromPackage
          ? '添加实例'
          : packageDetailModal
            ? '插件包详情'
            : showImport
              ? upgradeName
                ? '升级插件包'
                : '导入插件包'
              : '管理插件实例'
      "
      :busy="busy"
      :draft="dialogDraft"
      @close="
        showImport = false;
        preview = null;
        selected = null;
        creatingFromPackage = null;
        packageDetailModal = null;
        connections = {};
        previous = null;
        content = '';
      "
    >
      <div class="plugin-panel">
        <section v-if="showImport && !preview" class="block">
          <h3>
            {{
              upgradeName
                ? "选择 " + upgradeName + " 的新版本来源"
                : "选择插件包来源"
            }}
          </h3>
          <div class="segments" role="group" aria-label="插件包来源">
            <button
              v-for="source in ['git', 'zip'] as const"
              :key="source"
              type="button"
              :aria-pressed="source === importSource"
              @click="
                if (importSource !== source) {
                  importSource = source;
                  task = null;
                  progress = 0;
                }
              "
            >
              {{ source === "git" ? "Git 仓库" : "ZIP 文件" }}
            </button>
          </div>
          <template v-if="importSource === 'git'">
            <div class="action-line">
              <label
                >公开 HTTPS 仓库或插件目录链接
                <input
                  v-model="url"
                  type="url"
                  placeholder="https://github.com/example/repo/tree/main/plugins/demo"
                  @input="task = null"
                />
              </label>
              <button
                class="button secondary"
                :disabled="!url.trim()"
                @click="stage()"
              >
                读取插件包
              </button>
            </div>
            <details>
              <summary>指定分支和目录（可选）</summary>
              <div class="fields">
                <label
                  >分支、标签或提交<input
                    v-model="gitRef"
                    placeholder="自动识别，默认 HEAD"
                    @input="task = null"
                /></label>
                <label
                  >插件目录<input
                    v-model="gitDirectory"
                    placeholder="例如 plugins/firecrawl"
                    @input="task = null"
                /></label>
              </div>
            </details>
          </template>
          <template v-else>
            <label class="plugin-upload">
              <UploadCloud :size="26" aria-hidden="true" /><strong
                >选择 ZIP 插件包</strong
              >
              <small>仅打包插件目录，最大 10 MiB</small>
              <input
                class="plugin-file-input"
                type="file"
                accept=".zip"
                aria-label="选择 ZIP 插件包"
                @change="upload"
              />
            </label>
            <progress
              v-if="progress > 0 && busy"
              :value="progress"
              max="100"
              aria-label="上传进度"
            />
          </template>
          <p>读取和检查时不会运行包内代码。</p>
          <template v-if="task?.state === 'staged' && task.directories.length">
            <p v-if="task.source?.sha">
              已读取 {{ task.source.url }} · {{ task.source.directory }} ·
              <code>{{ task.source.sha.slice(0, 12) }}</code>
            </p>
            <div class="action-line">
              <label
                >选择插件目录<select v-model="directory">
                  <option
                    v-for="dir in task.directories"
                    :key="dir"
                    :value="dir"
                  >
                    {{ dir === "." ? "根目录" : dir }}
                  </option>
                </select></label
              >
              <button
                class="button primary"
                :disabled="!canInspectPlugin(task, directory)"
                @click="inspect"
              >
                检查兼容性
              </button>
            </div>
          </template>
        </section>
        <template v-if="packageDetailModal">
          <section class="block">
            <div class="section-head">
              <h3>
                <Boxes :size="18" />{{ packageDetailModal.packageName }} · v{{
                  packageDetailModal.activeVersion
                }}
              </h3>
              <div class="plugin-actions">
                <button
                  type="button"
                  class="button secondary tiny"
                  @click="openUpgradePackage(packageDetailModal)"
                >
                  <RefreshCw :size="14" />升级插件包
                </button>
                <button
                  type="button"
                  class="button primary tiny"
                  @click="openAddInstance(packageDetailModal.packageName)"
                >
                  <Plus :size="15" />添加实例
                </button>
              </div>
            </div>
            <p v-if="packageDetailModal.metadata.description">
              {{ packageDetailModal.metadata.description }}
            </p>
            <dl>
              <dt>来源</dt>
              <dd>
                {{
                  packageDetailModal.source.url ||
                  (packageDetailModal.source.type === "zip"
                    ? "本地 ZIP 文件"
                    : "未记录来源")
                }}
              </dd>
              <template v-if="packageDetailModal.source.directory"
                ><dt>目录</dt>
                <dd>{{ packageDetailModal.source.directory }}</dd></template
              >
              <template v-if="packageDetailModal.source.ref"
                ><dt>Git 引用</dt>
                <dd>{{ packageDetailModal.source.ref }}</dd></template
              >
              <template v-if="packageDetailModal.source.sha"
                ><dt>提交</dt>
                <dd>
                  <code>{{ packageDetailModal.source.sha }}</code>
                </dd></template
              >
            </dl>
          </section>
          <section class="block">
            <h3>
              <History :size="17" />版本历史 ·
              {{ packageDetailModal.versions.length }}
            </h3>
            <p>
              回退会同步所有连接兼容的实例。缺少服务连接的实例将保留原版本。
            </p>
            <ul class="versions">
              <li v-for="v in packageDetailModal.versions" :key="v.hash">
                <div>
                  <strong>v{{ v.packageVersion }}</strong>
                  <code :title="v.hash">{{ v.hash.slice(0, 8) }}</code>
                  <p>{{ formatDateTime(v.createdAt) }}</p>
                </div>
                <span
                  v-if="v.hash === packageDetailModal.activeHash"
                  class="success"
                  ><CircleCheck :size="15" />当前版本</span
                >
                <button
                  v-else
                  class="button secondary tiny"
                  @click="rollbackPackageVersion(v)"
                >
                  回退到此版本
                </button>
              </li>
            </ul>
          </section>
          <section class="block section-head">
            <p id="remove-package-help">
              {{
                packageDetailModal.instances.length
                  ? "包下还有 " +
                    packageDetailModal.instances.length +
                    " 个实例。请先进入各实例的配置页卸载实例，再卸载插件包。"
                  : "当前没有实例，卸载后需重新导入才能添加实例。"
              }}
            </p>
            <button
              type="button"
              class="button danger-ghost tiny"
              :disabled="!!packageDetailModal.instances.length"
              aria-describedby="remove-package-help"
              @click="removePackage"
            >
              卸载插件包
            </button>
          </section>
        </template>

        <template v-if="activePackage">
          <header class="section-head">
            <div>
              <h3>
                <Boxes :size="19" />{{
                  selected?.displayName || selected?.name || activePackage.name
                }}
                · v{{ activePackage.version }}
              </h3>
              <p v-if="selected">
                来源插件包 · {{ selected.packageName || activePackage.name }} ·
                {{ selected.enabled ? "已启用" : "已停用" }}
              </p>
              <p v-else-if="activePackage.description">
                {{ activePackage.description }}
              </p>
              <p v-if="!selected">
                {{ activePackage.skills.length }} 个 Skill ·
                {{ activePackage.servers.length }} 个 MCP 服务
              </p>
            </div>
            <button
              v-if="preview"
              class="button secondary tiny"
              @click="clearPreview"
            >
              重新选择来源
            </button>
          </header>
          <section v-if="preview?.existingPackage" class="block">
            <h3>
              已安装 v{{ preview.existingPackage.activeVersion }} ·
              {{ preview.existingPackage.instanceCount }} 个实例
            </h3>
            <div class="segments" role="group" aria-label="安装方式">
              <button
                type="button"
                :aria-pressed="installMode === 'package'"
                @click="switchInstallMode('package')"
              >
                升级插件包
              </button>
              <button
                type="button"
                :aria-pressed="installMode === 'create'"
                @click="switchInstallMode('create')"
              >
                作为新实例安装
              </button>
              <button
                v-if="preview.matchingInstances?.length"
                type="button"
                :aria-pressed="installMode === 'upgrade'"
                @click="switchInstallMode('upgrade')"
              >
                仅升级单个实例
              </button>
            </div>
            <div v-if="packageUpgrade" class="callout">
              <strong
                >同步全部兼容实例 · v{{
                  preview.existingPackage.activeVersion
                }}
                → v{{ preview.version }}</strong
              >
              <p>
                保留同名服务的连接、凭据和工具授权。缺少新服务连接的实例会保留原版本，待补配后再同步。
              </p>
              <ul v-if="preview.matchingInstances?.length" class="targets">
                <li v-for="inst in preview.matchingInstances" :key="inst.id">
                  {{ inst.displayName || inst.name }} · v{{
                    inst.packageVersion
                  }}
                </li>
              </ul>
              <p v-if="preview.servers.length">
                目标服务 · {{ preview.servers.map((s) => s.name).join("、") }}
              </p>
            </div>
            <template v-else-if="installMode === 'upgrade'">
              <label
                >选择要升级的实例<select
                  v-model="targetPluginId"
                  @change="action(() => applyUpgradeTarget(targetPluginId))"
                >
                  <option
                    v-for="inst in preview.matchingInstances"
                    :key="inst.id"
                    :value="inst.id"
                  >
                    {{
                      inst.displayName
                        ? inst.displayName + " (" + inst.name + ")"
                        : inst.name
                    }}
                    · v{{ inst.packageVersion }}
                  </option>
                </select></label
              >
              <button
                v-if="!previous && !busy"
                class="button secondary"
                @click="action(() => applyUpgradeTarget(targetPluginId))"
              >
                重新加载实例配置
              </button>
              <p>只更新所选实例，其他实例保留原版本。</p>
            </template>
            <p v-else>用导入的版本创建独立连接，已有实例保留原版本。</p>
          </section>
          <section
            v-if="selected?.outdated"
            class="callout warning"
            role="status"
          >
            <strong
              ><CircleAlert :size="16" />待同步 · v{{
                selected.package.version
              }}
              → v{{ selected.packageActiveVersion }}</strong
            >
            <p v-if="!adoptLatestPackage">
              加载插件包当前声明的 MCP
              服务，沿用已有的同名连接。保存配置后才会切换版本。
            </p>
            <p v-else>
              {{
                tested
                  ? "配置已就绪，核对授权后保存即可切换版本。"
                  : "已加载新服务配置。请补全连接，重新测试并核对工具授权。"
              }}
            </p>
            <button
              v-if="!adoptLatestPackage && selected.latestPackageServers"
              class="button secondary tiny"
              @click="prepareAdoptLatestPackage"
            >
              加载新服务配置
            </button>
          </section>
          <section v-if="creating || selected" class="block">
            <div class="section-head">
              <h3><span v-if="creating" class="step">1</span>实例信息</h3>
              <button
                v-if="selected"
                type="button"
                class="button secondary tiny"
                :disabled="!!nameError || !identityChanged"
                @click="saveInstanceIdentity"
              >
                保存实例信息
              </button>
            </div>
            <div class="fields">
              <label
                >实例标识（全站唯一）
                <input
                  v-model="instanceName"
                  maxlength="64"
                  spellcheck="false"
                  autocapitalize="none"
                  :aria-invalid="!!nameError"
                  placeholder="例如 moviepilot-guangzhou"
                />
                <small v-if="nameError" class="warning-text">{{
                  nameError
                }}</small>
                <small v-else>{{
                  selected
                    ? "修改标识会保留凭据、工具审批与能力授权。"
                    : "以小写字母或数字开头，可包含 . _ -"
                }}</small>
              </label>
              <label
                >展示名称（可选）<input
                  v-model="instanceDisplayName"
                  maxlength="80"
                  placeholder="例如 广州家里 MP"
                /><small>在实例列表和授权矩阵中显示。</small></label
              >
              <label class="full"
                >用途备注（可选）<input
                  v-model="instanceNote"
                  maxlength="200"
                  placeholder="例如 广州自用及家庭群"
                /><small>会随工具说明提供给模型，请勿填写凭据。</small></label
              >
            </div>
          </section>
          <section
            v-if="!packageUpgrade && (hasConnections || creating)"
            class="block"
          >
            <h3><span v-if="creating" class="step">2</span>MCP 连接</h3>
            <p v-if="!hasConnections">
              此包未声明 MCP 服务，无需测试连接或批准工具，可直接创建实例。
            </p>
            <div
              v-for="(c, name) in connections"
              :key="name"
              class="fields server"
              @input="tested = false"
              @change="tested = false"
            >
              <strong class="full">{{ name }}</strong>
              <label class="full"
                >服务地址<input v-model="c.url" type="url" spellcheck="false"
              /></label>
              <label class="check full"
                ><input
                  v-model="c.allowPrivate"
                  type="checkbox"
                />明确允许访问此目标的内网地址</label
              >
              <label
                >认证方式<select v-model="c.auth">
                  <option value="none">无需认证</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="header">API Key 请求头</option>
                </select></label
              >
              <label
                >工具调用超时（秒）<input
                  v-model.number="c.callTimeoutSeconds"
                  type="number"
                  min="5"
                  max="180"
                  step="1"
                /><small
                  >5～180 秒，默认 45 秒，受本轮剩余时间限制。</small
                ></label
              >
              <label v-if="c.auth === 'header'"
                >请求头<input v-model="c.header"
              /></label>
              <label v-if="c.auth !== 'none'"
                >凭据<input
                  v-model="c.secret"
                  type="password"
                  autocomplete="new-password"
                  :placeholder="
                    c.secretConfigured
                      ? '连接及认证未变时，留空保留'
                      : '填写服务凭据'
                  "
              /></label>
            </div>
          </section>
          <section v-if="hasConnections && !packageUpgrade" class="block">
            <div class="section-head">
              <h3>
                <span v-if="creating" class="step">3</span
                >{{ creating ? "测试并批准工具" : "连接测试与工具授权" }}
              </h3>
              <button class="button secondary" @click="test">
                测试连接并发现工具
              </button>
            </div>
            <p v-if="tested && connectionChecked" class="success" role="status">
              <CircleCheck :size="15" />连接测试通过，发现
              {{ tools.length }} 个工具。
            </p>
            <p
              v-else-if="!tested"
              id="plugin-test-required"
              class="warning-text"
            >
              请先测试连接，通过后才能{{
                creating ? "创建实例" : "保存"
              }}。测试只握手并发现工具。
            </p>
            <div v-if="selected" class="tool-sync-panel">
              <div class="section-head">
                <strong>自动同步已授权工具</strong>
                <ToggleSwitch
                  v-model="autoSyncTools"
                  label="自动同步已授权工具"
                  :disabled="busy"
                />
              </div>
              <p>
                保存后每小时及调用前检查，自动同步兼容变化并记录审计。不会新增授权或修改服务地址，工具删除及不兼容变化需人工复核。
              </p>
              <p v-if="selected.toolSyncLastCheck">
                最近检查 · {{ formatDateTime(selected.toolSyncLastCheck) }}
              </p>
              <p v-if="selected.pendingReview?.length" class="warning-text">
                待复核 ·
                {{
                  selected.pendingReview.join("、")
                }}。请重新发现工具，核对后保存授权。
              </p>
              <details v-if="selected.toolSyncHistory?.length">
                <summary>最近同步记录</summary>
                <article
                  v-for="record in selected.toolSyncHistory"
                  :key="record.checkedAt"
                  class="tool-sync-record"
                >
                  <strong>{{ syncStatus[record.status] }}</strong>
                  <small
                    >{{ formatDateTime(record.checkedAt) }} ·
                    {{
                      record.source === "scheduled" ? "定时检查" : "调用前检查"
                    }}</small
                  >
                  <p v-if="record.errorCode" class="diagnostic-code">
                    诊断：{{ record.errorCode }}
                  </p>
                  <ul v-if="record.changes.length">
                    <li v-for="change in record.changes" :key="change.tool">
                      {{ change.tool }} ·
                      {{ change.kind === "review" ? "待审核" : "兼容变化" }}
                      <code>{{ change.paths.join("、") }}</code>
                    </li>
                  </ul>
                </article>
              </details>
            </div>
            <PluginToolPicker
              v-if="tools.length"
              :key="selected?.id ?? previous?.id ?? activePackage.hash"
              v-model="approved"
              :ordering="selected ? toolOrdering : undefined"
              :risk-overrides="selected ? toolRiskOverrides : undefined"
              :tools="tools"
              :disabled="busy || !tested"
              @update:ordering="toolOrdering = $event"
              @update:risk-overrides="toolRiskOverrides = $event"
            />
            <p
              v-if="tested && tools.length && !approved.length"
              class="warning-text"
            >
              未批准任何工具，实例将无法调用这些工具。
            </p>
          </section>
          <section v-if="previous && preview" class="block">
            <h3>
              升级变更 · v{{ previous.package.version }} → v{{
                preview.version
              }}
            </h3>
            <ul v-if="changes.length">
              <li v-for="change in changes" :key="change">{{ change }}</li>
            </ul>
            <p v-else>未发现 Skill 或 MCP 地址变化，请核对工具定义。</p>
          </section>
          <details v-if="selected?.references.length" class="reference-panel">
            <summary>
              工作流引用 · {{ selected.references.length }} 个版本
            </summary>
            <div
              v-for="group in workflowReferences"
              :key="group.id"
              class="reference-group"
            >
              <RouterLink
                v-if="workflowNames[group.id]"
                class="reference-name"
                :to="`/automation/${group.id}`"
                >{{ workflowNames[group.id] }}</RouterLink
              >
              <span v-else class="reference-name"
                >已删除的工作流 <CopyableId :value="group.id"
              /></span>
              <div class="version-list">
                <span v-for="version in group.versions" :key="version"
                  >v{{ version }}</span
                >
              </div>
            </div>
          </details>
          <section
            v-if="activePackage.skills.length && !creatingFromPackage"
            class="block"
          >
            <h3>Skill · {{ activePackage.skills.length }}</h3>
            <article
              v-for="skill in activePackage.skills"
              :key="skill.id"
              class="skill-card"
            >
              <strong>{{ skill.name }}</strong>
              <p>{{ skill.description }}</p>
              <details v-if="skill.body">
                <summary>查看安装前指令</summary>
                <pre class="plugin-content">{{ skill.body }}</pre>
              </details>
              <div v-if="selected" class="plugin-actions">
                <label class="check"
                  ><input
                    v-model="disabledSkills"
                    type="checkbox"
                    :value="skill.id"
                  />停用</label
                >
                <button class="button secondary tiny" @click="view(skill.file)">
                  查看指令
                </button>
                <button
                  v-for="file in skill.references"
                  :key="file"
                  class="button secondary tiny"
                  @click="view(file)"
                >
                  {{ file }}
                </button>
              </div>
            </article>
            <pre v-if="content" class="plugin-content">{{ content }}</pre>
          </section>
          <section v-if="selected" class="block">
            <details>
              <summary>实例历史版本与回退</summary>
              <ul class="versions">
                <li v-for="v in selected.versions" :key="v.hash">
                  <strong>v{{ v.package_version }}</strong>
                  <span v-if="v.hash === selected.revision" class="success"
                    >当前版本</span
                  >
                  <button
                    v-else
                    class="button secondary tiny"
                    @click="rollback(v.hash)"
                  >
                    回退到此版本
                  </button>
                </li>
              </ul>
            </details>
            <div class="section-head">
              <button
                class="button secondary tiny"
                @click="update({ enabled: !selected.enabled })"
              >
                {{ selected.enabled ? "停用实例" : "启用实例" }}
              </button>
              <button class="button danger-ghost tiny" @click="remove">
                卸载实例
              </button>
            </div>
          </section>
        </template>
      </div>
      <template #actions>
        <button
          v-if="activePackage"
          class="button primary submit-action"
          :disabled="busy || !ready"
          :aria-describedby="
            !tested && hasConnections ? 'plugin-test-required' : undefined
          "
          @click="
            creatingFromPackage
              ? createInstanceFromActivePackage()
              : selected
                ? save()
                : install()
          "
        >
          {{ submitText }}
        </button>
      </template>
    </AdminFormDialog>
    <AdminDetailDialog
      v-if="budgetOpen"
      title="插件工具预算"
      size="md"
      @close="budgetOpen = false"
    >
      <PluginSettingsPanel embedded />
    </AdminDetailDialog>
  </main>
</template>
<style scoped>
.plugin-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-3);
}
.plugin-toolbar {
  gap: var(--bubblepilot-space-2);
  justify-content: flex-start;
  max-width: 100%;
}
.plugin-toolbar .button {
  font-size: var(--bubblepilot-text-md);
  padding-inline: var(--bubblepilot-space-3);
}
.plugin-toolbar .authorization-shortcut {
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 75%,
    var(--bubblepilot-text)
  );
  background: var(--bubblepilot-info-bg);
  border-color: var(--bubblepilot-info-line);
}
@media (max-width: 620px) {
  .plugin-toolbar {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .plugin-toolbar .button {
    padding-inline: var(--bubblepilot-space-1);
    font-size: var(--bubblepilot-text-sm);
  }
}
.package-stack,
.plugin-panel,
.block,
.fields,
.tool-sync-panel,
.callout,
.skill-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--bubblepilot-space-3);
  min-width: 0;
}
.package-stack {
  gap: var(--bubblepilot-space-4);
}
.plugin-panel {
  font-size: var(--bubblepilot-text-md);
  line-height: 1.5;
  overflow-wrap: anywhere;
  padding: var(--bubblepilot-space-1);
}
.block,
.reference-panel {
  padding: var(--bubblepilot-space-4);
  border: 1px solid var(--bubblepilot-line);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface);
}
.plugin-status,
.plugin-panel p,
dt,
code {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.plugin-panel p,
h3,
dl,
dd,
ul {
  margin: 0;
}
.plugin-panel :is(h3, .success, .check, .warning strong) {
  display: flex;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.plugin-panel svg {
  flex-shrink: 0;
}
.plugin-panel h3 {
  font-size: var(--bubblepilot-text-lg);
}
.plugin-panel .button {
  font-size: var(--bubblepilot-text-sm);
  white-space: normal;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.section-head,
.action-line,
.versions li {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-2);
}
.action-line {
  align-items: end;
}
.action-line label,
.section-head > p {
  flex: 1 1 240px;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
details[open] > summary {
  margin-bottom: var(--bubblepilot-space-3);
}
.fields {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.full {
  grid-column: 1/-1;
}
.step {
  display: grid;
  place-items: center;
  min-width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--bubblepilot-info-bg);
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 68%,
    var(--bubblepilot-text)
  );
  font-size: var(--bubblepilot-text-sm);
}
.segments {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: var(--bubblepilot-space-1);
  background: var(--bubblepilot-surface-subtle);
  padding: var(--bubblepilot-space-1);
  border-radius: var(--bubblepilot-radius-sm);
}
.segments button {
  cursor: pointer;
  padding: var(--bubblepilot-space-2);
  border-radius: 11px;
  background: transparent;
  border: 1px solid transparent;
  font-weight: 600;
  color: var(--bubblepilot-neutral);
}
.segments button[aria-pressed="true"] {
  border-color: var(--bubblepilot-info-line);
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 72%,
    var(--bubblepilot-text)
  );
  background: var(--bubblepilot-surface);
  box-shadow: 0 2px 5px var(--bubblepilot-line);
}
.segments button:hover:not(:disabled) {
  background: var(--bubblepilot-info-bg);
}
.segments button:focus-visible,
.plugin-upload:focus-within {
  box-shadow: var(--bubblepilot-focus-ring);
}
.plugin-upload {
  padding: var(--bubblepilot-space-5);
  border: 1px dashed var(--bubblepilot-accent);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-info-bg);
  position: relative;
  justify-items: center;
  cursor: pointer;
}
.plugin-panel .plugin-file-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.callout,
.tool-sync-panel,
dl {
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-3);
  border-radius: 12px;
  background: var(--bubblepilot-surface-subtle);
}
.callout {
  background: var(--bubblepilot-info-bg);
  justify-items: start;
}
.callout p {
  color: var(--bubblepilot-neutral);
}
.callout.warning {
  background: var(--bubblepilot-warning-bg);
}
.plugin-panel .warning-text,
.warning strong {
  color: var(--bubblepilot-warning);
}
.plugin-panel .success {
  color: color-mix(
    in srgb,
    var(--bubblepilot-success) 65%,
    var(--bubblepilot-text)
  );
  font-size: var(--bubblepilot-text-sm);
}
dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
}
code {
  font-family: var(--bubblepilot-font-mono);
}
.versions,
.targets {
  list-style: none;
  padding: 0;
}
.versions li {
  padding-block: var(--bubblepilot-space-2);
}
.versions li + li,
.server + .server,
.skill-card + .skill-card,
.tool-sync-record {
  border-top: 1px solid var(--bubblepilot-line);
  padding-top: var(--bubblepilot-space-3);
}
.plugin-panel .plugin-actions,
.targets,
.version-list {
  display: flex;
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: var(--bubblepilot-space-2);
}
.targets li,
.version-list span {
  padding: var(--bubblepilot-space-1) var(--bubblepilot-space-2);
  font-size: var(--bubblepilot-text-sm);
  background: var(--bubblepilot-surface);
  border-radius: 8px;
}
.version-list span {
  background: var(--bubblepilot-surface-subtle);
}
.reference-group,
.tool-sync-record {
  display: grid;
  gap: var(--bubblepilot-space-1);
  margin-top: var(--bubblepilot-space-2);
}
.reference-name {
  font-weight: 600;
}
.plugin-content {
  white-space: pre-wrap;
  max-height: 480px;
  overflow: auto;
  padding: var(--bubblepilot-space-4);
  background: var(--bubblepilot-surface-subtle);
  border-radius: 10px;
}
@media (max-width: 680px) {
  .fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .block,
  .reference-panel {
    padding: var(--bubblepilot-space-3);
  }
  .segments button {
    font-size: var(--bubblepilot-text-sm);
    padding-inline: var(--bubblepilot-space-1);
  }
  .plugin-panel input:not([type="checkbox"]),
  .plugin-panel select {
    font-size: var(--bubblepilot-text-lg);
  }
  .submit-action {
    font-size: var(--bubblepilot-text-md);
    padding-inline: var(--bubblepilot-space-3);
  }
}
@media (max-width: 460px) {
  .segments {
    grid-auto-flow: row;
  }
  .action-line .button {
    width: 100%;
  }
}
</style>
