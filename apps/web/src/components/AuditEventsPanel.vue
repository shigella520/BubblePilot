<script setup lang="ts">
import { ShieldCheck } from "@lucide/vue";

import CopyableId from "./CopyableId.vue";
import CursorPagination from "./CursorPagination.vue";
import LockedHint from "./LockedHint.vue";
import StatusBadge from "./StatusBadge.vue";
import { formatDateTime } from "../utils/format";
import { auditActionLabel, enumLabel } from "../utils/status-labels";

export interface AuditEventItem {
  id: string;
  actorType: string;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: string;
  correlationId: string;
  occurredAt: string;
}

defineProps<{
  sensitiveActive: boolean;
  audits: readonly AuditEventItem[];
  page: number;
  busy: boolean;
  hasPrevious: boolean;
  hasNext: boolean;
}>();

defineEmits<{
  previous: [];
  next: [];
}>();
</script>

<template>
  <section id="audit" class="admin-panel">
    <div class="panel-head">
      <div>
        <p class="card-kicker">审计</p>
        <h2>审计事件</h2>
      </div>
      <span class="state-badge">不含正文与 Secret</span>
    </div>
    <div v-if="!sensitiveActive" class="empty-panel sensitive-mask">
      <ShieldCheck :size="24" />
      <strong>审计事件已遮蔽</strong>
      <LockedHint reason="完成敏感操作授权后才能查看审计事件。" />
    </div>
    <div v-else class="table-shell">
      <table>
        <thead>
          <tr>
            <th>时间</th>
            <th>主体</th>
            <th>动作</th>
            <th>目标</th>
            <th>结果</th>
            <th>关联 ID</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!audits.length">
            <td colspan="6" class="empty-cell">暂无审计事件</td>
          </tr>
          <tr v-for="item in audits" :key="item.id">
            <td>{{ formatDateTime(item.occurredAt) }}</td>
            <td>{{ enumLabel("actorType", item.actorType) }}</td>
            <td :title="item.action">
              {{ auditActionLabel(item.action) }}
            </td>
            <td>
              {{ enumLabel("auditTarget", item.targetType)
              }}<span class="keyline">{{ item.targetId || "—" }}</span>
            </td>
            <td>
              <StatusBadge domain="auditOutcome" :status="item.outcome" />
            </td>
            <td><CopyableId :value="item.correlationId" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <CursorPagination
      v-if="sensitiveActive"
      :page="page"
      :item-count="audits.length"
      :busy="busy"
      :has-previous="hasPrevious"
      :has-next="hasNext"
      @previous="$emit('previous')"
      @next="$emit('next')"
    />
  </section>
</template>
