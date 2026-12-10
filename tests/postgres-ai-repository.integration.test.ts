import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresAiRepository } from "../modules/ai/postgres-ai-repository.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.runIf(testDatabaseUrl !== undefined)("PostgresAiRepository", () => {
  let repository: PostgresAiRepository;
  let inspectionPool: Pool;

  beforeAll(() => {
    repository = new PostgresAiRepository(
      testDatabaseUrl ?? "",
      "fictional-test-encryption-key",
    );
    inspectionPool = new Pool({ connectionString: testDatabaseUrl });
  });

  afterAll(async () => {
    await Promise.all([repository.close(), inspectionPool.end()]);
  });

  it("defaults legacy providers to strict and persists mode through edits and version conflicts", async () => {
    const created = await repository.createProvider({
      name: `Mode ${randomUUID()}`,
      apiKind: "responses",
      baseUrl: "https://fixture.example.test/v1",
      model: "fictional",
      parameters: {},
      requestTimeoutMs: 5000,
      enabled: true,
    });
    if (created.status !== "ok") throw new Error("fixture");
    expect(created.value.toolSchemaMode).toBe("strict");
    const updated = await repository.updateProvider(
      created.value.id,
      created.value.version,
      { ...created.value, toolSchemaMode: "compatible" },
    );
    if (updated.status !== "ok") throw new Error("update");
    expect(updated.value.toolSchemaMode).toBe("compatible");
    expect(
      (await repository.getProvider(created.value.id))?.toolSchemaMode,
    ).toBe("compatible");
    expect(
      (await repository.listProviders()).find((p) => p.id === created.value.id)
        ?.toolSchemaMode,
    ).toBe("compatible");
    expect(
      (
        await repository.updateProvider(
          created.value.id,
          created.value.version,
          { ...created.value, toolSchemaMode: "strict" },
        )
      ).status,
    ).toBe("conflict");
    const disabled = await repository.setProviderEnabled(
      created.value.id,
      updated.value.version,
      false,
    );
    expect(disabled).toMatchObject({
      status: "ok",
      value: { toolSchemaMode: "compatible" },
    });
    expect(
      await repository.updateProviderCapabilityProbe(created.value.id, {
        functionCalling: "verified",
        hostedWebSearch: "unknown",
        checkedAt: null,
      }),
    ).toMatchObject({ toolSchemaMode: "compatible" });
    const column = await inspectionPool.query<{ column_default: string }>(
      "SELECT column_default FROM information_schema.columns WHERE table_name='ai_providers' AND column_name='tool_schema_mode'",
    );
    expect(column.rows[0]?.column_default).toContain("strict");
  });

  it("persists provider order, current route configuration, and health independently", async () => {
    const suffix = randomUUID();
    const primary = await repository.createProvider({
      name: `Primary ${suffix}`,
      apiKind: "chat-completions",
      baseUrl: "https://primary.example.test/v1",
      model: "fictional-primary",
      secretRef: "FICTIONAL_PRIMARY_KEY",
      parameters: {},
      requestTimeoutMs: 5_000,
      reasoningPassthrough: "same-provider",
      sessionAffinity: "session-id-header",
      enabled: true,
    });
    const backup = await repository.createProvider({
      name: `Backup ${suffix}`,
      apiKind: "responses",
      baseUrl: "https://backup.example.test/v1",
      model: "fictional-backup",
      secretRef: "FICTIONAL_BACKUP_KEY",
      parameters: { top_p: 0.8 },
      requestTimeoutMs: 5_000,
      enabled: true,
    });
    expect(primary.status).toBe("ok");
    expect(backup.status).toBe("ok");
    if (primary.status !== "ok" || backup.status !== "ok") {
      return;
    }
    expect(primary.value.sessionAffinity).toBe("session-id-header");
    expect(primary.value.reasoningEffort).toBe("default");
    expect(primary.value.reasoningPassthrough).toBe("same-provider");
    expect(backup.value.reasoningPassthrough).toBe("disabled");

    const reordered = await repository.reorderProviders([
      { id: backup.value.id, expectedVersion: backup.value.version },
      { id: primary.value.id, expectedVersion: primary.value.version },
      ...(await repository.listProviders())
        .filter(
          (provider) =>
            provider.id !== primary.value.id && provider.id !== backup.value.id,
        )
        .map((provider) => ({
          id: provider.id,
          expectedVersion: provider.version,
        })),
    ]);
    expect(reordered.status).toBe("ok");
    if (reordered.status !== "ok") {
      return;
    }
    expect(reordered.value.slice(0, 2).map((provider) => provider.id)).toEqual([
      backup.value.id,
      primary.value.id,
    ]);

    const route = await repository.createRoute({
      name: `Route ${suffix}`,
      providerIds: [primary.value.id, backup.value.id],
      fallbackEnabled: true,
      retryPolicy: { maxRounds: 2, initialDelayMs: 0 },
      degradePolicy: { failureThreshold: 1, cooldownMs: 1_000 },
      enabled: true,
    });
    expect(route.status).toBe("ok");
    if (route.status !== "ok") {
      return;
    }

    const degraded = await repository.recordProviderFailure({
      providerId: primary.value.id,
      errorCode: "AI_PROVIDER_TIMEOUT",
      countsForDegrade: true,
      failureThreshold: 1,
      cooldownMs: 1_000,
    });
    expect(degraded).toMatchObject({
      state: "degraded",
      consecutiveFailures: 1,
    });
    await expect(
      repository.resetProviderHealth(primary.value.id),
    ).resolves.toMatchObject({ state: "healthy", consecutiveFailures: 0 });

    const updated = await repository.updateRoute(
      route.value.id,
      route.value.version,
      {
        name: route.value.name,
        providerIds: [backup.value.id, primary.value.id],
        fallbackEnabled: true,
        retryPolicy: { maxRounds: 3, initialDelayMs: 10 },
        degradePolicy: { failureThreshold: 2, cooldownMs: 2_000 },
        enabled: true,
      },
    );
    expect(updated).toMatchObject({
      status: "ok",
      value: { version: 2, providerIds: [backup.value.id, primary.value.id] },
    });
    if (updated.status !== "ok") {
      return;
    }

    const storedRouteVersions = await inspectionPool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ai_provider_route_versions WHERE route_id = $1",
      [route.value.id],
    );
    expect(storedRouteVersions.rows[0]?.count).toBe("1");

    const workflowId = randomUUID();
    const workflowVersionId = randomUUID();
    await inspectionPool.query(
      "INSERT INTO workflows (id, name, status) VALUES ($1, $2, 'active')",
      [workflowId, `Workflow ${suffix}`],
    );
    await inspectionPool.query(
      `INSERT INTO workflow_versions (
         id, workflow_id, version, status, definition, published_at
       ) VALUES ($1, $2, 1, 'published', $3::jsonb, NOW())`,
      [
        workflowVersionId,
        workflowId,
        JSON.stringify({
          schemaVersion: "1",
          name: "route-reference",
          startNodeId: "ai",
          maxSteps: 8,
          nodes: [
            {
              id: "ai",
              type: "ai-chat",
              version: 1,
              config: {
                providerRouteId: route.value.id,
                promptTemplate: "Answer the fictional test message.",
              },
              onSuccess: "done",
            },
            {
              id: "done",
              type: "end",
              version: 1,
              config: {},
            },
          ],
        }),
      ],
    );
    await inspectionPool.query(
      "UPDATE workflows SET published_version_id = $2 WHERE id = $1",
      [workflowId, workflowVersionId],
    );

    const triggerId = randomUUID();
    const diagnosticExecutionId = randomUUID();
    await inspectionPool.query(
      `INSERT INTO bot_triggers (id, name, workflow_version_id, conditions, enabled)
       VALUES ($1, $2, $3, $4::jsonb, TRUE)`,
      [
        triggerId,
        `Trigger ${suffix}`,
        workflowVersionId,
        JSON.stringify({ chatIds: [`fictional-diagnostic-${suffix}`] }),
      ],
    );
    await inspectionPool.query(
      `INSERT INTO workflow_executions (
         id, provider, external_event_id, trigger_id, workflow_version_id,
         correlation_id, status
       ) VALUES ($1, 'fictional', $2, $3, $4, $5, 'running')`,
      [
        diagnosticExecutionId,
        `event-${suffix}`,
        triggerId,
        workflowVersionId,
        randomUUID(),
      ],
    );
    const routeTraceId = randomUUID();
    await repository.recordRouteTrace({
      id: routeTraceId,
      purpose: "workflow-reply",
      backgroundOperationId: null,
      executionId: diagnosticExecutionId,
      nodeId: "ai-node",
      routeId: route.value.id,
      routeName: route.value.name,
      routeVersion: route.value.version,
      agentTurn: 1,
      phase: "image-original",
      requestRequirements: {
        hasImages: true,
        allowImageDegrade: true,
        requiresTools: false,
        webSearch: null,
      },
      fallbackEnabled: true,
      maxRounds: 2,
      candidateDecisions: [
        {
          providerId: primary.value.id,
          providerName: primary.value.name,
          providerVersion: primary.value.version,
          model: primary.value.model,
          configuredPosition: 1,
          round: 1,
          sequence: 1,
          decision: "attempted",
          reason: "attempted",
          healthState: "healthy",
          imageInputConfigured: true,
          imageInputProbe: "verified",
        },
      ],
      terminalStatus: "succeeded",
      terminalCode: null,
      durationMs: 123,
    });
    await repository.recordAttempt({
      purpose: "workflow-reply",
      backgroundOperationId: null,
      routeTraceId,
      routePhase: "image-original",
      executionId: diagnosticExecutionId,
      nodeId: "ai-node",
      routeId: route.value.id,
      routeVersion: route.value.version,
      providerId: primary.value.id,
      providerName: primary.value.name,
      providerVersion: primary.value.version,
      model: primary.value.model,
      agentTurn: 1,
      round: 1,
      sequence: 1,
      status: "succeeded",
      selectionHealthState: "healthy",
      healthState: "healthy",
      durationMs: 123,
      errorCategory: null,
      errorCode: null,
      retryable: null,
      fallbackAllowed: null,
      diagnostics: {
        imageInputs: {
          version: 1,
          dispatched: true,
          images: [
            {
              imageInputId: diagnosticExecutionId,
              contentHash: "fixture-image-hash",
            },
          ],
        },
        clientRequestId: `${diagnosticExecutionId}:ai-node:1:1`,
        providerRequestId: "provider-request-fictional",
        httpStatus: 200,
        requestHash: "request-hash-fictional",
        requestMessageCount: 3,
        requestCharacters: 420,
        responseBytes: 512,
        responseBodyHash: "response-hash-fictional",
        responseFinishReason: "stop",
        responseContentCharacters: 64,
        responseReasoningCharacters: 0,
        promptTokens: 300,
        completionTokens: 64,
        reasoningTokens: 0,
        totalTokens: 364,
        cachedPromptTokens: 256,
        cacheWritePromptTokens: 0,
        cacheMissPromptTokens: 44,
        requestTrace: {
          traceKeyHash: "trace-key-hash-fictional",
          apiKind: "responses",
          requestHash: "request-hash-fictional",
          configurationHash: "configuration-hash-fictional",
          previousRequestHash: "previous-request-hash-fictional",
          previousItemCount: 2,
          sharedPrefixItemCount: 1,
          configurationMatchesPrevious: true,
          previousRequestIsExactPrefix: false,
          cacheKeyHash: "cache-key-hash-fictional",
          cacheKeyMatchesPrevious: true,
          divergenceIndex: 1,
          divergenceRegion: "history",
          divergenceReason: "history-message-changed",
          items: [
            {
              index: 0,
              role: "system",
              contentKinds: [],
              textCharacters: 20,
              imageCount: 0,
              imageBytes: 0,
              historyMessageIdHash: null,
              textHash: "text-hash-fictional",
              imageContentHash: null,
              linkPreviewHash: null,
              itemHash: "item-hash-fictional",
              prefixHash: "prefix-hash-fictional",
              region: "system",
            },
          ],
        },
      },
    });
    await expect(
      repository.listAttempts(diagnosticExecutionId, "ai-node"),
    ).resolves.toMatchObject([
      {
        executionId: diagnosticExecutionId,
        diagnostics: {
          imageInputs: {
            version: 1,
            dispatched: true,
            images: [
              {
                imageInputId: diagnosticExecutionId,
                contentHash: "fixture-image-hash",
              },
            ],
          },
          providerRequestId: "provider-request-fictional",
          requestHash: "request-hash-fictional",
          requestMessageCount: 3,
          promptTokens: 300,
          cachedPromptTokens: 256,
          cacheMissPromptTokens: 44,
          requestTrace: {
            previousItemCount: 2,
            sharedPrefixItemCount: 1,
            previousRequestIsExactPrefix: false,
            divergenceIndex: 1,
            items: [{ role: "system", textCharacters: 20 }],
          },
        },
      },
    ]);
    const storedRouteTraces = await repository.listRouteTraces({
      executionId: diagnosticExecutionId,
    });
    expect(storedRouteTraces).toHaveLength(1);
    expect(storedRouteTraces[0]).toMatchObject({
      id: routeTraceId,
      routeName: route.value.name,
      phase: "image-original",
      requestRequirements: { hasImages: true },
      candidateDecisions: [
        {
          providerId: primary.value.id,
          reason: "attempted",
        },
      ],
    });
    await repository.recordAttempt({
      purpose: "workflow-reply",
      backgroundOperationId: null,
      executionId: diagnosticExecutionId,
      nodeId: "ai-node",
      routeId: route.value.id,
      routeVersion: route.value.version,
      providerId: primary.value.id,
      providerName: primary.value.name,
      providerVersion: primary.value.version,
      model: primary.value.model,
      agentTurn: 1,
      round: 1,
      sequence: 2,
      status: "succeeded",
      selectionHealthState: "healthy",
      healthState: "healthy",
      durationMs: 50,
      errorCategory: null,
      errorCode: null,
      retryable: null,
      fallbackAllowed: null,
      diagnostics: {
        clientRequestId: null,
        providerRequestId: null,
        httpStatus: 200,
        requestHash: "request-without-cache-usage",
        requestMessageCount: 1,
        requestCharacters: 100,
        responseBytes: 20,
        responseBodyHash: null,
        responseFinishReason: "stop",
        responseContentCharacters: 2,
        responseReasoningCharacters: 0,
        promptTokens: 100,
        completionTokens: 10,
        reasoningTokens: 0,
        totalTokens: 110,
        cachedPromptTokens: null,
        cacheWritePromptTokens: null,
        cacheMissPromptTokens: null,
      },
    });
    await inspectionPool.query(
      `UPDATE ai_provider_attempts
       SET created_at = CASE request_hash
         WHEN 'request-hash-fictional'
           THEN '2026-08-10T00:30:00.000Z'::timestamptz
         ELSE '2026-08-09T15:30:00.000Z'::timestamptz
       END
       WHERE execution_id = $1`,
      [diagnosticExecutionId],
    );
    const usage = await repository.getUsage({
      hours: 1,
      timeZone: "Asia/Shanghai",
      now: new Date("2026-08-10T01:00:00.000Z"),
    });
    expect(usage).toMatchObject({
      timeZone: "Asia/Shanghai",
      hours: 1,
      bucketMinutes: 1,
    });
    expect(
      usage.periods.find((item) => item.providerId === primary.value.id),
    ).toMatchObject({
      today: {
        requestCount: 1,
        totalTokens: 364,
        cachedPromptTokens: 256,
        cacheEligiblePromptTokens: 300,
        cacheHitRate: 256 / 300,
        cacheDataCoverage: 1,
      },
      week: { requestCount: 1, totalTokens: 364 },
      month: {
        requestCount: 2,
        totalTokens: 474,
        cachedPromptTokens: 256,
        cacheEligiblePromptTokens: 300,
        cacheHitRate: 256 / 300,
        cacheDataCoverage: 0.75,
      },
    });
    expect(
      usage.series.some((point) =>
        point.providers.some(
          (item) =>
            item.providerId === primary.value.id &&
            item.totalTokens === 364 &&
            item.cacheHitRate === 256 / 300,
        ),
      ),
    ).toBe(true);
    await repository.recordToolExecution({
      executionId: diagnosticExecutionId,
      nodeId: "ai-node",
      providerId: primary.value.id,
      toolCallId: "fictional-tool-call",
      toolName: "web_search",
      status: "succeeded",
      durationMs: 42,
      resultCount: 1,
      queryHash: "a".repeat(64),
      errorCode: null,
      requestDetails: {
        query: "fictional latest news",
        language: "zh-CN",
      },
      responseDetails: {
        retainedResultCount: 1,
        results: [
          {
            title: "Fictional result",
            url: "https://news.example.test/fictional",
          },
        ],
      },
    });
    await expect(
      repository.listToolExecutions(diagnosticExecutionId, "ai-node"),
    ).resolves.toMatchObject([
      {
        executionId: diagnosticExecutionId,
        toolName: "web_search",
        status: "succeeded",
        resultCount: 1,
        queryHash: "a".repeat(64),
        requestDetails: {
          query: "fictional latest news",
          language: "zh-CN",
        },
        responseDetails: {
          retainedResultCount: 1,
        },
      },
    ]);
    await repository.recordToolExecution({
      executionId: diagnosticExecutionId,
      nodeId: "memory-node",
      providerId: primary.value.id,
      toolCallId: "fictional-memory-call",
      toolName: "search_chat_history",
      status: "failed",
      durationMs: 2,
      resultCount: 0,
      queryHash: "b".repeat(64),
      errorCode: "MEMORY_RETRIEVAL_UNAVAILABLE",
      requestDetails: { retrievalId: "fictional-retrieval" },
      responseDetails: {
        kind: "memory",
        version: 1,
        status: "unavailable",
        failure: {
          stage: "validation",
          category: "invalid-arguments",
          validationIssues: [{ field: "limit", code: "too_big" }],
        },
      },
    });
    await expect(
      repository.listToolExecutions(diagnosticExecutionId, "memory-node"),
    ).resolves.toMatchObject([
      {
        toolName: "search_chat_history",
        responseDetails: {
          kind: "memory",
          failure: {
            stage: "validation",
            category: "invalid-arguments",
            validationIssues: [{ field: "limit", code: "too_big" }],
          },
        },
      },
    ]);
    const attachmentChat = randomUUID();
    const attachmentMessage = randomUUID();
    const attachmentEvent = randomUUID();
    await inspectionPool.query(
      "INSERT INTO chats(id,provider,provider_chat_id,type,enabled) VALUES($1::uuid,'fictional',$1::text,'group',true)",
      [attachmentChat],
    );
    await inspectionPool.query(
      "INSERT INTO inbound_events(id,provider,external_event_id,correlation_id,event_type,status,payload_hash) VALUES($1::uuid,'fictional',$1::text,$1::uuid,'message','accepted','fixture')",
      [attachmentEvent],
    );
    await inspectionPool.query(
      `INSERT INTO messages(id,provider,provider_message_id,chat_id,sender_id,sent_at,body,content_type,is_from_me,content_hash,source_event_id,attachments)
       VALUES($1::uuid,'fictional',$1::text,$2,'fixture-sender',now(),'fixture','text',false,'fixture',$3,$4)`,
      [
        attachmentMessage,
        attachmentChat,
        attachmentEvent,
        JSON.stringify([{ fileName: "fictional-report.csv" }]),
      ],
    );
    await repository.recordToolExecution({
      executionId: diagnosticExecutionId,
      nodeId: "attachment-node",
      providerId: primary.value.id,
      toolCallId: "fictional-attachment-call",
      toolName: "import_chat_attachment",
      status: "succeeded",
      durationMs: 1,
      resultCount: 1,
      queryHash: "a".repeat(64),
      errorCode: null,
      requestDetails: null,
      responseDetails: {
        sourceMessageId: attachmentMessage,
        attachmentIndex: 0,
      },
    });
    const attachmentAudit = () =>
      repository.listToolExecutions(diagnosticExecutionId, "attachment-node");
    expect((await attachmentAudit())[0]?.responseDetails).toMatchObject({
      filename: "fictional-report.csv",
    });
    await inspectionPool.query(
      "UPDATE messages SET content_redacted_at=now() WHERE id=$1",
      [attachmentMessage],
    );
    expect((await attachmentAudit())[0]?.responseDetails).toMatchObject({
      filename: null,
    });
    const stored = await inspectionPool.query<{
      response_details: Record<string, unknown>;
    }>(
      "SELECT response_details FROM ai_tool_executions WHERE execution_id=$1 AND node_id='attachment-node'",
      [diagnosticExecutionId],
    );
    expect(stored.rows[0]?.response_details).not.toHaveProperty("filename");
    await repository.recordImageInput({
      id: diagnosticExecutionId,
      diagnostics: {
        version: 1,
        imageRef: "I-fixture",
        messageId: diagnosticExecutionId,
        providerMessageId: "fixture-message",
        attachmentIndex: 0,
        scope: {
          provider: "bluebubbles",
          providerChatId: "fixture-chat",
          triggerMessageId: "fixture-trigger",
        },
        historical: true,
        trigger: "tool",
        toolCallId: "fixture-tool",
        round: 2,
        contentHash: "fixture-image-hash",
        width: 1,
        height: 1,
        processingVersion: "bluebubbles-compatible-original-false",
      },
      executionId: diagnosticExecutionId,
      nodeId: "ai-node",
      source: "link-preview",
      sourceHash: "b".repeat(64),
      hostName: "images.example.test",
      status: "succeeded",
      declaredMimeType: null,
      actualMimeType: "image/png",
      bytes: 68,
      durationMs: 12,
      detail: "low",
      errorCode: null,
    });
    await expect(
      repository.listImageInputs(diagnosticExecutionId, "ai-node"),
    ).resolves.toMatchObject([
      {
        executionId: diagnosticExecutionId,
        nodeId: "ai-node",
        id: diagnosticExecutionId,
        diagnostics: {
          version: 1,
          imageRef: "I-fixture",
          trigger: "tool",
          round: 2,
          contentHash: "fixture-image-hash",
        },
        source: "link-preview",
        sourceHash: "b".repeat(64),
        hostName: "images.example.test",
        status: "succeeded",
        actualMimeType: "image/png",
        bytes: 68,
      },
    ]);
    await inspectionPool.query(
      "DELETE FROM workflow_executions WHERE id = $1",
      [diagnosticExecutionId],
    );
    await inspectionPool.query("DELETE FROM bot_triggers WHERE id = $1", [
      triggerId,
    ]);

    await expect(
      repository.deleteRoute(route.value.id, updated.value.version),
    ).resolves.toMatchObject({
      status: "conflict",
      reason: "The AI provider route is used by an active workflow.",
    });

    await inspectionPool.query(
      `UPDATE workflows
       SET status = 'inactive', published_version_id = NULL
       WHERE id = $1`,
      [workflowId],
    );
    await inspectionPool.query(
      "UPDATE workflow_versions SET status = 'superseded' WHERE id = $1",
      [workflowVersionId],
    );
    await expect(
      repository.deleteRoute(route.value.id, updated.value.version),
    ).resolves.toMatchObject({ status: "ok" });

    await inspectionPool.query("DELETE FROM workflows WHERE id = $1", [
      workflowId,
    ]);

    const current = new Map(
      (await repository.listProviders()).map((provider) => [
        provider.id,
        provider,
      ]),
    );
    await expect(
      repository.deleteProvider(
        primary.value.id,
        current.get(primary.value.id)?.version ?? -1,
      ),
    ).resolves.toMatchObject({ status: "ok" });
    await expect(
      repository.deleteProvider(
        backup.value.id,
        current.get(backup.value.id)?.version ?? -1,
      ),
    ).resolves.toMatchObject({ status: "ok" });

    const usageAfterProviderDeletion = await repository.getUsage({
      hours: 1,
      timeZone: "Asia/Shanghai",
      now: new Date("2026-08-10T01:00:00.000Z"),
    });
    for (const deletedProviderId of [primary.value.id, backup.value.id]) {
      expect(usageAfterProviderDeletion.providers).not.toContainEqual(
        expect.objectContaining({ id: deletedProviderId }),
      );
      expect(usageAfterProviderDeletion.periods).not.toContainEqual(
        expect.objectContaining({ providerId: deletedProviderId }),
      );
      expect(
        usageAfterProviderDeletion.series.some((point) =>
          point.providers.some(
            (provider) => provider.providerId === deletedProviderId,
          ),
        ),
      ).toBe(false);
    }
  });
});
