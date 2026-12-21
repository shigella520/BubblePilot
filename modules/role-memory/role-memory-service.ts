import { randomUUID } from "node:crypto";

import type { AiChatMessage, AiRoutingService } from "../ai/index.js";
import { sha256 } from "../shared/canonical-json.js";
import { personalLines } from "./member-memory-policy.js";
import {
  extractLockedSegments,
  normalizeMemoryMarkdown,
  parseReflectionResponse,
  sanitizeTextForBotReflection,
  validateReflectionCandidate,
} from "./role-memory-guardrails.js";
import {
  buildBotReflectionMessages,
  buildBurstStagingMessages,
  buildChatReflectionMessages,
  buildCompressionRetryMessages,
  buildCrossChatLeakRetryMessages,
} from "./role-memory-prompts.js";
import type {
  RoleMemoryRepository,
  SaveRoleMemorySettingsInput,
} from "./role-memory-repository.js";
import {
  RoleMemoryError,
  computeReflectionSoftTargetChars,
  type CrossChatRedactionCatalog,
  type RoleMemoryDocumentRecord,
  type RoleMemoryDocumentSummary,
  type RoleMemoryPromptProjection,
  type RoleMemoryPromptReader,
  type RoleMemoryReflectionJobRecord,
  type RoleMemoryScopeType,
  type RoleMemorySettingsRecord,
  type RoleMemoryTriggerKind,
  type RoleMemoryVersionRecord,
} from "./role-memory-types.js";

export interface RoleMemoryOverview {
  settings: RoleMemorySettingsRecord;
  documents: RoleMemoryDocumentSummary[];
  recentJobs: RoleMemoryReflectionJobRecord[];
}

export interface ReflectionExecutionOutcome {
  jobId: string | null;
  status:
    | "skipped"
    | "busy"
    | "no_change"
    | "updated"
    | "staged"
    | "rejected"
    | "failed";
  reason: string;
  versionNumber?: number;
  rejectionCode?: string | null;
}

const jobLeaseMs = 5 * 60 * 1000;
const reflectionMaxOutputTokens = 4096;
const reflectionMaxOutputCharacters = 16_000;
const maxCompressionRetries = 2;

function toSummary(doc: RoleMemoryDocumentRecord): RoleMemoryDocumentSummary {
  return {
    id: doc.id,
    workflowId: doc.workflowId,
    scopeType: doc.scopeType,
    chatId: doc.chatId,
    chatDisplayName: doc.chatDisplayName,
    providerChatId: doc.providerChatId,
    slotType: doc.slotType,
    slotKey: doc.slotKey,
    activeVersionId: doc.activeVersionId,
    activeVersionNumber: doc.activeVersionNumber,
    contentHash: doc.contentHash,
    charCount: doc.charCount,
    maxChars: doc.maxChars,
    lastReflectedMessageIndex: doc.lastReflectedMessageIndex,
    hasStagingNotes: doc.hasStagingNotes,
    lastReflectedAt: doc.lastReflectedAt,
    updatedAt: doc.updatedAt,
  };
}

export class RoleMemoryService implements RoleMemoryPromptReader {
  private readonly leaseOwner = `role-memory-${randomUUID().slice(0, 8)}`;

  constructor(
    private readonly repository: RoleMemoryRepository,
    private readonly routing: Pick<AiRoutingService, "execute">,
  ) {}

  readPromptProjection(
    workflowId: string,
    providerChatId: string,
  ): Promise<RoleMemoryPromptProjection | null> {
    return this.repository.readPromptProjection(workflowId, providerChatId);
  }

  async getOverview(workflowId: string): Promise<RoleMemoryOverview> {
    if (!(await this.repository.workflowExists(workflowId))) {
      throw new RoleMemoryError("WORKFLOW_NOT_FOUND", "工作流不存在。", 404);
    }
    const [settings, docs, recentJobs] = await Promise.all([
      this.repository.getSettings(workflowId),
      this.repository.listDocumentsForWorkflow(workflowId),
      this.repository.listReflectionJobs(workflowId, 30),
    ]);
    return {
      settings,
      documents: docs.map(toSummary),
      recentJobs,
    };
  }

  async saveSettings(
    input: SaveRoleMemorySettingsInput,
  ): Promise<RoleMemorySettingsRecord> {
    if (!(await this.repository.workflowExists(input.workflowId))) {
      throw new RoleMemoryError("WORKFLOW_NOT_FOUND", "工作流不存在。", 404);
    }
    if (input.enabled && input.reflectionRouteId === null) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_ROUTE_REQUIRED",
        "启用角色结构化记忆前，请先选择一条反思专用 AI 路由。",
        400,
      );
    }
    const saved = await this.repository.saveSettings(input);
    // Pre-create metadata rows so the UI immediately lists BOT & authorized chats.
    await this.repository.listDocumentsForWorkflow(input.workflowId);
    return saved;
  }

  async listDocumentsWithContent(
    workflowId: string,
  ): Promise<RoleMemoryDocumentRecord[]> {
    if (!(await this.repository.workflowExists(workflowId))) {
      throw new RoleMemoryError("WORKFLOW_NOT_FOUND", "工作流不存在。", 404);
    }
    return this.repository.listDocumentsForWorkflow(workflowId);
  }

  async listVersions(documentId: string): Promise<RoleMemoryVersionRecord[]> {
    const doc = await this.repository.getDocumentById(documentId);
    if (!doc) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_DOCUMENT_NOT_FOUND",
        "角色记忆文档不存在。",
        404,
      );
    }
    return this.repository.listVersions(documentId, 50);
  }

  async editDocument(input: {
    documentId: string;
    contentMarkdown: string;
    changeReason: string;
    expectedVersionNumber: number;
    actor: string;
  }): Promise<{
    document: RoleMemoryDocumentRecord;
    version: RoleMemoryVersionRecord;
  }> {
    const doc = await this.repository.getDocumentById(input.documentId);
    if (!doc) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_DOCUMENT_NOT_FOUND",
        "角色记忆文档不存在。",
        404,
      );
    }
    const normalized = normalizeMemoryMarkdown(input.contentMarkdown);
    if (normalized.length > doc.maxChars) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_OVER_LIMIT",
        `记忆内容长度 ${normalized.length} 超过当前上限 ${doc.maxChars} 字符。`,
        400,
      );
    }
    return this.repository.applyNewVersion({
      documentId: doc.id,
      source: "manual",
      contentMarkdown: normalized,
      changeReason: input.changeReason,
      createdBy: input.actor,
      expectedVersionNumber: input.expectedVersionNumber,
    });
  }

  async rollbackDocument(input: {
    documentId: string;
    targetVersionId: string;
    reason?: string;
    actor: string;
  }): Promise<{
    document: RoleMemoryDocumentRecord;
    version: RoleMemoryVersionRecord;
  }> {
    const doc = await this.repository.getDocumentById(input.documentId);
    if (!doc) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_DOCUMENT_NOT_FOUND",
        "角色记忆文档不存在。",
        404,
      );
    }
    const target = await this.repository.getVersion(
      doc.id,
      input.targetVersionId,
    );
    if (!target) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_VERSION_NOT_FOUND",
        "目标历史版本不存在。",
        404,
      );
    }
    const normalized = normalizeMemoryMarkdown(target.contentMarkdown);
    if (normalized.length > doc.maxChars) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_OVER_LIMIT",
        `目标历史版本长度 ${normalized.length} 超过当前上限 ${doc.maxChars} 字符，请先调大字数上限后再回滚。`,
        400,
      );
    }
    return this.repository.applyNewVersion({
      documentId: doc.id,
      source: "rollback",
      rollbackVersionId: target.id,
      expectedVersionNumber: doc.activeVersionNumber,
      contentMarkdown: normalized,
      changeReason: input.reason?.trim() || `回滚至 v${target.versionNumber}`,
      createdBy: input.actor,
    });
  }

  async clearDocument(input: { documentId: string; actor: string }): Promise<{
    document: RoleMemoryDocumentRecord;
    version: RoleMemoryVersionRecord;
  }> {
    const doc = await this.repository.getDocumentById(input.documentId);
    if (!doc) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_DOCUMENT_NOT_FOUND",
        "角色记忆文档不存在。",
        404,
      );
    }
    return this.repository.applyNewVersion({
      documentId: doc.id,
      source: "clear",
      expectedVersionNumber: doc.activeVersionNumber,
      contentMarkdown: "",
      changeReason: "管理员清空记忆内容",
      createdBy: input.actor,
      clearStagingNotes: true,
    });
  }

  async triggerReflection(input: {
    workflowId: string;
    scopeType: "bot" | "chat";
    chatId?: string | null;
  }): Promise<ReflectionExecutionOutcome> {
    const settings = await this.repository.getSettings(input.workflowId);
    if (!settings.reflectionRouteId) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_ROUTE_REQUIRED",
        "尚未配置反思专用 AI 路由，无法执行反思。",
        400,
      );
    }
    if (input.scopeType === "bot") {
      return this.reflectBot(input.workflowId, "manual");
    }
    if (!input.chatId) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_CHAT_REQUIRED",
        "触发单聊天反思时必须指定聊天。",
        400,
      );
    }
    if (!settings.authorizedChatIds.includes(input.chatId)) {
      throw new RoleMemoryError(
        "ROLE_MEMORY_CHAT_UNAUTHORIZED",
        "该聊天未在当前工作流的授权反思范围内。",
        400,
      );
    }
    return this.reflectChat(input.workflowId, input.chatId, "manual");
  }

  async reflectChat(
    workflowId: string,
    chatId: string,
    triggerKind: Exclude<RoleMemoryTriggerKind, "daily_schedule">,
  ): Promise<ReflectionExecutionOutcome> {
    const settings = await this.repository.getSettings(workflowId);
    if (!settings.reflectionRouteId) {
      return {
        jobId: null,
        status: "skipped",
        reason: "未配置反思专用路由。",
      };
    }
    if (
      triggerKind !== "manual" &&
      (!settings.enabled || !settings.chatMemoryEnabled)
    ) {
      return { jobId: null, status: "skipped", reason: "单聊天记忆未启用。" };
    }

    const doc = await this.repository.ensureDocument({
      workflowId,
      scopeType: "chat",
      chatId,
    });
    const [delta, participants] = await Promise.all([
      this.repository.loadChatDeltaMessages(
        chatId,
        doc.lastReflectedMessageIndex,
        settings.maxBatchMessages,
      ),
      this.repository.loadChatParticipantIdentities(chatId),
    ]);
    const hasStaging = Boolean(
      doc.stagingNotes && doc.stagingNotes.trim().length > 0,
    );

    if (delta.length === 0 && !hasStaging) {
      return {
        jobId: null,
        status: "skipped",
        reason: "没有新的可读聊天消息或暂存笔记。",
      };
    }
    if (
      triggerKind === "idle" &&
      delta.length < settings.minDeltaMessages &&
      !hasStaging
    ) {
      return {
        jobId: null,
        status: "skipped",
        reason: "增量有效消息未达到反思门槛。",
      };
    }

    const fromIndex = doc.lastReflectedMessageIndex;
    const toIndex =
      delta.length > 0
        ? delta[delta.length - 1]!.messageIndex
        : doc.lastReflectedMessageIndex;
    const jobId = await this.repository.claimReflectionJob({
      workflowId,
      documentId: doc.id,
      scopeType: "chat",
      chatId,
      triggerKind,
      fromMessageIndex: fromIndex,
      toMessageIndex: toIndex,
      inputMessageCount: delta.length,
      leaseOwner: this.leaseOwner,
      leaseMs: jobLeaseMs,
    });
    if (jobId === null) {
      return {
        jobId: null,
        status: "busy",
        reason: "该聊天已有正在进行的反思任务。",
      };
    }

    const startedAt = Date.now();
    try {
      if (triggerKind === "burst_stage") {
        const prompt = buildBurstStagingMessages({
          existingStagingNotes: doc.stagingNotes,
          messages: delta,
          participants,
        });
        const ai = await this.callReflectionRoute(
          settings.reflectionRouteId,
          jobId,
          1,
          prompt,
          "text",
        );
        const notes = ai.text.trim().slice(0, 1200);
        const isEmpty = notes.length === 0 || notes.includes("无新增长期要点");
        if (isEmpty) {
          await this.repository.advanceCursorWithoutChange({
            documentId: doc.id,
            toMessageIndex: toIndex,
          });
          await this.repository.finishReflectionJob({
            jobId,
            status: "no_change",
            toMessageIndex: toIndex,
            inputMessageCount: delta.length,
            changeReason: "热聊切片中无新增长期要点",
            promptTokens: ai.promptTokens,
            completionTokens: ai.completionTokens,
            totalTokens: ai.totalTokens,
            durationMs: Date.now() - startedAt,
          });
          return {
            jobId,
            status: "no_change",
            reason: "热聊切片无新增长期要点。",
          };
        }
        await this.repository.saveStagingNotes({
          documentId: doc.id,
          stagingNotes: notes,
          toMessageIndex: toIndex,
        });
        await this.repository.finishReflectionJob({
          jobId,
          status: "staged",
          toMessageIndex: toIndex,
          inputMessageCount: delta.length,
          changeReason: `热聊暂存增量笔记（${notes.length} 字符）`,
          promptTokens: ai.promptTokens,
          completionTokens: ai.completionTokens,
          totalTokens: ai.totalTokens,
          durationMs: Date.now() - startedAt,
        });
        return { jobId, status: "staged", reason: "已暂存热聊增量笔记。" };
      }

      const validIndexes = new Set(delta.map((m) => m.messageIndex));
      const baseMessages = buildChatReflectionMessages({
        currentMarkdown: doc.contentMarkdown,
        stagingNotes: doc.stagingNotes,
        messages: delta,
        participants,
        maxChars: settings.chatMaxChars,
      });

      const outcome = await this.runStructuredReflectionWithRetry({
        scopeType: "chat",
        routeId: settings.reflectionRouteId,
        jobId,
        previousMarkdown: doc.contentMarkdown,
        maxChars: settings.chatMaxChars,
        baseMessages,
        validMessageIndexes: validIndexes,
        requireEvidence: delta.length > 0 && !hasStaging,
      });

      const durationMs = Date.now() - startedAt;
      if (outcome.kind === "no_change") {
        await this.repository.advanceCursorWithoutChange({
          documentId: doc.id,
          toMessageIndex: toIndex,
          clearStagingNotes: true,
        });
        await this.repository.finishReflectionJob({
          jobId,
          status: "no_change",
          toMessageIndex: toIndex,
          inputMessageCount: delta.length,
          changeReason: outcome.reason,
          promptTokens: outcome.promptTokens,
          completionTokens: outcome.completionTokens,
          totalTokens: outcome.totalTokens,
          durationMs,
        });
        return { jobId, status: "no_change", reason: outcome.reason };
      }

      if (outcome.kind === "rejected") {
        // Preserve the message cursor on recoverable `over_limit` rejections so
        // chat messages are never silently skipped; scheduler cooldown prevents
        // tight retry loops. For deterministic safety/policy rejections, advance
        // the cursor to avoid re-processing a permanently rejected batch.
        if (outcome.code !== "over_limit") {
          await this.repository.advanceCursorWithoutChange({
            documentId: doc.id,
            toMessageIndex: toIndex,
            clearStagingNotes: false,
          });
        }
        await this.repository.finishReflectionJob({
          jobId,
          status: "rejected",
          rejectionCode: outcome.code,
          toMessageIndex: toIndex,
          inputMessageCount: delta.length,
          changeReason: outcome.reason,
          promptTokens: outcome.promptTokens,
          completionTokens: outcome.completionTokens,
          totalTokens: outcome.totalTokens,
          durationMs,
        });
        return {
          jobId,
          status: "rejected",
          rejectionCode: outcome.code,
          reason: outcome.reason,
        };
      }

      const applied = await this.repository.applyNewVersion({
        documentId: doc.id,
        source: "reflection",
        expectedVersionNumber: doc.activeVersionNumber,
        contentMarkdown: outcome.normalizedMarkdown,
        changeReason: outcome.reason,
        createdBy: "system:reflection",
        sourceFromMessageIndex: fromIndex,
        sourceToMessageIndex: toIndex,
        evidenceMessageIndexes: outcome.evidenceMessageIndexes,
        reflectionJobId: jobId,
        advanceCursorTo: toIndex,
        clearStagingNotes: true,
        markReflectedAt: true,
      });
      await this.repository.finishReflectionJob({
        jobId,
        status: "updated",
        toMessageIndex: toIndex,
        inputMessageCount: delta.length,
        resultVersionId: applied.version.id,
        changeReason: outcome.reason,
        promptTokens: outcome.promptTokens,
        completionTokens: outcome.completionTokens,
        totalTokens: outcome.totalTokens,
        durationMs,
      });
      return {
        jobId,
        status: "updated",
        versionNumber: applied.version.versionNumber,
        reason: outcome.reason,
      };
    } catch (error) {
      const code =
        error instanceof RoleMemoryError
          ? error.code
          : "ROLE_MEMORY_REFLECTION_FAILED";
      const summary =
        error instanceof RoleMemoryError ? error.message : "反思调用未能完成。";
      await this.repository
        .finishReflectionJob({
          jobId,
          status: "failed",
          durationMs: Date.now() - startedAt,
          errorCode: code,
          errorSummary: summary,
        })
        .catch(() => undefined);
      return { jobId, status: "failed", reason: summary };
    }
  }

  async reflectBot(
    workflowId: string,
    triggerKind: Extract<RoleMemoryTriggerKind, "daily_schedule" | "manual">,
  ): Promise<ReflectionExecutionOutcome> {
    const settings = await this.repository.getSettings(workflowId);
    if (!settings.reflectionRouteId) {
      return {
        jobId: null,
        status: "skipped",
        reason: "未配置反思专用路由。",
      };
    }
    if (
      triggerKind !== "manual" &&
      (!settings.enabled || !settings.botMemoryEnabled)
    ) {
      return { jobId: null, status: "skipped", reason: "全局自我认知未启用。" };
    }

    const doc = await this.repository.ensureDocument({
      workflowId,
      scopeType: "bot",
      chatId: null,
    });
    const recentChanges = await this.repository.loadRecentChatMemoryChanges(
      workflowId,
      24,
    );
    if (triggerKind === "daily_schedule" && recentChanges.length === 0) {
      return {
        jobId: null,
        status: "skipped",
        reason: "近 24 小时无各聊天记忆更新，跳过全局反思。",
      };
    }

    const jobId = await this.repository.claimReflectionJob({
      workflowId,
      documentId: doc.id,
      scopeType: "bot",
      chatId: null,
      triggerKind,
      fromMessageIndex: 0,
      toMessageIndex: 0,
      inputMessageCount: recentChanges.length,
      leaseOwner: this.leaseOwner,
      leaseMs: jobLeaseMs,
    });
    if (jobId === null) {
      return {
        jobId: null,
        status: "busy",
        reason: "该工作流已有正在进行的全局反思任务。",
      };
    }

    const startedAt = Date.now();
    try {
      const [redactionCatalog, previousRejectionHint] = await Promise.all([
        this.repository.loadCrossChatRedactionCatalog(workflowId),
        this.repository.getLastRejectedBotReflectionHint(workflowId),
      ]);
      const sanitizedChanges = recentChanges.map((item) => ({
        ...item,
        changeReason: sanitizeTextForBotReflection(
          item.changeReason,
          redactionCatalog,
        ),
      }));
      const baseMessages = buildBotReflectionMessages({
        currentMarkdown: doc.contentMarkdown,
        recentChatChanges: sanitizedChanges,
        maxChars: settings.botMaxChars,
        previousRejectionHint,
      });
      const outcome = await this.runStructuredReflectionWithRetry({
        scopeType: "bot",
        routeId: settings.reflectionRouteId,
        jobId,
        previousMarkdown: doc.contentMarkdown,
        maxChars: settings.botMaxChars,
        baseMessages,
        crossChatCatalog: redactionCatalog,
      });
      const durationMs = Date.now() - startedAt;

      if (outcome.kind === "no_change") {
        await this.repository.advanceCursorWithoutChange({
          documentId: doc.id,
          toMessageIndex: null,
        });
        await this.repository.finishReflectionJob({
          jobId,
          status: "no_change",
          changeReason: outcome.reason,
          promptTokens: outcome.promptTokens,
          completionTokens: outcome.completionTokens,
          totalTokens: outcome.totalTokens,
          durationMs,
        });
        return { jobId, status: "no_change", reason: outcome.reason };
      }

      if (outcome.kind === "rejected") {
        await this.repository.advanceCursorWithoutChange({
          documentId: doc.id,
          toMessageIndex: null,
        });
        await this.repository.finishReflectionJob({
          jobId,
          status: "rejected",
          rejectionCode: outcome.code,
          changeReason: outcome.reason,
          promptTokens: outcome.promptTokens,
          completionTokens: outcome.completionTokens,
          totalTokens: outcome.totalTokens,
          durationMs,
        });
        return {
          jobId,
          status: "rejected",
          rejectionCode: outcome.code,
          reason: outcome.reason,
        };
      }

      const applied = await this.repository.applyNewVersion({
        documentId: doc.id,
        source: "reflection",
        expectedVersionNumber: doc.activeVersionNumber,
        contentMarkdown: outcome.normalizedMarkdown,
        changeReason: outcome.reason,
        createdBy: "system:reflection",
        reflectionJobId: jobId,
        markReflectedAt: true,
      });
      await this.repository.finishReflectionJob({
        jobId,
        status: "updated",
        resultVersionId: applied.version.id,
        changeReason: outcome.reason,
        promptTokens: outcome.promptTokens,
        completionTokens: outcome.completionTokens,
        totalTokens: outcome.totalTokens,
        durationMs,
      });
      return {
        jobId,
        status: "updated",
        versionNumber: applied.version.versionNumber,
        reason: outcome.reason,
      };
    } catch (error) {
      const code =
        error instanceof RoleMemoryError
          ? error.code
          : "ROLE_MEMORY_REFLECTION_FAILED";
      const summary =
        error instanceof RoleMemoryError
          ? error.message
          : "全局反思调用未能完成。";
      await this.repository
        .finishReflectionJob({
          jobId,
          status: "failed",
          durationMs: Date.now() - startedAt,
          errorCode: code,
          errorSummary: summary,
        })
        .catch(() => undefined);
      return { jobId, status: "failed", reason: summary };
    }
  }

  private async runStructuredReflectionWithRetry(input: {
    scopeType: RoleMemoryScopeType;
    routeId: string;
    jobId: string;
    previousMarkdown: string;
    maxChars: number;
    baseMessages: readonly AiChatMessage[];
    validMessageIndexes?: ReadonlySet<number>;
    requireEvidence?: boolean;
    crossChatCatalog?: CrossChatRedactionCatalog;
  }): Promise<
    | {
        kind: "no_change";
        reason: string;
        promptTokens: number | null;
        completionTokens: number | null;
        totalTokens: number | null;
      }
    | {
        kind: "accepted";
        reason: string;
        normalizedMarkdown: string;
        evidenceMessageIndexes: number[];
        promptTokens: number | null;
        completionTokens: number | null;
        totalTokens: number | null;
      }
    | {
        kind: "rejected";
        code: string;
        reason: string;
        promptTokens: number | null;
        completionTokens: number | null;
        totalTokens: number | null;
      }
  > {
    const first = await this.callReflectionRoute(
      input.routeId,
      input.jobId,
      1,
      input.baseMessages,
      "json",
    );
    let promptTokens = first.promptTokens;
    let completionTokens = first.completionTokens;
    let totalTokens = first.totalTokens;

    const firstParsed = parseReflectionResponse(first.text);
    if (!firstParsed.ok) {
      return {
        kind: "rejected",
        code: firstParsed.code,
        reason: firstParsed.reason,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }
    const firstCheck = validateReflectionCandidate({
      previousMarkdown: input.previousMarkdown,
      parsed: firstParsed.value,
      maxChars: input.maxChars,
      ...(input.validMessageIndexes === undefined
        ? {}
        : { validMessageIndexes: input.validMessageIndexes }),
      ...(input.requireEvidence === undefined
        ? {}
        : { requireEvidence: input.requireEvidence }),
      ...(input.crossChatCatalog === undefined
        ? {}
        : { crossChatCatalog: input.crossChatCatalog }),
    });
    if (firstCheck.outcome === "no_change") {
      return {
        kind: "no_change",
        reason: firstCheck.reason,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }
    if (firstCheck.outcome === "accepted") {
      return {
        kind: "accepted",
        reason: firstCheck.reason,
        normalizedMarkdown: firstCheck.normalizedMarkdown,
        evidenceMessageIndexes: firstCheck.evidenceMessageIndexes,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }
    if (firstCheck.outcome === "rejected") {
      return {
        kind: "rejected",
        code: firstCheck.code,
        reason: firstCheck.reason,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }

    // Over character limit: perform up to 2 chat-log-free pure compression retries
    // with progressively tighter targets (85% -> 78% of maxChars).
    if (firstCheck.outcome === "over_limit") {
      const lockedSegments = extractLockedSegments(input.previousMarkdown);
      const confirmedLines =
        input.scopeType === "chat"
          ? personalLines(input.previousMarkdown)
              .filter((entry) => entry.confirmed)
              .map((entry) => entry.line)
          : [];
      let currentCandidate = firstCheck.candidateMarkdown;
      let currentCharCount = firstCheck.charCount;
      let currentReason = firstParsed.value.reason;
      const carriedEvidenceIndexes = firstParsed.value.evidenceMessageIndexes;
      let lastRejectReason = firstCheck.reason;

      for (let attempt = 1; attempt <= maxCompressionRetries; attempt++) {
        const targetChars =
          attempt === 1
            ? computeReflectionSoftTargetChars(input.maxChars)
            : Math.max(
                1,
                Math.min(input.maxChars - 1, Math.floor(input.maxChars * 0.78)),
              );
        const retryMessages = buildCompressionRetryMessages({
          scopeType: input.scopeType,
          candidateMarkdown: currentCandidate,
          charCount: currentCharCount,
          maxChars: input.maxChars,
          targetChars,
          attempt,
          reason: currentReason,
          evidenceMessageIndexes: carriedEvidenceIndexes,
          ...(lockedSegments.length > 0 ? { lockedSegments } : {}),
          ...(confirmedLines.length > 0 ? { confirmedLines } : {}),
        });
        const retryResult = await this.callReflectionRoute(
          input.routeId,
          input.jobId,
          attempt + 1,
          retryMessages,
          "json",
        );
        promptTokens = addNullable(promptTokens, retryResult.promptTokens);
        completionTokens = addNullable(
          completionTokens,
          retryResult.completionTokens,
        );
        totalTokens = addNullable(totalTokens, retryResult.totalTokens);

        const retryParsed = parseReflectionResponse(retryResult.text);
        if (!retryParsed.ok) {
          return {
            kind: "rejected",
            code: retryParsed.code,
            reason: retryParsed.reason,
            promptTokens,
            completionTokens,
            totalTokens,
          };
        }
        const effectiveParsed =
          retryParsed.value.decision === "update" &&
          retryParsed.value.evidenceMessageIndexes.length === 0 &&
          carriedEvidenceIndexes.length > 0
            ? {
                ...retryParsed.value,
                evidenceMessageIndexes: [...carriedEvidenceIndexes],
              }
            : retryParsed.value;
        const retryCheck = validateReflectionCandidate({
          previousMarkdown: input.previousMarkdown,
          parsed: effectiveParsed,
          maxChars: input.maxChars,
          ...(input.validMessageIndexes === undefined
            ? {}
            : { validMessageIndexes: input.validMessageIndexes }),
          ...(input.requireEvidence === undefined
            ? {}
            : { requireEvidence: input.requireEvidence }),
          ...(input.crossChatCatalog === undefined
            ? {}
            : { crossChatCatalog: input.crossChatCatalog }),
        });
        if (retryCheck.outcome === "no_change") {
          return {
            kind: "no_change",
            reason: retryCheck.reason,
            promptTokens,
            completionTokens,
            totalTokens,
          };
        }
        if (retryCheck.outcome === "accepted") {
          return {
            kind: "accepted",
            reason: retryCheck.reason,
            normalizedMarkdown: retryCheck.normalizedMarkdown,
            evidenceMessageIndexes: retryCheck.evidenceMessageIndexes,
            promptTokens,
            completionTokens,
            totalTokens,
          };
        }
        if (retryCheck.outcome === "over_limit") {
          currentCandidate = retryCheck.candidateMarkdown;
          currentCharCount = retryCheck.charCount;
          currentReason = effectiveParsed.reason || currentReason;
          lastRejectReason = retryCheck.reason;
          continue;
        }
        return {
          kind: "rejected",
          code:
            retryCheck.outcome === "cross_chat_leak"
              ? "cross_chat_leak"
              : retryCheck.code,
          reason: retryCheck.reason,
          promptTokens,
          completionTokens,
          totalTokens,
        };
      }
      return {
        kind: "rejected",
        code: "over_limit",
        reason: lastRejectReason,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }

    // Cross-chat leak: perform 1 bounded self-correction retry.
    const retryMessages = buildCrossChatLeakRetryMessages({
      previousMessages: input.baseMessages,
      candidateMarkdown: firstCheck.candidateMarkdown,
      category: firstCheck.category,
      maxChars: input.maxChars,
    });
    const second = await this.callReflectionRoute(
      input.routeId,
      input.jobId,
      2,
      retryMessages,
      "json",
    );
    promptTokens = addNullable(promptTokens, second.promptTokens);
    completionTokens = addNullable(completionTokens, second.completionTokens);
    totalTokens = addNullable(totalTokens, second.totalTokens);

    const secondParsed = parseReflectionResponse(second.text);
    if (!secondParsed.ok) {
      return {
        kind: "rejected",
        code: secondParsed.code,
        reason: secondParsed.reason,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }
    const secondCheck = validateReflectionCandidate({
      previousMarkdown: input.previousMarkdown,
      parsed: secondParsed.value,
      maxChars: input.maxChars,
      ...(input.validMessageIndexes === undefined
        ? {}
        : { validMessageIndexes: input.validMessageIndexes }),
      ...(input.requireEvidence === undefined
        ? {}
        : { requireEvidence: input.requireEvidence }),
      ...(input.crossChatCatalog === undefined
        ? {}
        : { crossChatCatalog: input.crossChatCatalog }),
    });
    if (secondCheck.outcome === "no_change") {
      return {
        kind: "no_change",
        reason: secondCheck.reason,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }
    if (secondCheck.outcome === "accepted") {
      return {
        kind: "accepted",
        reason: secondCheck.reason,
        normalizedMarkdown: secondCheck.normalizedMarkdown,
        evidenceMessageIndexes: secondCheck.evidenceMessageIndexes,
        promptTokens,
        completionTokens,
        totalTokens,
      };
    }
    return {
      kind: "rejected",
      code:
        secondCheck.outcome === "over_limit"
          ? "over_limit"
          : secondCheck.outcome === "cross_chat_leak"
            ? "cross_chat_leak"
            : secondCheck.code,
      reason: secondCheck.reason,
      promptTokens,
      completionTokens,
      totalTokens,
    };
  }

  private async callReflectionRoute(
    routeId: string,
    jobId: string,
    agentTurn: number,
    messages: readonly AiChatMessage[],
    outputFormat: "text" | "json",
  ): Promise<{
    text: string;
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  }> {
    const result = await this.routing.execute({
      executionId: null,
      nodeId: "role-memory-reflection",
      routeId,
      purpose: "memory-reflection",
      backgroundOperationId: jobId,
      agentTurn,
      messages,
      maxOutputTokens: reflectionMaxOutputTokens,
      temperature: 0.1,
      maxOutputCharacters: reflectionMaxOutputCharacters,
      outputFormat,
      protectedPrompt: null,
      allowImageDegrade: false,
      sessionAffinityKey: sha256(["memory-reflection", jobId].join("\u0000")),
    });
    if (result.status === "failed") {
      throw new RoleMemoryError(
        result.code,
        `反思 AI 调用失败（${result.code}）。`,
        502,
      );
    }
    return {
      text: result.text,
      promptTokens: result.diagnostics?.promptTokens ?? null,
      completionTokens: result.diagnostics?.completionTokens ?? null,
      totalTokens: result.diagnostics?.totalTokens ?? null,
    };
  }
}

function addNullable(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}
