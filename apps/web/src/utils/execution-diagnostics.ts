import type { ApiSchema } from "../services/api";
import type { ExecutionTiming } from "./execution-timing";

export type AiRouteTrace = ApiSchema<"AiRouteTrace">;

export interface ExecutionSummary {
  workflowId?: string;
  sourceMessageId?: string | null;
  timing?: ExecutionTiming;
  startedAt?: string | null;
  messageMatchSource?: "ordinary" | "reply" | null;
  /** Triggered by a message that message reconciliation added. */
  reconciled?: boolean;
  triggerEvent?: {
    schemaVersion: string;
    scheduled?: {
      taskId: string;
      scheduledAt: string;
      upperMessageIndex: string;
    };
    idle?: {
      triggeredAt: string;
      activityGeneration: string;
      upperMessageIndex: string;
    };
  } | null;
  id: string;
  providerChatId: string | null;
  chatDisplayName: string | null;
  workflowName: string;
  workflowVersion: number;
  triggerName: string;
  status: string;
  retryOfExecutionId: string | null;
  recoveryAttempt: number;
  currentNodeId: string | null;
  startupClosure?: {
    reason: string;
    closedAt: string;
    previousStatus: string;
  } | null;
  errorCode: string | null;
  nextRetryAt: string | null;
  createdAt: string;
  completedAt: string | null;
  calledModels?: string[];
  cachedPromptTokens: number | null;
  cacheEligiblePromptTokens: number;
  cacheHitRate: number | null;
  contextSnapshot: Record<string, unknown> | null;
  /** Node / tool / route / image-input details removed by retention. */
  detailsPurgedAt?: string | null;
  botIdentity?: {
    workflowId: string;
    nickname: string | null;
    version: number;
  } | null;
}

export interface ExecutionDetail extends ExecutionSummary {
  correlationId: string;
  nodes: Array<{
    id: string;
    nodeId: string;
    nodeType: string;
    attempt: number;
    status: string;
    durationMs: number | null;
    errorCode: string | null;
    inputSummary: unknown;
    outputSummary: unknown;
    errorSummary: string | null;
  }>;
  deliveries: Array<{
    kind?: "text" | "meme" | "generated_image";
    id: string;
    nodeId: string;
    status: string;
    attemptCount: number;
    errorCode: string | null;
  }>;
  aiProviderAttempts: Array<{
    id: string;
    purpose: "workflow-reply" | "image-summary" | "meme-summary";
    routeTraceId: string | null;
    routePhase: AiRouteTrace["phase"];
    nodeId: string;
    routeId: string;
    routeVersion: number;
    providerId: string;
    providerName: string;
    providerVersion: number;
    model: string;
    agentTurn: number;
    round: number;
    sequence: number;
    status: string;
    selectionHealthState: string;
    healthState: string;
    durationMs: number;
    errorCategory: string | null;
    errorCode: string | null;
    retryable: boolean | null;
    fallbackAllowed: boolean | null;
    rawResponse?: { status: "available" | "unavailable" };
    rawRequest: { status: "available" | "unavailable" };
    diagnostics: {
      imageInputs?: {
        version: 1;
        dispatched: boolean;
        images: { imageInputId: string; contentHash: string }[];
      } | null;
      clientRequestId: string | null;
      providerRequestId: string | null;
      httpStatus: number | null;
      requestHash: string;
      requestMessageCount: number;
      requestCharacters: number;
      responseBytes: number | null;
      responseBodyHash: string | null;
      responseFinishReason: string | null;
      responseContentCharacters: number | null;
      responseReasoningCharacters: number | null;
      promptTokens: number | null;
      completionTokens: number | null;
      reasoningTokens: number | null;
      totalTokens: number | null;
      cachedPromptTokens: number | null;
      cacheWritePromptTokens: number | null;
      cacheMissPromptTokens: number | null;
      requestTrace?: {
        traceKeyHash: string;
        apiKind: "chat-completions" | "responses";
        requestHash: string;
        configurationHash: string;
        previousRequestHash: string | null;
        previousItemCount: number | null;
        sharedPrefixItemCount: number | null;
        configurationMatchesPrevious: boolean | null;
        previousRequestIsExactPrefix: boolean | null;
        cacheKeyHash: string | null;
        cacheKeyMatchesPrevious: boolean | null;
        divergenceIndex: number | null;
        divergenceRegion: string | null;
        divergenceReason: string | null;
        items: Array<{
          index: number;
          role: string;
          contentKinds: string[];
          textCharacters: number;
          imageCount: number;
          imageBytes: number;
          historyMessageIdHash?: string | null;
          textHash?: string;
          imageContentHash?: string | null;
          linkPreviewHash?: string | null;
          itemHash: string;
          prefixHash: string;
          region: string;
        }>;
      } | null;
    } | null;
  }>;
  aiRouteTraces: AiRouteTrace[];
  aiToolExecutions: Array<{
    id: string;
    nodeId: string;
    providerId: string;
    toolCallId: string;
    toolName: string;
    status: string;
    durationMs: number;
    resultCount: number | null;
    queryHash: string;
    errorCode: string | null;
    requestDetails: Record<string, unknown> | null;
    responseDetails: Record<string, unknown> | null;
    createdAt: string;
  }>;
  aiImageInputs: Array<{
    diagnostics?: {
      imageRef: string;
      messageId: string;
      trigger: string;
      toolCallId: string | null;
      round: number;
      width: number | null;
      height: number | null;
      contentHash: string;
    } | null;
    id: string;
    nodeId: string;
    source: "attachment" | "link-preview";
    sourceHash: string;
    hostName: string | null;
    status: "succeeded" | "skipped" | "failed";
    declaredMimeType: string | null;
    actualMimeType: string | null;
    bytes: number | null;
    durationMs: number;
    detail: "low" | "high" | "auto";
    errorCode: string | null;
    createdAt: string;
  }>;
}

export interface RouteTracePhaseLike {
  phase: "standard" | "image-original" | "image-degraded";
}

export interface RouteCandidateDecisionLike {
  decision: "eligible" | "excluded" | "skipped" | "attempted";
  reason: string;
}

export interface CacheRequestTraceLike {
  previousItemCount: number | null;
  cacheKeyMatchesPrevious: boolean | null;
  configurationMatchesPrevious: boolean | null;
  previousRequestIsExactPrefix: boolean | null;
  divergenceIndex: number | null;
}

export function scheduledToolName(name: string): string {
  return (
    (
      {
        create_scheduled_task: "创建定时提醒",
        list_scheduled_tasks: "查询定时提醒",
        update_scheduled_task: "修改定时提醒",
        cancel_scheduled_task: "取消定时提醒",
      } as Record<string, string>
    )[name] ?? name
  );
}

/** Waiting imposed by chat-lane ordering, in seconds with one decimal. */
export function replyOrderWait(summary: unknown): number | null {
  const value =
    summary && typeof summary === "object"
      ? (summary as Record<string, unknown>).replyOrderWaitMs
      : undefined;
  return typeof value === "number" ? value : null;
}

export function waitSeconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(1);
}

export function idleReasonText(value: unknown): string {
  const reason =
    typeof value === "string"
      ? value
      : value && typeof value === "object" && "reason" in value
        ? String(value.reason)
        : "";
  const labels: Record<string, string> = {
    "idle-model-skip": "角色决定本次保持安静",
    "idle-new-activity": "聊天出现新活动，已取消主动发送",
    "idle-quiet-hours": "已进入免打扰，取消主动发送",
    "idle-configuration-changed": "工作流配置或启用状态已变化",
    "idle-chat-unavailable": "聊天权限失效或来源已清理",
    "idle-daily-limit": "今日主动交流额度不足",
    "idle-not-due": "尚未达到空闲时长",
    "idle-stale-attempt": "本次空闲任务已失效",
    "idle-execution-ended": "本次主动任务已结束",
  };
  return labels[reason] ?? "";
}

export function imageToolLabel(
  details: Record<string, unknown> | null,
): string {
  if (!details?.status) return "未记录详细结果";
  if (details.status === "loaded") return "图片已加载（不代表模型已识别）";
  if (details.status === "already-loaded") return "复用已加载图片";
  const reasons: Record<string, string> = {
    "image-budget": "图片额度不足",
    "tool-output": "工具内容预算不足",
    "tool-calls": "工具次数用尽",
    "tool-duration": "工具时间用尽",
    "image-capability-unavailable": "当前路由无可用看图能力",
    "source-unavailable": "来源权限失效或已清理",
    "reference-unavailable": "图片引用不可用",
    "invalid-arguments": "参数错误",
    "attachment-missing": "附件已缺失",
    "unsupported-image": "不支持的图片格式",
    "image-too-large": "图片超过大小限制",
    "download-timeout": "图片下载超时",
    "download-failed": "图片下载失败",
  };
  const reason =
    typeof details.reason === "string" ? details.reason : "unavailable";
  return `图片未加载：${reasons[reason] ?? reason}`;
}

export function formatTokenCount(value: number): string {
  return new Intl.NumberFormat("zh-CN", {
    notation: value >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatCacheRate(value: number | null): string {
  return value === null ? "暂无数据" : `${(value * 100).toFixed(1)}%`;
}

const providerHealthLabels: Record<string, string> = {
  healthy: "健康",
  degraded: "已降级",
  "half-open": "恢复探测",
};

export function providerHealthLabel(state: string): string {
  return providerHealthLabels[state] ?? state;
}

export function percent(
  numerator: number | null,
  denominator: number | null,
): string {
  if (numerator === null || denominator === null || denominator <= 0)
    return "—";
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

const cacheDivergenceReasonLabels: Readonly<Record<string, string>> = {
  "request-unchanged": "请求未变化",
  "append-only-growth": "历史仅追加",
  "request-configuration-changed": "请求配置变化",
  "cache-key-changed": "缓存键变化",
  "summary-changed": "历史摘要变化",
  "system-prompt-changed": "系统提示词变化",
  "history-window-shifted": "历史窗口移位",
  "history-message-changed": "历史消息内容变化",
  "participant-mapping-changed": "成员映射变化",
  "link-preview-changed": "链接预览变化",
  "history-image-selection-changed": "历史图片轮换",
  "history-image-content-changed": "历史图片内容变化",
  "current-image-selection-changed": "当前图片选择变化",
  "current-image-content-changed": "当前图片内容变化",
  "image-download-state-changed": "图片加载状态变化",
  "dynamic-input-changed": "本轮动态输入变化",
  unknown: "未知变化",
};

export function cacheDivergenceReasonLabel(reason: string | null): string {
  if (reason === null) return "—";
  return cacheDivergenceReasonLabels[reason] ?? reason;
}

export function cacheStructureLabel(trace: CacheRequestTraceLike): string {
  if (trace.previousItemCount === null) return "等待下一请求建立对比";
  if (trace.cacheKeyMatchesPrevious === false) return "缓存键已变化";
  if (trace.configurationMatchesPrevious === false) return "请求配置已变化";
  if (trace.previousRequestIsExactPrefix === true) return "结构满足前缀缓存";
  return `前缀在第 ${(trace.divergenceIndex ?? 0) + 1} 项发生变化`;
}

export function routeTracePhaseLabel(
  phase: RouteTracePhaseLike["phase"],
): string {
  return (
    {
      standard: "标准调用",
      "image-original": "原生图片调用",
      "image-degraded": "降级为纯文本",
    }[phase] ?? phase
  );
}

export function routeDecisionLabel(
  decision: RouteCandidateDecisionLike,
): string {
  const labels: Record<string, string> = {
    eligible: "符合调用条件",
    "provider-unavailable": "Provider 不可用",
    "provider-disabled": "Provider 已停用",
    "secret-missing": "缺少密钥",
    "image-capability-disabled": "未启用图片能力",
    "image-capability-unverified": "图片能力未验证",
    "web-search-unsupported": "不满足搜索/工具能力",
    "health-cooldown": "Provider 冷却中",
    "health-unavailable": "健康状态暂不可用",
    "retry-not-eligible": "不在本轮重试范围",
    "fallback-stopped": "Fallback 已停止",
    "probe-busy": "恢复探测已被占用",
    attempted: "已实际调用",
  };
  return labels[decision.reason] ?? decision.reason;
}

export function routeDecisionStatusClass(
  decision: RouteCandidateDecisionLike,
): string {
  if (decision.decision === "attempted") return "published";
  if (decision.decision === "eligible") return "ready";
  return "warning";
}

export function contextSnapshotValue(
  snapshot: Record<string, unknown>,
  key: string,
): string {
  const value = snapshot[key];
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  return "—";
}

export function coverageRangeText(
  snapshot: Record<string, unknown>,
  key: "retained" | "omitted" | "windowEvicted",
): string {
  const coverage = snapshot.historyCoverage;
  if (!coverage || typeof coverage !== "object") return "未记录覆盖范围";
  if (!(key in coverage)) return "未记录覆盖范围";
  const range = (coverage as Record<string, unknown>)[key];
  if (!range || typeof range !== "object") return "无";
  const value = range as Record<string, unknown>;
  return `${contextSnapshotValue(value, "count")} 条 · M${contextSnapshotValue(value, "firstMessageIndex")}–M${contextSnapshotValue(value, "lastMessageIndex")} · ${contextSnapshotValue(value, "earliestSentAt")} 至 ${contextSnapshotValue(value, "latestSentAt")}`;
}
