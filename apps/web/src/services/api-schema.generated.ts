/* eslint-disable */
// AUTO-GENERATED from contracts/openapi.yaml by scripts/generate-web-api-types.mjs.
// Do not edit manually; run `pnpm contracts:web-types` to regenerate.

export interface components {
  schemas: {
    TaskSchedule:
      | {
          kind: "once";
          scheduledAt: string;
        }
      | {
          kind: "recurring";
          startsAt: string;
          rule:
            | {
                type: "daily";
                localTime: string;
              }
            | {
                type: "weekly";
                weekdays: Array<number>;
                localTime: string;
              }
            | {
                type: "monthly";
                dayOfMonth: number | "last";
                localTime: string;
              }
            | {
                type: "interval";
                everyMinutes: number;
              };
          end:
            | {
                kind: "never";
              }
            | {
                kind: "until";
                until: string;
              }
            | {
                kind: "count";
                count: number;
              };
        };
    MemeCollection: {
      id: string;
      name: string;
      description: string;
      version: number;
      count: number;
      coverMemeId: string | null;
      effectiveCoverMemeId: string | null;
      createdAt?: string;
      updatedAt?: string;
    };
    MemeCollectionWrite: {
      name: string;
      description?: string;
      coverMemeId?: string | null;
      expectedVersion?: number;
    };
    MemeFilter: {
      query?: string;
      enabled?: boolean;
      status?: "pending" | "processing" | "succeeded" | "failed";
      collection?: string;
    };
    MemeSelectionItem: {
      id: string;
      expectedVersion: number;
    };
    MemeBatchAction:
      | {
          type: "move";
          collectionId: string | null;
        }
      | {
          type: "enable";
          enabled: boolean;
        }
      | {
          type: "delete";
        };
    MemeBatchRequest: {
      items: Array<components["schemas"]["MemeSelectionItem"]>;
      action: components["schemas"]["MemeBatchAction"];
    };
    MemeBatchResult: {
      id: string;
      status: "succeeded" | "conflict" | "missing";
      version?: number;
    };
    DataRetentionInput: {
      executionDetailDays: number;
      expectedVersion: number;
    };
    MemorySettingsInput: {
      enabled: boolean;
      protocol: "ollama" | "openai-compatible";
      baseUrl: string;
      model: string;
      dimensions: number;
      precision?: "float32" | "float16";
      retentionDays?: number;
      modelVersion: string;
      queryPrefix?: string;
      timeoutSeconds?: number;
      expectedVersion: number;
      secret?: string;
    };
    MemorySearchInput: {
      query: string;
      from?: string;
      to?: string;
      senderId?: string;
    };
    MemoryChatInput: {
      enabled: boolean;
      expectedVersion: number;
    };
    MemoryJobPage: {
      data: Array<components["schemas"]["MemoryJobStatus"]>;
      page: {
        nextCursor: string | null;
      };
    };
    MemoryJobStatus: {
      id: string;
      status:
        | "queued"
        | "running"
        | "paused"
        | "succeeded"
        | "failed"
        | "cancelled"
        | "superseded";
      version: number;
      chat_id?: string;
      chat_name?: string | null;
      model?: string;
      generation_id?: string;
      request_key?: string | null;
      range_from?: string | null;
      range_to?: string | null;
      cursor_index?: string;
      through_index?: string;
      auto_retries?: number;
      next_attempt_at?: string;
      error_code?: string | null;
      error_detail?: {
        kind?: "timeout" | "network" | "http" | "response";
        httpStatus?: number;
        upstreamRequestId?: string;
        upstreamCode?: string;
        elapsedMs?: number;
        timeoutMs?: number;
        at?: string;
      } | null;
      progress: components["schemas"]["MemoryJobProgress"];
    };
    MemoryJobProgress: {
      scope: "full" | "remaining" | null;
      total: number;
      processed: number;
      removed: number;
      remaining: number;
      percent: number | null;
      lastProgressAt: string | null;
      generatedAt: string;
      estimate: {
        status:
          | "available"
          | "warming"
          | "waiting"
          | "stalled"
          | "paused"
          | "failed"
          | "cancelled"
          | "succeeded"
          | "superseded";
        messagesPerMinute: number | null;
        remainingSeconds: number | null;
        estimatedCompletionAt: string | null;
      };
    };
    MemoryJobInput: {
      generationId: string;
      requestKey: string;
      from?: string;
      to?: string;
    };
    MemoryJobAction: {
      action: "pause" | "resume" | "cancel";
      expectedVersion: number;
    };
    NetworkSettingsUpdate: {
      trustedFakeIpHosts: Array<string>;
      expectedVersion: number;
    };
    NetworkSettingsView: {
      trustedFakeIpHosts: Array<string>;
      version: number;
      updatedAt: string;
    };
    ImageInputSettingsUpdate: {
      enabled: boolean;
      includeAttachments: boolean;
      includeLinkPreviewImages: boolean;
      maxCurrentAttachments: number;
      maxHistoryImages: number;
      maxTotalImages: number;
      maxImageBytes: number;
      maxTotalBytes: number;
      fetchTimeoutMs: number;
      detail: "low" | "high" | "auto";
      expectedVersion: number;
    };
    ImageInputSettingsView: {
      enabled: boolean;
      includeAttachments: boolean;
      includeLinkPreviewImages: boolean;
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
    };
    AgentSettingsUpdate: {
      maxToolCalls: number;
      maxToolOutputCharacters: number;
      maxToolDurationMs: number;
      expectedVersion: number;
    };
    AgentSettingsView: {
      maxToolCalls: number;
      maxToolOutputCharacters: number;
      maxToolDurationMs: number;
      source: "defaults" | "database";
      version: number;
      updatedAt: string | null;
    };
    WebSearchSettingsUpdate: {
      maxAttempts: number;
      attemptTimeoutMs: number;
      retryDelayMs: number;
      maxResults: number;
      failurePolicy: "mode-default" | "fail" | "continue";
      sourceDisplay?: "full" | "compact" | "hidden";
      expectedVersion: number;
    };
    WebSearchSettingsView: {
      maxAttempts: number;
      attemptTimeoutMs: number;
      retryDelayMs: number;
      maxResults: number;
      failurePolicy: "mode-default" | "fail" | "continue";
      sourceDisplay: "full" | "compact" | "hidden";
      source: "defaults" | "database";
      version: number;
      updatedAt: string | null;
    };
    ConversationContextSettingsUpdate: {
      includeFromMe?: boolean;
      baseMessageWindow: number;
      redundancyMessageWindow: number;
      characterLimit: number;
      orderingDelayMs?: number;
      expectedVersion: number;
    };
    ConversationContextSettingsView: {
      includeFromMe: boolean;
      baseMessageWindow: number;
      redundancyMessageWindow: number;
      characterLimit: number;
      orderingDelayMs: number;
      source: "defaults" | "database";
      version: number;
      updatedAt: string | null;
    };
    AiRouteTrace: {
      id: string;
      executionId: string | null;
      backgroundOperationId: string | null;
      purpose: "workflow-reply" | "image-summary";
      nodeId: string;
      routeId: string;
      routeName: string | null;
      routeVersion: number | null;
      agentTurn: number;
      phase: "standard" | "image-original" | "image-degraded";
      requestRequirements: {
        hasImages: boolean;
        allowImageDegrade: boolean;
        requiresTools: boolean;
        webSearch: string | null;
      };
      fallbackEnabled: boolean | null;
      maxRounds: number | null;
      candidateDecisions: Array<{
        providerId: string;
        providerName: string | null;
        providerVersion: number | null;
        model: string | null;
        configuredPosition: number;
        round: number | null;
        sequence: number | null;
        decision: "eligible" | "excluded" | "skipped" | "attempted";
        reason: string;
        healthState: string | null;
        imageInputConfigured: boolean | null;
        imageInputProbe: string | null;
      }>;
      terminalStatus: "succeeded" | "failed";
      terminalCode: string | null;
      durationMs: number;
      createdAt: string;
    };
    InboundEventSummary: {
      id: string;
      provider: string;
      eventId: string;
      correlationId: string;
      eventType: string;
      ingestionStatus: "accepted" | "ignored" | "completed" | "failed";
      automationOutcome:
        | "unsupported-event"
        | "chat-not-monitored"
        | "evaluation-pending"
        | "evaluation-expired"
        | "reconciled-late"
        | "not-evaluated"
        | "no-active-triggers"
        | "no-trigger-match"
        | "matched";
      source: "webhook" | "reconcile";
      replyWake?: {
        status:
          | "resolved"
          | "unmatched"
          | "ambiguous"
          | "unavailable"
          | "from-me"
          | "no-reference"
          | "lookup-error";
        decision: "ordinary" | "reply" | "blocked" | "not-applicable" | null;
      };
      receivedAt: string;
    };
    PasswordInput: {
      password: string;
    };
    DataExportScope: {
      chatId: string;
      sentFrom: string;
      sentTo: string;
      types: Array<"messages" | "executions">;
    };
    DataExportConfirmation: {
      expectedRecordCount: number;
      expectedSnapshotAt: string;
    };
    AiProviderConfiguration: {
      name: string;
      apiKind: "chat-completions" | "responses";
      baseUrl: string;
      model: string;
      secret?: string;
      parameters?: {
        [key: string]: string | number | boolean;
      };
      requestTimeoutMs?: number;
      reasoningEffort?:
        | "default"
        | "none"
        | "minimal"
        | "low"
        | "medium"
        | "high"
        | "xhigh"
        | "max";
      reasoningPassthrough?: "disabled" | "same-provider";
      toolSchemaMode?: "strict" | "compatible";
      sessionAffinity?: "disabled" | "session-id-header";
      enabled?: boolean;
      capabilities?: {
        functionCalling: boolean;
        hostedWebSearch: boolean;
        imageInput: boolean;
      };
    };
    AiUsageMetrics: {
      requestCount: number;
      succeededRequestCount: number;
      failedRequestCount: number;
      promptTokens: number;
      completionTokens: number;
      reasoningTokens: number;
      totalTokens: number;
      cachedPromptTokens: number | null;
      cacheEligiblePromptTokens: number;
      cacheHitRate: number | null;
      cacheDataCoverage: number | null;
    };
    AiUsageReport: {
      generatedAt: string;
      timeZone: string;
      hours: 1 | 6 | 12 | 24 | 48;
      bucketMinutes: 1 | 5 | 15 | 30;
      providers: Array<{
        id: string;
        name: string;
      }>;
      periods: Array<{
        providerId: string;
        providerName: string;
        today: components["schemas"]["AiUsageMetrics"];
        week: components["schemas"]["AiUsageMetrics"];
        month: components["schemas"]["AiUsageMetrics"];
      }>;
      series: Array<{
        bucketStart: string;
        providers: Array<
          components["schemas"]["AiUsageMetrics"] & {
            providerId: string;
          }
        >;
      }>;
    };
    AiRouteConfiguration: {
      name: string;
      providerIds?: Array<string>;
      fallbackEnabled?: boolean;
      retryPolicy?: {
        maxRounds?: number;
        initialDelayMs?: number;
      };
      degradePolicy?: {
        failureThreshold?: number;
        cooldownMs?: number;
      };
      enabled?: boolean;
    };
    VersionedEnabled: {
      enabled: boolean;
      expectedVersion: number;
    };
    TriggerConditions: {
      chatIds?: Array<string>;
      senderIds?: Array<string>;
      contentTypes?: Array<"text" | "attachment" | "mixed" | "unknown">;
      text?: null | {
        kind: "keyword" | "prefix" | "regex";
        value: string;
        caseSensitive?: boolean;
      };
      voice?: boolean;
      directSkipText?: boolean;
      timeWindow?: null | {
        timeZone: string;
        daysOfWeek: Array<
          | "monday"
          | "tuesday"
          | "wednesday"
          | "thursday"
          | "friday"
          | "saturday"
          | "sunday"
        >;
        start: string;
        end: string;
      };
    };
    TriggerView: {
      id: string;
      name: string;
      workflowId: string;
      workflowVersionId: string;
      workflowVersion: number;
      conditions: components["schemas"]["TriggerConditions"];
      includeFromMe: boolean;
      enabled: boolean;
      conflictingTriggerIds: Array<string>;
      createdAt: string;
      updatedAt: string;
    };
    CreateTrigger: {
      name: string;
      workflowId: string;
      workflowVersion: number;
      conditions: components["schemas"]["TriggerConditions"];
      includeFromMe?: false;
      enabled?: boolean;
    };
    UpdateTrigger: {
      name: string;
      conditions: components["schemas"]["TriggerConditions"];
      includeFromMe?: false;
    };
    TriggerPreview: {
      conditions: components["schemas"]["TriggerConditions"];
      includeFromMe?: boolean;
      sample: {
        providerChatId: string;
        senderId: string | null;
        sentAt?: string;
        contentType: "text" | "attachment" | "mixed" | "unknown";
        text: string | null;
        isFromMe?: boolean;
        replyTarget?:
          | "none"
          | "same-workflow"
          | "other-workflow"
          | "participant"
          | "unknown";
      };
    };
  };
}

export interface paths {
  "/invite/og-cover.png": {
    get: {
      response: Blob | string;
    };
  };
  "/invite/brand-icon.png": {
    get: {
      response: Blob | string;
    };
  };
  "/invite/{token}": {
    get: {
      params: { token: string };
      response: Blob | string;
    };
  };
  "/invite/{token}/contact.vcf": {
    get: {
      params: { token: string };
      response: Blob | string;
    };
  };
  "/api/v1/public/invites/{token}/claim": {
    post: {
      params: { token: string };
      body: {
        name: string;
      };
      response: void;
    };
  };
  "/api/v1/invites/settings": {
    get: {
      response: void;
    };
    put: {
      body: {
        enabled: boolean;
        publicBaseUrl: string | null;
        botImessageAddress: string | null;
        botDisplayName: string;
        vcardName?: string | null;
        botTagline: string;
        botAvatarDataUrl: string | null;
        privacyNotice: string;
        welcomeMessageTemplate: string;
        brandFooterText: string;
        brandFooterUrl: string | null;
        defaultExpiryHours: number;
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/invites": {
    get: {
      query?: {
        status?: "pending" | "activated" | "revoked" | "expired";
        limit?: number;
      };
      response: void;
    };
    post: {
      body: {
        label?: string | null;
        workflowId: string;
        triggerId?: string | null;
        enableLongTermMemory?: boolean;
        expiresInHours?: number;
      };
      response: void;
    };
  };
  "/api/v1/invites/{inviteId}": {
    delete: {
      params: { inviteId: string };
      response: void;
    };
  };
  "/api/v1/invites/{inviteId}/revoke": {
    post: {
      params: { inviteId: string };
      response: void;
    };
  };
  "/api/v1/invites/{inviteId}/retry-welcome": {
    post: {
      params: { inviteId: string };
      response: void;
    };
  };
  "/api/v1/plugins/image-export-targets": {
    get: {
      response: void;
    };
  };
  "/api/v1/executions/{executionId}/generated-images": {
    get: {
      params: { executionId: string };
      response: void;
    };
  };
  "/api/v1/executions/{executionId}/generated-images/{artifactId}/content": {
    get: {
      params: { executionId: string; artifactId: string };
      response: Blob | string;
    };
  };
  "/api/v1/messages/{messageId}": {
    get: {
      params: { messageId: string };
      response: void;
    };
  };
  "/api/v1/plugins/attachment-targets": {
    get: {
      response: void;
    };
  };
  "/api/v1/scheduled-tasks": {
    get: {
      response: void;
    };
  };
  "/api/v1/scheduled-tasks/{taskId}": {
    get: {
      params: { taskId: string };
      response: void;
    };
    patch: {
      params: { taskId: string };
      body: unknown | unknown | unknown;
      response: void;
    };
    delete: {
      params: { taskId: string };
      body: {
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/scheduled-tasks/{taskId}/cancel": {
    post: {
      params: { taskId: string };
      body: {
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/scheduled-tasks/preview": {
    post: {
      body: {
        schedule: components["schemas"]["TaskSchedule"];
        timeZone: string;
        consumedCount?: number;
      };
      response: void;
    };
  };
  "/api/v1/scheduled-tasks/{taskId}/pause": {
    post: {
      params: { taskId: string };
      body: {
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/scheduled-tasks/{taskId}/resume": {
    post: {
      params: { taskId: string };
      body: {
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/scheduled-tasks/{taskId}/skip-next": {
    post: {
      params: { taskId: string };
      body: {
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/settings/scheduled-tasks": {
    get: {
      response: void;
    };
    put: {
      body: {
        paused: boolean;
        pendingLimit: number;
        catchupMinutes: number;
        retentionDays?: number;
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/settings/idle": {
    get: {
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}/idle-history": {
    get: {
      params: { workflowId: string };
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}/idle-preview": {
    get: {
      params: { workflowId: string };
      response: void;
    };
  };
  "/api/v1/settings/plugins": {
    get: {
      response: void;
    };
    put: {
      body: {
        catalogueCharacters: number;
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/settings/network": {
    get: {
      response: {
        data?: components["schemas"]["NetworkSettingsView"];
      };
    };
    put: {
      body: components["schemas"]["NetworkSettingsUpdate"];
      response: {
        data?: components["schemas"]["NetworkSettingsView"];
      };
    };
  };
  "/api/v1/executions/{executionId}/source-message": {
    get: {
      params: { executionId: string };
      response: void;
    };
  };
  "/api/v1/executions/{executionId}/image-inputs/{imageInputId}/source": {
    get: {
      params: { executionId: string; imageInputId: string };
      response: void;
    };
  };
  "/api/v1/executions/{executionId}/image-inputs/{imageInputId}/preview": {
    get: {
      params: { executionId: string; imageInputId: string };
      response: Blob | string;
    };
  };
  "/api/v1/meme-collections": {
    get: {
      response: {
        data?: {
          items?: Array<components["schemas"]["MemeCollection"]>;
          total?: number;
          unclassified?: number;
        };
      };
    };
    post: {
      body: components["schemas"]["MemeCollectionWrite"];
      response: {
        data?: components["schemas"]["MemeCollection"];
      };
    };
  };
  "/api/v1/meme-collections/{id}": {
    put: {
      params: { id: string };
      body: components["schemas"]["MemeCollectionWrite"] & unknown;
      response: {
        data?: components["schemas"]["MemeCollection"];
      };
    };
    delete: {
      params: { id: string };
      body: {
        expectedVersion: number;
      };
      response: {
        data?: {
          deleted?: boolean;
        };
      };
    };
  };
  "/api/v1/memes/selection": {
    post: {
      body: components["schemas"]["MemeFilter"];
      response: {
        data?: {
          items?: Array<components["schemas"]["MemeSelectionItem"]>;
        };
      };
    };
  };
  "/api/v1/memes/batch": {
    post: {
      body: components["schemas"]["MemeBatchRequest"];
      response: {
        data?: {
          items?: Array<components["schemas"]["MemeBatchResult"]>;
        };
      };
    };
  };
  "/api/v1/meme-deliveries/{id}/thumbnail": {
    get: {
      params: { id: string };
      response: void;
    };
  };
  "/api/v1/memes": {
    get: {
      query?: {
        sort?:
          "newest" | "oldest" | "most-used" | "least-used" | "recently-used";
      };
      response: void;
    };
    post: {
      body: FormData;
      response: void;
    };
  };
  "/api/v1/memes/{id}": {
    get: {
      params: { id: string };
      response: void;
    };
    put: {
      params: { id: string };
      body: {
        expectedVersion: number;
        name: string;
        description?: string;
        tags?: Array<string>;
        collectionId?: string | null;
        summary?: string;
        enabled?: boolean;
      };
      response: void;
    };
    delete: {
      params: { id: string };
      body: {
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/memes/{id}/thumbnail": {
    get: {
      params: { id: string };
      response: void;
    };
  };
  "/api/v1/memes/{id}/file": {
    get: {
      params: { id: string };
      response: void;
    };
  };
  "/api/v1/memes/{id}/summary": {
    post: {
      params: { id: string };
      body: {
        expectedVersion: number;
        candidate?: boolean;
      };
      response: void;
    };
  };
  "/api/v1/memes/{id}/summary/adopt": {
    post: {
      params: { id: string };
      body: {
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/meme-deliveries": {
    get: {
      response: void;
    };
  };
  "/api/v1/meme-deliveries/{id}/retry": {
    post: {
      params: { id: string };
      response: void;
    };
  };
  "/api/v1/meme-deliveries/{id}/close": {
    post: {
      params: { id: string };
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}/bot-identity": {
    get: {
      params: { workflowId: string };
      response: void;
    };
    put: {
      params: { workflowId: string };
      body: {
        nickname: string;
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/bot-attributions": {
    get: {
      query?: { workflowId?: string };
      response: void;
    };
  };
  "/api/v1/bot-attributions/backfill": {
    post: {
      body: {
        workflowId?: string;
      };
      response: void;
    };
  };
  "/api/v1/bot-attributions/{jobId}/retry": {
    post: {
      params: { jobId: string };
      response: void;
    };
  };
  "/api/v1/chats/{chatId}/bot-identity/rebuild": {
    post: {
      params: { chatId: string };
      body: {
        target?: "memory";
      };
      response: void;
    };
  };
  "/api/v1/ai/memory/settings": {
    get: {
      response: void;
    };
    put: {
      body: components["schemas"]["MemorySettingsInput"];
      response: void;
    };
  };
  "/api/v1/ai/memory/probe": {
    post: {
      body: components["schemas"]["MemorySettingsInput"];
      response: void;
    };
  };
  "/api/v1/ai/memory/purge": {
    post: {
      response: void;
    };
  };
  "/api/v1/memory/health": {
    get: {
      response: void;
    };
  };
  "/api/v1/memory/repair": {
    post: {
      response: void;
    };
  };
  "/api/v1/chats/{chatId}/memory/repair": {
    post: {
      params: { chatId: string };
      response: void;
    };
  };
  "/api/v1/system/data-retention": {
    get: {
      response: void;
    };
    put: {
      body: components["schemas"]["DataRetentionInput"];
      response: void;
    };
  };
  "/api/v1/chats/{chatId}/memory": {
    get: {
      params: { chatId: string };
      response: void;
    };
    put: {
      params: { chatId: string };
      body: components["schemas"]["MemoryChatInput"];
      response: void;
    };
  };
  "/api/v1/chats/{chatId}/memory/search": {
    post: {
      params: { chatId: string };
      body: components["schemas"]["MemorySearchInput"];
      response: void;
    };
  };
  "/api/v1/chats/{chatId}/memory/jobs": {
    get: {
      params: { chatId: string };
      query?: { limit?: number; cursor?: string };
      response: components["schemas"]["MemoryJobPage"];
    };
    post: {
      params: { chatId: string };
      body: components["schemas"]["MemoryJobInput"];
      response: void;
    };
  };
  "/api/v1/memory/jobs": {
    get: {
      query?: { limit?: number; cursor?: string };
      response: components["schemas"]["MemoryJobPage"];
    };
  };
  "/api/v1/memory/jobs/{jobId}": {
    get: {
      params: { jobId: string };
      response: {
        data?: components["schemas"]["MemoryJobStatus"];
      };
    };
  };
  "/api/v1/memory/jobs/{jobId}/actions": {
    post: {
      params: { jobId: string };
      body: components["schemas"]["MemoryJobAction"];
      response: void;
    };
  };
  "/api/v1/memory/retrievals/{id}/sources/{ref}": {
    get: {
      params: { id: string; ref: string };
      response: void;
    };
  };
  "/health/live": {
    get: {
      response: void;
    };
  };
  "/health/ready": {
    get: {
      response: void;
    };
  };
  "/api/v1/auth/session": {
    get: {
      response: void;
    };
    post: {
      body: components["schemas"]["PasswordInput"];
      response: void;
    };
    delete: {
      response: void;
    };
  };
  "/api/v1/auth/sensitive": {
    post: {
      body: components["schemas"]["PasswordInput"];
      response: void;
    };
  };
  "/api/v1/integrations/bluebubbles": {
    get: {
      response: void;
    };
    put: {
      body: {
        serverUrl: string;
        accessToken?: string;
        webhookSecret?: string;
        sendMethod: "private-api" | "apple-script";
        requestTimeoutMs: number;
        linkPreviewEnabled?: boolean;
        openGraphFallbackEnabled?: boolean;
        openGraphTimeoutMs?: number;
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/integrations/bluebubbles/test": {
    post: {
      response: void;
    };
  };
  "/api/v1/asr/providers": {
    get: {
      response: void;
    };
    post: {
      body: {
        name: string;
        protocol: "dashscope";
        endpoint: string;
        model: string;
        requestFormat?: "auto" | "input-audio" | "audio";
        apiKey: string;
        polish: boolean;
        requestTimeoutMs: number;
        maxAudioBytes: number;
        vocabulary?: Array<string>;
        enabled: boolean;
      };
      response: void;
    };
  };
  "/api/v1/asr/providers/{providerId}": {
    put: {
      params: { providerId: string };
      body: {
        name: string;
        protocol: "dashscope";
        endpoint: string;
        model: string;
        requestFormat?: "auto" | "input-audio" | "audio";
        apiKey?: string;
        polish: boolean;
        requestTimeoutMs: number;
        maxAudioBytes: number;
        vocabulary?: Array<string>;
        enabled: boolean;
        expectedVersion: number;
      };
      response: void;
    };
    delete: {
      params: { providerId: string };
      response: void;
    };
  };
  "/api/v1/asr/providers/{providerId}/test": {
    post: {
      params: { providerId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/workflows/{workflowId}": {
    get: {
      params: { workflowId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/workflows/{workflowId}/settings": {
    put: {
      params: { workflowId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/workflows/{workflowId}/documents": {
    get: {
      params: { workflowId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/documents/{documentId}": {
    put: {
      params: { documentId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/documents/{documentId}/versions": {
    get: {
      params: { documentId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/documents/{documentId}/rollback": {
    post: {
      params: { documentId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/documents/{documentId}/clear": {
    post: {
      params: { documentId: string };
      response: void;
    };
  };
  "/api/v1/role-memory/workflows/{workflowId}/reflect": {
    post: {
      params: { workflowId: string };
      response: void;
    };
  };
  "/api/v1/audit-events": {
    get: {
      query?: { limit?: number; cursor?: string };
      response: void;
    };
  };
  "/api/v1/webhooks/bluebubbles": {
    post: {
      query?: { token?: string };
      body: unknown;
      response: void;
    };
  };
  "/api/v1/inbound-events": {
    get: {
      query?: {
        limit?: number;
        cursor?: string;
        source?: "webhook" | "reconcile";
      };
      response: {
        data: Array<components["schemas"]["InboundEventSummary"]>;
        page: {
          nextCursor: string | null;
        };
      };
    };
  };
  "/api/v1/chats": {
    get: {
      query?: { limit?: number; cursor?: string };
      response: void;
    };
  };
  "/api/v1/chats/{chatId}/messages": {
    get: {
      params: { chatId: string };
      query?: { limit?: number; cursor?: string };
      response: void;
    };
  };
  "/api/v1/chats/{chatId}/participants": {
    get: {
      params: { chatId: string };
      response: void;
    };
    put: {
      params: { chatId: string };
      body: {
        expectedVersion: number;
        identities: Array<{
          senderId: string;
          realName: string | null;
          nickname: string | null;
          memoryAdmin?: boolean;
        }>;
      };
      response: void;
    };
  };
  "/api/v1/chats/{chatId}": {
    delete: {
      params: { chatId: string };
      query?: { expectedVersion: number };
      response: void;
    };
  };
  "/api/v1/chat-monitoring": {
    get: {
      query?: { limit?: number; cursor?: string };
      response: void;
    };
  };
  "/api/v1/chat-monitoring/{chatId}": {
    patch: {
      params: { chatId: string };
      body: {
        enabled: boolean;
        expectedVersion: number;
      };
      response: void;
    };
  };
  "/api/v1/messages/search": {
    get: {
      query?: {
        limit?: number;
        cursor?: string;
        chatId?: string;
        q?: string;
        senderId?: string;
        sentFrom?: string;
        sentTo?: string;
      };
      response: void;
    };
  };
  "/api/v1/messages/{messageId}/media": {
    get: {
      params: { messageId: string };
      response: void;
    };
  };
  "/api/v1/messages/{messageId}/image": {
    get: {
      params: { messageId: string };
      query?: { attachmentRef: string };
      response: void;
    };
  };
  "/api/v1/messages/{messageId}/audio": {
    get: {
      params: { messageId: string };
      query?: { attachmentIndex: number };
      response: void;
    };
  };
  "/api/v1/exports": {
    get: {
      query?: { limit?: number; cursor?: string };
      response: void;
    };
  };
  "/api/v1/exports/preview": {
    post: {
      body: components["schemas"]["DataExportScope"];
      response: void;
    };
  };
  "/api/v1/exports/{exportId}/confirm": {
    post: {
      params: { exportId: string };
      body: components["schemas"]["DataExportConfirmation"];
      response: void;
    };
  };
  "/api/v1/exports/{exportId}/download": {
    get: {
      params: { exportId: string };
      response: Blob | string;
    };
  };
  "/api/v1/exports/{exportId}": {
    delete: {
      params: { exportId: string };
      response: void;
    };
  };
  "/api/v1/workflows": {
    get: {
      response: void;
    };
    post: {
      body: {
        name: string;
        definition: unknown;
      };
      response: void;
    };
  };
  "/api/v1/workflows/action-blocks": {
    get: {
      response: void;
    };
  };
  "/api/v1/workflows/schema": {
    get: {
      response: void;
    };
  };
  "/api/v1/workflows/schema/guide": {
    get: {
      response: void;
    };
  };
  "/api/v1/workflows/binding-catalog": {
    get: {
      response: void;
    };
  };
  "/api/v1/workflows/import/preview": {
    post: {
      body: {
        manifest: Record<string, unknown>;
        bindings?: {
          [key: string]: string;
        };
      };
      response: void;
    };
  };
  "/api/v1/workflows/import": {
    post: {
      body: {
        manifest: Record<string, unknown>;
        previewToken: string;
        bindings?: {
          [key: string]: string;
        };
        mode?: "create" | "new-version";
        targetWorkflowId?: string;
      };
      response: void;
    };
  };
  "/api/v1/workflows/validate": {
    post: {
      body: {
        name?: string;
        definition: unknown;
      };
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}": {
    delete: {
      params: { workflowId: string };
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}/versions": {
    get: {
      params: { workflowId: string };
      response: void;
    };
    post: {
      params: { workflowId: string };
      body: {
        definition: unknown;
      };
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}/versions/{version}/publish": {
    post: {
      params: { workflowId: string; version: number };
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}/versions/{version}/export": {
    get: {
      params: { workflowId: string; version: number };
      query?: { mode?: "portable" | "instance-bound" };
      response: void;
    };
  };
  "/api/v1/workflows/{workflowId}/enabled": {
    patch: {
      params: { workflowId: string };
      body: {
        enabled: boolean;
      };
      response: void;
    };
  };
  "/api/v1/triggers": {
    get: {
      response: {
        data: Array<components["schemas"]["TriggerView"]>;
      };
    };
  };
  "/api/v1/triggers/preview": {
    post: {
      body: components["schemas"]["TriggerPreview"];
      response: {
        data: {
          matched: boolean;
          matchSource?: "ordinary" | "voice" | "reply" | null;
          checks: Array<{
            field:
              | "chat"
              | "sender"
              | "contentType"
              | "text"
              | "timeWindow"
              | "isFromMe";
            matched: boolean;
          }>;
        };
      };
    };
  };
  "/api/v1/ai/search/status": {
    get: {
      response: void;
    };
  };
  "/api/v1/ai/agent/settings": {
    get: {
      response: {
        data: components["schemas"]["AgentSettingsView"];
      };
    };
    put: {
      body: components["schemas"]["AgentSettingsUpdate"];
      response: {
        data: components["schemas"]["AgentSettingsView"];
      };
    };
  };
  "/api/v1/ai/search/settings": {
    get: {
      response: {
        data: components["schemas"]["WebSearchSettingsView"];
      };
    };
    put: {
      body: components["schemas"]["WebSearchSettingsUpdate"];
      response: {
        data: components["schemas"]["WebSearchSettingsView"];
      };
    };
  };
  "/api/v1/ai/providers": {
    get: {
      response: void;
    };
    post: {
      body: components["schemas"]["AiProviderConfiguration"];
      response: void;
    };
  };
  "/api/v1/ai/usage": {
    get: {
      query?: { hours?: 1 | 6 | 12 | 24 | 48; timeZone?: string };
      response: {
        data: components["schemas"]["AiUsageReport"];
      };
    };
  };
  "/api/v1/ai/image-input/settings": {
    get: {
      response: {
        data: components["schemas"]["ImageInputSettingsView"];
      };
    };
    put: {
      body: components["schemas"]["ImageInputSettingsUpdate"];
      response: {
        data: components["schemas"]["ImageInputSettingsView"];
      };
    };
  };
  "/api/v1/ai/context/settings": {
    get: {
      response: {
        data: components["schemas"]["ConversationContextSettingsView"];
      };
    };
    put: {
      body: components["schemas"]["ConversationContextSettingsUpdate"];
      response: {
        data: components["schemas"]["ConversationContextSettingsView"];
      };
    };
  };
  "/api/v1/ai/providers/reorder": {
    put: {
      body: {
        providers: Array<{
          id: string;
          expectedVersion: number;
        }>;
      };
      response: void;
    };
  };
  "/api/v1/ai/providers/{providerId}": {
    get: {
      params: { providerId: string };
      response: void;
    };
    put: {
      params: { providerId: string };
      body: components["schemas"]["AiProviderConfiguration"] & {
        expectedVersion: number;
      };
      response: void;
    };
    delete: {
      params: { providerId: string };
      query?: { expectedVersion: number };
      response: void;
    };
  };
  "/api/v1/ai/providers/{providerId}/enabled": {
    patch: {
      params: { providerId: string };
      body: components["schemas"]["VersionedEnabled"];
      response: void;
    };
  };
  "/api/v1/ai/providers/{providerId}/test": {
    post: {
      params: { providerId: string };
      response: void;
    };
  };
  "/api/v1/ai/providers/{providerId}/health/reset": {
    post: {
      params: { providerId: string };
      response: void;
    };
  };
  "/api/v1/ai/routes": {
    get: {
      response: void;
    };
    post: {
      body: components["schemas"]["AiRouteConfiguration"];
      response: void;
    };
  };
  "/api/v1/ai/routes/{routeId}": {
    get: {
      params: { routeId: string };
      response: void;
    };
    put: {
      params: { routeId: string };
      body: components["schemas"]["AiRouteConfiguration"] & {
        expectedVersion: number;
      };
      response: void;
    };
    delete: {
      params: { routeId: string };
      query?: { expectedVersion: number };
      response: void;
    };
  };
  "/api/v1/ai/routes/{routeId}/enabled": {
    patch: {
      params: { routeId: string };
      body: components["schemas"]["VersionedEnabled"];
      response: void;
    };
  };
  "/api/v1/executions": {
    get: {
      query?: {
        limit?: number;
        cursor?: string;
        attention?: "unknown-outbound";
        status?: string;
      };
      response: void;
    };
  };
  "/api/v1/executions/{executionId}": {
    get: {
      params: { executionId: string };
      response: void;
    };
  };
  "/api/v1/executions/{executionId}/ai-attempts/{attemptId}/raw-request": {
    get: {
      params: { executionId: string; attemptId: string };
      response: void;
    };
  };
  "/api/v1/executions/{executionId}/ai-attempts/{attemptId}/raw-response": {
    get: {
      params: { executionId: string; attemptId: string };
      response: void;
    };
  };
  "/api/v1/executions/{executionId}/retry": {
    post: {
      params: { executionId: string };
      body: {
        allowDuplicateDelivery?: boolean;
        useLatestDefinition?: boolean;
      };
      response: void;
    };
  };
  "/api/v1/executions/recovery/close": {
    post: {
      response: {
        data: {
          closedCount: number;
        };
      };
    };
  };
  "/api/v1/executions/{executionId}/close": {
    post: {
      params: { executionId: string };
      response: void;
    };
  };
  "/api/v1/operations/status": {
    get: {
      response: void;
    };
  };
  "/api/v1/plugins": {
    get: {
      response: void;
    };
  };
  "/api/v1/plugins/imports": {
    post: {
      body: {
        url: string;
        ref?: string;
        directory?: string;
      };
      response: void;
    };
  };
  "/api/v1/plugins/imports/{id}": {
    get: {
      params: { id: string };
      response: void;
    };
  };
  "/api/v1/plugins/imports/{id}/inspect": {
    post: {
      params: { id: string };
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/packages": {
    get: {
      response: void;
    };
  };
  "/api/v1/plugins/packages/{packageName}": {
    get: {
      params: { packageName: string };
      response: void;
    };
    delete: {
      params: { packageName: string };
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/packages/{packageName}/instances": {
    post: {
      params: { packageName: string };
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/packages/{packageName}/rollback": {
    post: {
      params: { packageName: string };
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/imports/{id}/install-package": {
    post: {
      params: { id: string };
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/imports/{id}/install": {
    post: {
      params: { id: string };
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/connections/test": {
    post: {
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/{id}": {
    get: {
      params: { id: string };
      response: void;
    };
    put: {
      params: { id: string };
      body: Record<string, unknown>;
      response: void;
    };
    delete: {
      params: { id: string };
      body: Record<string, unknown>;
      response: void;
    };
  };
  "/api/v1/plugins/{id}/config": {
    put: {
      params: { id: string };
      body: {
        expectedVersion: number;
        connections: {
          [key: string]: Record<string, unknown>;
        };
        approved: Array<string>;
        disabledSkills: Array<string>;
        disabledTools: Array<string>;
        autoSyncTools?: boolean;
        toolOrdering?: {
          [key: string]: "chat" | "none";
        };
        toolRiskOverrides?: {
          [key: string]: "read" | "write" | "destructive";
        };
      };
      response: void;
    };
  };
  "/api/v1/plugins/{id}/content": {
    get: {
      params: { id: string };
      query?: { file: string };
      response: void;
    };
  };
  "/api/v1/plugin-authorizations": {
    get: {
      query?: { pluginId?: string; workflowId?: string; chatId?: string };
      response: void;
    };
    put: {
      body: {
        pluginId: string;
        workflowId: string;
        chatScope: "all" | "group" | "direct" | "chat";
        chatId?: string | null;
        allowRead?: boolean;
        allowWrite?: boolean;
        allowDestructive?: boolean;
        extraAllowedTools?: Array<string>;
        excludedTools?: Array<string>;
        enabled?: boolean;
      };
      response: void;
    };
  };
  "/api/v1/plugin-authorizations/{id}": {
    delete: {
      params: { id: string };
      response: void;
    };
  };
  "/api/v1/interaction-policies": {
    get: {
      query?: {
        workflowId?: string;
        capability?: "message" | "scheduled" | "role-memory" | "idle";
        chatId?: string;
      };
      response: void;
    };
    put: {
      body: {
        workflowId: string;
        capability: "message" | "scheduled" | "role-memory" | "idle";
        chatScope: "all" | "group" | "direct" | "chat";
        chatId?: string | null;
        enabled: boolean;
        config?: {
          [key: string]: unknown;
        };
      };
      response: void;
    };
  };
  "/api/v1/interaction-policies/{policyId}": {
    delete: {
      params: { policyId: string };
      response: void;
    };
  };
}

export type ApiSchema<K extends keyof components["schemas"]> =
  components["schemas"][K];
