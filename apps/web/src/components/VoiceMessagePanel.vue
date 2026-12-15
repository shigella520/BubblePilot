<script setup lang="ts">
import {
  AudioLines,
  Download,
  LoaderCircle,
  Pause,
  Play,
  RotateCw,
} from "@lucide/vue";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  watch,
  type ComponentPublicInstance,
} from "vue";

import { apiBlob, errorMessage } from "../services/api";
import { formatBytes, formatDateTime } from "../utils/format";
import {
  buildVoiceEntries,
  type VoiceAttachmentCandidate,
  type VoiceMessageEntry,
  type VoiceTranscriptView,
} from "../utils/voice-message";

const props = defineProps<{
  messageId: string;
  attachments?: readonly VoiceAttachmentCandidate[];
  transcripts?: readonly VoiceTranscriptView[];
  sensitiveActive: boolean;
  compact?: boolean;
}>();

interface AudioSlotState {
  loading: boolean;
  url: string | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  mimeType: string;
  error: string;
  playbackUnsupported: boolean;
}

const slots = reactive<Record<number, AudioSlotState>>({});
const controllers = new Map<number, AbortController>();
const audioElements = new Map<number, HTMLAudioElement>();

const entries = computed(() =>
  buildVoiceEntries(props.attachments, props.transcripts),
);

function slotFor(index: number): AudioSlotState {
  if (!slots[index]) {
    slots[index] = {
      loading: false,
      url: null,
      playing: false,
      currentTime: 0,
      duration: 0,
      mimeType: "",
      error: "",
      playbackUnsupported: false,
    };
  }
  return slots[index];
}

function setAudioRef(
  index: number,
  el: Element | ComponentPublicInstance | null,
) {
  if (el instanceof HTMLAudioElement) {
    audioElements.set(index, el);
  } else {
    audioElements.delete(index);
  }
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const rounded = Math.floor(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function pauseOthers(activeIndex: number) {
  for (const [index, el] of audioElements.entries()) {
    if (index !== activeIndex && !el.paused) {
      el.pause();
    }
  }
}

function revokeAll() {
  for (const el of audioElements.values()) {
    el.pause();
  }
  audioElements.clear();
  for (const controller of controllers.values()) {
    controller.abort();
  }
  controllers.clear();
  for (const key of Object.keys(slots)) {
    const index = Number(key);
    const state = slots[index];
    if (state?.url) URL.revokeObjectURL(state.url);
    delete slots[index];
  }
}

async function startPlayback(index: number) {
  await nextTick();
  const el = audioElements.get(index);
  if (!el) return;
  pauseOthers(index);
  try {
    await el.play();
  } catch (cause) {
    // Mobile Safari may reject autoplay after an async fetch; leave loaded so one tap plays.
    if (cause instanceof DOMException && cause.name === "NotAllowedError") {
      slotFor(index).playing = false;
    }
  }
}

async function loadAudio(entry: VoiceMessageEntry) {
  if (!props.sensitiveActive || !entry.playable) return;
  const state = slotFor(entry.attachmentIndex);
  if (state.loading) return;
  const existingEl = audioElements.get(entry.attachmentIndex);
  if (existingEl && !existingEl.paused) existingEl.pause();
  controllers.get(entry.attachmentIndex)?.abort();
  if (state.url) {
    URL.revokeObjectURL(state.url);
    state.url = null;
  }
  const controller = new AbortController();
  controllers.set(entry.attachmentIndex, controller);
  state.loading = true;
  state.playing = false;
  state.currentTime = 0;
  state.duration = 0;
  state.error = "";
  state.playbackUnsupported = false;
  try {
    const query = new URLSearchParams({
      attachmentIndex: String(entry.attachmentIndex),
    }).toString();
    const { blob, contentType } = await apiBlob(
      `/api/v1/messages/${encodeURIComponent(props.messageId)}/audio?${query}`,
      { signal: controller.signal, cache: "no-store" },
    );
    if (controllers.get(entry.attachmentIndex) !== controller) return;
    if (!props.sensitiveActive) return;
    state.mimeType = contentType || blob.type || entry.mimeType || "";
    state.url = URL.createObjectURL(blob);
    await startPlayback(entry.attachmentIndex);
  } catch (cause) {
    if (controllers.get(entry.attachmentIndex) !== controller) return;
    if (controller.signal.aborted) return;
    state.error = errorMessage(cause);
  } finally {
    if (controllers.get(entry.attachmentIndex) === controller) {
      controllers.delete(entry.attachmentIndex);
      state.loading = false;
    }
  }
}

function togglePlayback(entry: VoiceMessageEntry) {
  const state = slotFor(entry.attachmentIndex);
  if (state.loading) return;
  if (!state.url) {
    void loadAudio(entry);
    return;
  }
  const el = audioElements.get(entry.attachmentIndex);
  if (!el) return;
  if (el.paused) {
    if (el.ended || (state.duration > 0 && el.currentTime >= state.duration)) {
      el.currentTime = 0;
    }
    pauseOthers(entry.attachmentIndex);
    void el.play().catch(() => {
      state.playing = false;
    });
  } else {
    el.pause();
  }
}

function onLoadedMetadata(entry: VoiceMessageEntry, event: Event) {
  const el = event.target as HTMLAudioElement | null;
  if (!el) return;
  const state = slotFor(entry.attachmentIndex);
  if (Number.isFinite(el.duration) && el.duration > 0) {
    state.duration = el.duration;
  }
}

function onTimeUpdate(entry: VoiceMessageEntry, event: Event) {
  const el = event.target as HTMLAudioElement | null;
  if (!el) return;
  const state = slotFor(entry.attachmentIndex);
  state.currentTime = el.currentTime;
  if (Number.isFinite(el.duration) && el.duration > 0) {
    state.duration = el.duration;
  }
}

function onPlay(entry: VoiceMessageEntry) {
  const state = slotFor(entry.attachmentIndex);
  state.playing = true;
  state.error = "";
}

function onPause(entry: VoiceMessageEntry) {
  slotFor(entry.attachmentIndex).playing = false;
}

function onEnded(entry: VoiceMessageEntry) {
  const state = slotFor(entry.attachmentIndex);
  state.playing = false;
  state.currentTime = 0;
}

function onPlaybackError(entry: VoiceMessageEntry) {
  const state = slotFor(entry.attachmentIndex);
  state.playing = false;
  state.playbackUnsupported = true;
  state.error = state.mimeType.includes("caf")
    ? "当前浏览器不支持直接解码 CAF 语音（Safari 可直接播放），可点击右侧下载收听。"
    : "当前浏览器无法直接播放该音频格式，可尝试下载收听。";
}

function playbackButtonLabel(state: AudioSlotState): string {
  if (state.loading) return "加载中…";
  if (!state.url) return "播放语音";
  if (state.playing) {
    return state.duration > 0
      ? `暂停 · ${formatClock(state.currentTime)} / ${formatClock(state.duration)}`
      : `暂停 · ${formatClock(state.currentTime)}`;
  }
  if (state.currentTime > 0 && state.duration > 0) {
    return `继续 · ${formatClock(state.currentTime)} / ${formatClock(state.duration)}`;
  }
  return state.duration > 0
    ? `播放 · ${formatClock(state.duration)}`
    : "播放语音";
}

function downloadFileName(entry: VoiceMessageEntry, state: AudioSlotState) {
  if (entry.fileName) return entry.fileName;
  if (state.mimeType.includes("mpeg"))
    return `voice-${entry.attachmentIndex}.mp3`;
  if (state.mimeType.includes("mp4"))
    return `voice-${entry.attachmentIndex}.m4a`;
  if (state.mimeType.includes("wav"))
    return `voice-${entry.attachmentIndex}.wav`;
  if (state.mimeType.includes("caf"))
    return `voice-${entry.attachmentIndex}.caf`;
  return `voice-${entry.attachmentIndex}.audio`;
}

watch(
  () => [props.messageId, props.sensitiveActive] as const,
  () => {
    revokeAll();
  },
);

onBeforeUnmount(revokeAll);
</script>

<template>
  <div
    v-if="entries.length"
    class="voice-panel"
    :class="{ compact: Boolean(compact) }"
  >
    <div
      v-for="entry in entries"
      :key="entry.attachmentIndex"
      class="voice-entry"
    >
      <div class="voice-audio-row">
        <div class="voice-meta">
          <span
            class="voice-icon"
            :class="{ playing: slotFor(entry.attachmentIndex).playing }"
            aria-hidden="true"
          >
            <AudioLines :size="15" />
          </span>
          <strong>{{
            entry.fileName || `语音附件 #${entry.attachmentIndex + 1}`
          }}</strong>
          <span v-if="entry.sizeBytes !== null" class="voice-meta-chip">
            {{ formatBytes(entry.sizeBytes) }}
          </span>
          <span v-if="entry.transcript?.model" class="voice-meta-chip">
            {{ entry.transcript.model }}
          </span>
        </div>

        <div v-if="entry.playable" class="voice-controls">
          <button
            class="button tiny voice-play-button"
            :class="
              slotFor(entry.attachmentIndex).playing ? 'primary' : 'secondary'
            "
            type="button"
            :disabled="
              !sensitiveActive || slotFor(entry.attachmentIndex).loading
            "
            :aria-pressed="slotFor(entry.attachmentIndex).playing"
            @click="togglePlayback(entry)"
          >
            <LoaderCircle
              v-if="slotFor(entry.attachmentIndex).loading"
              :size="14"
              class="voice-spin"
            />
            <Pause
              v-else-if="slotFor(entry.attachmentIndex).playing"
              :size="14"
            />
            <Play v-else :size="14" />
            <span>{{
              playbackButtonLabel(slotFor(entry.attachmentIndex))
            }}</span>
          </button>

          <template v-if="slotFor(entry.attachmentIndex).url">
            <a
              class="button tiny secondary voice-download-link"
              :href="slotFor(entry.attachmentIndex).url ?? undefined"
              :download="
                downloadFileName(entry, slotFor(entry.attachmentIndex))
              "
              title="下载音频文件"
            >
              <Download :size="13" />下载
            </a>
            <button
              class="button tiny secondary"
              type="button"
              title="重新加载语音"
              aria-label="重新加载语音"
              @click="loadAudio(entry)"
            >
              <RotateCw :size="13" />
            </button>
          </template>
        </div>
      </div>

      <audio
        v-if="entry.playable && slotFor(entry.attachmentIndex).url"
        :ref="(el) => setAudioRef(entry.attachmentIndex, el)"
        class="voice-audio-hidden"
        :src="slotFor(entry.attachmentIndex).url ?? undefined"
        preload="metadata"
        playsinline
        @loadedmetadata="onLoadedMetadata(entry, $event)"
        @timeupdate="onTimeUpdate(entry, $event)"
        @play="onPlay(entry)"
        @pause="onPause(entry)"
        @ended="onEnded(entry)"
        @error="onPlaybackError(entry)"
      />

      <p
        v-if="slotFor(entry.attachmentIndex).error"
        class="voice-error"
        role="alert"
      >
        {{ slotFor(entry.attachmentIndex).error }}
      </p>

      <div class="voice-transcript-box">
        <div class="voice-transcript-head">
          <span class="voice-transcript-label">ASR 润色文本</span>
          <span
            v-if="entry.transcript?.completedAt"
            class="voice-transcript-time"
          >
            {{ formatDateTime(entry.transcript.completedAt) }}
          </span>
        </div>
        <p
          v-if="
            entry.transcript?.status === 'succeeded' &&
            entry.transcript.polishedText
          "
          class="voice-transcript-text"
        >
          {{ entry.transcript.polishedText }}
        </p>
        <p
          v-else-if="entry.transcript?.status === 'no-speech'"
          class="voice-transcript-empty"
        >
          未识别到有效语音内容。
        </p>
        <p
          v-else-if="entry.transcript?.status === 'failed'"
          class="voice-transcript-failed"
        >
          语音识别失败{{
            entry.transcript.errorCode
              ? `（${entry.transcript.errorCode}）`
              : ""
          }}。
        </p>
        <p
          v-else-if="
            entry.transcript?.status === 'succeeded' &&
            entry.transcript.textKind !== 'polished'
          "
          class="voice-transcript-empty"
        >
          仅有未润色转写文本（按规则仅展示 ASR 润色后文本）。
        </p>
        <p v-else class="voice-transcript-empty">暂无 ASR 润色转写记录。</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.voice-panel {
  display: grid;
  gap: var(--bubblepilot-space-2);
  margin: var(--bubblepilot-space-3) 0;
}
.voice-panel.compact {
  margin: var(--bubblepilot-space-2) 0 0;
}
.voice-entry {
  display: grid;
  gap: var(--bubblepilot-space-2);
  padding: var(--bubblepilot-space-3);
  border: 1px solid var(--bubblepilot-info-line);
  border-radius: var(--bubblepilot-radius-sm);
  background: var(--bubblepilot-surface-subtle);
  min-width: 0;
}
.voice-audio-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bubblepilot-space-2);
  min-width: 0;
}
.voice-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--bubblepilot-text-sm);
  color: var(--bubblepilot-text);
  overflow-wrap: anywhere;
}
.voice-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: var(--bubblepilot-info-bg);
  color: var(--bubblepilot-info);
  flex-shrink: 0;
}
.voice-icon.playing {
  background: var(--bubblepilot-accent);
  color: #fff;
  animation: voice-pulse 1.4s ease-in-out infinite;
}
.voice-meta-chip {
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bubblepilot-neutral-bg);
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-xs);
  overflow-wrap: anywhere;
}
.voice-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  justify-content: flex-end;
  min-width: 0;
}
.voice-play-button {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.voice-download-link {
  text-decoration: none;
  white-space: nowrap;
}
.voice-audio-hidden {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
}
.voice-error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--bubblepilot-danger-line);
  border-radius: 10px;
  background: var(--bubblepilot-danger-bg);
  color: var(--bubblepilot-danger);
  font-size: var(--bubblepilot-text-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.voice-transcript-box {
  padding: 10px 12px;
  border: 1px solid var(--bubblepilot-line);
  border-radius: 10px;
  background: var(--bubblepilot-surface);
  min-width: 0;
}
.voice-transcript-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}
.voice-transcript-label {
  font-size: var(--bubblepilot-text-xs);
  font-weight: 600;
  color: var(--bubblepilot-info);
}
.voice-transcript-time {
  font-size: var(--bubblepilot-text-xs);
  color: var(--bubblepilot-muted);
}
.voice-transcript-text {
  margin: 0;
  color: var(--bubblepilot-text);
  font-size: var(--bubblepilot-text-md);
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.voice-transcript-empty {
  margin: 0;
  color: var(--bubblepilot-muted);
  font-size: var(--bubblepilot-text-sm);
  line-height: 1.5;
}
.voice-transcript-failed {
  margin: 0;
  color: var(--bubblepilot-danger);
  font-size: var(--bubblepilot-text-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.voice-spin {
  animation: voice-spin 1s linear infinite;
}
@keyframes voice-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes voice-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.65;
  }
}
@media (max-width: 640px) {
  .voice-controls {
    justify-content: flex-start;
  }
}
@media (prefers-reduced-motion: reduce) {
  .voice-icon.playing,
  .voice-spin {
    animation: none;
  }
}
</style>
