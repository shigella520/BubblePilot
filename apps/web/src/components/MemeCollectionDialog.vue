<script setup lang="ts">
import { X } from "@lucide/vue";
import { ref, watch } from "vue";

import ModalShell from "./ModalShell.vue";
import { apiRequest } from "../services/api";
import { confirmAction } from "../services/confirm";
import type { MemeCollection } from "../services/meme-batch";

const props = defineProps<{
  open: boolean;
  editing: MemeCollection | null;
  busy: boolean;
}>();

const emit = defineEmits<{
  close: [];
  saved: [];
  deleted: [collectionId: string];
  error: [message: string];
  "update:busy": [value: boolean];
}>();

const name = ref("");
const description = ref("");
const cover = ref("");

watch(
  () => [props.open, props.editing] as const,
  ([isOpen, item]) => {
    if (!isOpen) return;
    name.value = item?.name ?? "";
    description.value = item?.description ?? "";
    cover.value = item?.coverMemeId ?? "";
  },
  { immediate: true },
);

async function save() {
  if (props.busy) return;
  emit("update:busy", true);
  emit("error", "");
  try {
    const item = props.editing;
    await apiRequest("/api/v1/meme-collections" + (item ? "/" + item.id : ""), {
      method: item ? "PUT" : "POST",
      body: JSON.stringify({
        name: name.value,
        description: description.value,
        coverMemeId: cover.value || null,
        ...(item ? { expectedVersion: item.version } : {}),
      }),
    });
    emit("close");
    emit("saved");
  } catch (e) {
    emit("error", e instanceof Error ? e.message : "操作失败，请重试。");
  } finally {
    emit("update:busy", false);
  }
}

async function remove() {
  const item = props.editing;
  if (!item || props.busy) return;
  let fresh: MemeCollection | undefined;
  try {
    const result = await apiRequest<{ items: MemeCollection[] }>(
      "/api/v1/meme-collections",
    );
    fresh = result.items.find((c) => c.id === item.id);
  } catch (e) {
    emit("error", e instanceof Error ? e.message : "合集加载失败");
    return;
  }
  if (!fresh) {
    emit("error", "合集已不存在，请刷新。");
    return;
  }
  if (
    !(await confirmAction(
      `删除合集“${fresh.name}”？其中 ${fresh.count} 张表情将移入未分类，图片和启用状态不变。`,
    ))
  )
    return;

  emit("update:busy", true);
  emit("error", "");
  try {
    await apiRequest("/api/v1/meme-collections/" + item.id, {
      method: "DELETE",
      body: JSON.stringify({ expectedVersion: item.version }),
    });
    emit("close");
    emit("deleted", item.id);
  } catch (e) {
    emit("error", e instanceof Error ? e.message : "操作失败，请重试。");
  } finally {
    emit("update:busy", false);
  }
}
</script>

<template>
  <ModalShell
    v-if="open"
    labelledby="collection-title"
    @close="!busy && emit('close')"
  >
    <section class="meme-dialog">
      <header class="meme-dialog-heading">
        <div>
          <h2 id="collection-title">
            {{ editing ? "管理合集" : "新建合集" }}
          </h2>
          <p>按系列整理表情，标签继续用于情绪和场景检索。</p>
        </div>
        <button
          class="meme-close"
          aria-label="关闭合集弹窗"
          :disabled="busy"
          @click="emit('close')"
        >
          <X :size="20" />
        </button>
      </header>
      <form @submit.prevent="save">
        <label
          >合集名称<input
            v-model="name"
            required
            maxlength="120"
            :disabled="busy"
            placeholder="例如：什么猫" /></label
        ><label
          >说明<textarea
            v-model="description"
            maxlength="2000"
            :disabled="busy"
            placeholder="简短说明这个系列的特点"
          /></label
        ><label v-if="editing"
          >封面<select v-model="cover" :disabled="busy">
            <option value="">自动使用最早加入的表情</option>
            <option v-if="editing.coverMemeId" :value="editing.coverMemeId">
              保留指定封面
            </option>
          </select></label
        >
        <p class="meme-summary-hint">
          可在合集内任一表情的编辑弹窗中将其设为封面。
        </p>
        <footer class="meme-dialog-actions">
          <button
            v-if="editing"
            type="button"
            class="button danger-ghost meme-delete"
            :disabled="busy"
            @click="remove"
          >
            删除合集</button
          ><button
            type="button"
            class="button secondary"
            :disabled="busy"
            @click="emit('close')"
          >
            取消</button
          ><button class="button primary" :disabled="busy">
            {{ busy ? "保存中…" : "保存" }}
          </button>
        </footer>
      </form>
    </section>
  </ModalShell>
</template>

<style scoped>
.meme-dialog {
  background: var(--bubblepilot-surface, #fff);
  color: var(--bubblepilot-text, #222);
  border-radius: 18px;
  padding: 24px;
  width: 600px;
  max-width: 100%;
  max-height: 90vh;
  overflow: auto;
}
.meme-dialog label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 12px 0;
}
.meme-dialog input:not([type="checkbox"]),
.meme-dialog textarea {
  width: 100%;
  box-sizing: border-box;
}
.meme-dialog textarea {
  line-height: 1.65;
  resize: vertical;
}
.meme-dialog-heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 22px;
}
.meme-dialog-heading h2 {
  margin: 0 0 8px;
}
.meme-dialog-heading p,
.meme-summary-hint {
  color: #6b7280;
  font-size: 13px;
  line-height: 1.6;
  margin: 0;
}
.meme-close {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  border: 1px solid #e5e7eb;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.meme-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
  padding-top: 18px;
  border-top: 1px solid #e5e7eb;
  flex-wrap: wrap;
}
.meme-dialog-actions .meme-delete {
  margin-right: auto;
}
.meme-dialog button:focus-visible {
  outline: 2px solid var(--bubblepilot-accent);
  outline-offset: 3px;
}
@media (max-width: 600px) {
  .meme-dialog {
    padding: 20px;
  }
}
</style>
