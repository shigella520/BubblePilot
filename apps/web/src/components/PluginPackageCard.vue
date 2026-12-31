<script setup lang="ts">
import {
  Boxes,
  ChevronRight,
  CircleAlert,
  Plus,
  RefreshCw,
  Workflow,
  Wrench,
  BookOpen,
} from "@lucide/vue";
import {
  pluginDisplayTitle,
  type PluginListItem,
  type PluginPackageSummary,
} from "../utils/plugin-overview";

defineProps<{
  pkg: PluginPackageSummary;
  disabled?: boolean;
}>();

defineEmits<{
  "open-instance": [id: string];
  "add-instance": [packageName: string];
  "upgrade-package": [pkg: PluginPackageSummary];
  "open-package": [packageName: string];
}>();

function alerts(item: PluginListItem, version: string) {
  const count = new Set(item.pending_review ?? []).size;
  return [
    item.outdated && `待同步 v${item.package_version} → v${version}`,
    count && `${count} 个工具待复核`,
    item.summary?.lastSyncStatus === "failed" && "最近同步失败",
  ]
    .filter(Boolean)
    .join(" · ");
}
</script>

<template>
  <article class="package-card">
    <header class="package-head">
      <span class="package-icon"><Boxes :size="22" aria-hidden="true" /></span>
      <div>
        <div class="name-line">
          <h3>{{ pkg.packageName }}</h3>
          <span class="package-version">v{{ pkg.activeVersion }}</span>
        </div>
        <div class="package-meta">
          <span v-if="pkg.source?.type === 'git'">Git</span>
          <span v-else-if="pkg.source?.type === 'zip'">ZIP</span>
          <span v-if="pkg.metadata.skills != null"
            >{{ pkg.metadata.skills }} 个 Skill</span
          >
          <span v-if="pkg.metadata.servers != null"
            >{{ pkg.metadata.servers }} 个 MCP 服务</span
          >
          <span>{{ pkg.instances.length }} 个实例</span>
        </div>
      </div>
      <p v-if="pkg.metadata.description" :title="pkg.metadata.description">
        {{ pkg.metadata.description }}
      </p>
      <div class="package-actions">
        <button
          v-if="pkg.instances.length"
          type="button"
          class="button tiny add"
          :disabled="disabled"
          @click="$emit('add-instance', pkg.packageName)"
        >
          <Plus :size="15" aria-hidden="true" />添加实例
        </button>
        <button
          type="button"
          class="button tiny"
          :disabled="disabled"
          @click="$emit('upgrade-package', pkg)"
        >
          <RefreshCw :size="13" aria-hidden="true" />升级插件包
        </button>
        <button
          type="button"
          class="button tiny details"
          :disabled="disabled"
          @click="$emit('open-package', pkg.packageName)"
        >
          包详情
        </button>
      </div>
    </header>

    <button
      v-for="inst in pkg.instances"
      :key="inst.id"
      type="button"
      class="instance-row"
      :disabled="disabled"
      @click="$emit('open-instance', inst.id)"
    >
      <span class="instance-main">
        <span class="name-line">
          <strong>{{ pluginDisplayTitle(inst) }}</strong>
          <span class="instance-status" :class="{ enabled: inst.enabled }">{{
            inst.enabled ? "已启用" : "已停用"
          }}</span>
          <code v-if="pluginDisplayTitle(inst) !== inst.name">{{
            inst.name
          }}</code>
        </span>
        <span v-if="inst.instance_note">{{ inst.instance_note }}</span>
        <span v-if="alerts(inst, pkg.activeVersion)" class="instance-alert">
          <CircleAlert :size="14" aria-hidden="true" />
          {{ alerts(inst, pkg.activeVersion) }}
        </span>
      </span>
      <span v-if="inst.summary" class="instance-stats">
        <span title="已开启 / 已批准的工具"
          ><Wrench :size="14" aria-hidden="true" />工具
          {{ inst.summary.toolsEnabled }}/{{ inst.summary.toolsApproved }}</span
        >
        <span title="已开启 / 全部 Skill"
          ><BookOpen :size="14" aria-hidden="true" />Skill
          {{ inst.summary.skillsEnabled }}/{{ inst.summary.skillsTotal }}</span
        >
        <span title="引用此实例的启用工作流"
          ><Workflow :size="14" aria-hidden="true" />工作流
          {{ inst.summary.activeWorkflows }}</span
        >
      </span>
      <span v-else class="instance-stats">暂无统计</span>
      <span class="instance-open"
        >配置<ChevronRight :size="16" aria-hidden="true"
      /></span>
    </button>
    <div v-if="!pkg.instances.length" class="instance-empty">
      <div>
        <strong>尚未添加实例</strong>
        <p>使用当前包创建第一个实例，单独配置连接和工具权限。</p>
      </div>
      <button
        type="button"
        class="button tiny add"
        :disabled="disabled"
        @click="$emit('add-instance', pkg.packageName)"
      >
        <Plus :size="15" aria-hidden="true" />添加实例
      </button>
    </div>
  </article>
</template>

<style scoped>
.package-card {
  container-type: inline-size;
  min-width: 0;
  border: 1px solid var(--bubblepilot-line-strong);
  border-radius: var(--bubblepilot-radius-md);
  background: var(--bubblepilot-surface);
  color: var(--bubblepilot-text);
  font-size: var(--bubblepilot-text-md);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.package-head,
.instance-row,
.instance-empty {
  display: grid;
  align-items: center;
  gap: var(--bubblepilot-space-1) var(--bubblepilot-space-3);
  padding: var(--bubblepilot-space-4);
}
.package-head {
  grid-template-columns: auto minmax(0, 1fr) auto;
  border-radius: inherit;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  background: var(--bubblepilot-surface-subtle);
}
.package-icon {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-accent);
}
.name-line,
.package-actions,
.package-meta,
.instance-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bubblepilot-space-1) var(--bubblepilot-space-2);
}
h3 {
  margin: 0;
  font-size: var(--bubblepilot-text-lg);
}
.package-version,
.instance-status {
  padding: 2px var(--bubblepilot-space-2);
  border-radius: 999px;
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-neutral);
}
.package-version,
.button.add {
  background: var(--bubblepilot-info-bg);
  color: color-mix(
    in srgb,
    var(--bubblepilot-accent) 68%,
    var(--bubblepilot-text)
  );
}
.package-meta,
p,
.instance-stats,
.instance-main,
.instance-open {
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-muted);
}
.package-meta {
  column-gap: var(--bubblepilot-space-3);
}
p {
  margin: 0;
}
.package-head p {
  grid-column: 2/-1;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.package-actions {
  grid-column: 3;
  grid-row: 1;
}
.button.tiny {
  gap: var(--bubblepilot-space-1);
  font-size: var(--bubblepilot-text-sm);
  font-weight: 600;
}
.button.add {
  border-color: var(--bubblepilot-info-line);
}
.button.details {
  border-color: transparent;
  background: transparent;
  padding-inline: var(--bubblepilot-space-1);
  color: var(--bubblepilot-neutral);
}
.button.details:hover,
.instance-row:hover .instance-open {
  color: var(--bubblepilot-accent);
}
.instance-row,
.instance-empty {
  border-top: 1px solid var(--bubblepilot-line);
}
.instance-empty {
  grid-template-columns: 1fr auto;
}
.instance-row {
  grid-template-columns: minmax(0, 1fr) auto auto;
  width: 100%;
  text-align: left;
  color: inherit;
  background: transparent;
  cursor: pointer;
}
.instance-row:last-child {
  border-radius: 0 0 var(--bubblepilot-radius-md) var(--bubblepilot-radius-md);
}
.instance-row:hover:not(:disabled) {
  background: var(--bubblepilot-info-bg);
}
.instance-row:focus-visible {
  outline: 2px solid var(--bubblepilot-accent);
  outline-offset: -2px;
}
.instance-main {
  display: grid;
  gap: var(--bubblepilot-space-1);
}
.instance-main strong {
  font-size: var(--bubblepilot-text-md);
  color: var(--bubblepilot-text);
}
code {
  font-family: var(--bubblepilot-font-mono);
}
.instance-status.enabled {
  background: var(--bubblepilot-success-bg);
  color: color-mix(
    in srgb,
    var(--bubblepilot-success) 64%,
    var(--bubblepilot-text)
  );
}
.instance-stats {
  column-gap: var(--bubblepilot-space-4);
  font-variant-numeric: tabular-nums;
}
.instance-stats span,
.instance-open,
.instance-alert {
  display: inline-flex;
  align-items: center;
  gap: var(--bubblepilot-space-1);
}
.instance-alert {
  color: var(--bubblepilot-warning);
}
svg {
  flex-shrink: 0;
}
@container (max-width: 680px) {
  .package-head,
  .instance-row,
  .instance-empty {
    padding: var(--bubblepilot-space-3);
    gap: var(--bubblepilot-space-2);
  }
  .package-head {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .package-head p,
  .package-actions,
  .instance-stats {
    grid-column: 1/-1;
    grid-row: auto;
  }
  .package-actions {
    gap: var(--bubblepilot-space-1);
  }
  .button.tiny {
    min-height: 38px;
    padding-inline: var(--bubblepilot-space-2);
  }
  .instance-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .instance-open {
    grid-area: 1/2;
  }
  .instance-stats {
    column-gap: var(--bubblepilot-space-2);
  }
}
@container (max-width: 300px) {
  .package-actions .button {
    padding-inline: var(--bubblepilot-space-1);
  }
  .package-icon {
    width: 34px;
    height: 34px;
  }
  .package-meta {
    column-gap: var(--bubblepilot-space-2);
  }
  .instance-stats svg,
  .package-actions .button:not(.add) svg {
    display: none;
  }
  .instance-empty {
    grid-template-columns: 1fr;
    justify-items: start;
  }
}
</style>
