import { describe, expect, it, vi } from "vitest";

import type { AgentRunner, AiRoutingService } from "../modules/ai/index.js";

type AgentRunInput = Parameters<AgentRunner["run"]>[0];
import type { MessageEnvelope } from "../modules/ingestion/index.js";
import type { TaskService } from "../modules/scheduled-tasks/index.js";
import { AiChatNodeHandler } from "../modules/workflow/ai-chat-node-handler.js";
import type { NodeExecutionContext } from "../modules/workflow/node-handler-base.js";
import { NodeRegistry } from "../modules/workflow/node-registry.js";
import { parseTriggerConditions } from "../modules/workflow/trigger-matcher.js";
import {
  parseWorkflowDefinition,
  type WorkflowNode,
} from "../modules/workflow/workflow-definition.js";
import { WorkflowEngine } from "../modules/workflow/workflow-engine.js";
import { InMemoryWorkflowRepository } from "./support/in-memory-workflow-repository.js";

describe("AiChatNodeHandler manual retry capabilities", () => {
  it("preserves image reply, attachment handling, and quotedMessageId on replay while keeping scheduled task runtime tools disabled", async () => {
    const capturedInputs: AgentRunInput[] = [];
    const routing = {
      outputSummary: () => ({}),
    } as unknown as AiRoutingService;
    const agent = {
      run: vi.fn((input: AgentRunInput) => {
        capturedInputs.push(input);
        return Promise.resolve({
          status: "succeeded" as const,
          text: "虚构成图已完成。",
          provider: "openai-compatible",
          model: "fictional-model",
          routeId: input.routeId,
          usage: {
            inputTokens: 100,
            outputTokens: 20,
            totalTokens: 120,
          },
          attempts: [],
          toolCalls: [],
        });
      }),
    } as unknown as AgentRunner;

    const listTaskTools = vi.fn(() =>
      Promise.resolve([
        {
          name: "create_scheduled_task",
          description: "Fictional reminder tool",
          parameters: { type: "object", properties: {} },
          execute: () => Promise.resolve({ ok: true }),
        },
      ]),
    );
    const tasks = {
      tools: listTaskTools,
    } as unknown as TaskService;

    const memberMemory = { tools: vi.fn(() => Promise.resolve([])) };
    const handler = new AiChatNodeHandler(
      routing,
      agent,
      undefined,
      tasks,
      undefined,
      memberMemory,
    );

    const node: WorkflowNode = {
      id: "ai_1",
      type: "ai-chat",
      version: 1,
      config: {
        providerRouteId: "00000000-0000-4000-8000-000000000101",
        systemPrompt: "你是虚构测试助手。",
        promptTemplate: "请处理用户图片请求。",
        includeLoadedContext: true,
        maxOutputTokens: 500,
        targetOutputCharacters: 400,
        temperature: null,
        webSearchSources: "full",
        outputFormat: "text",
        imageReply: {
          enabled: true,
          pluginId: "00000000-0000-4000-8000-000000000201",
          server: "sandbox",
          allowedTypes: ["png", "jpeg"],
        },
        imageGeneration: {
          enabled: true,
          pluginId: "00000000-0000-4000-8000-000000000202",
          server: "image-gen",
        },
        attachmentHandling: {
          enabled: true,
          pluginId: "00000000-0000-4000-8000-000000000201",
          server: "sandbox",
          limits: {
            fileMiB: 20,
            files: 5,
            totalMiB: 40,
            timeoutSeconds: 30,
            expandedMiB: 60,
            expandedFiles: 50,
          },
        },
      },
      onSuccess: "end_1",
    };

    const envelope: MessageEnvelope = {
      schemaVersion: "3",
      eventId: "new-message:fictional-retry-image-edit",
      correlationId: "00000000-0000-4000-8000-000000000a01",
      provider: "bluebubbles",
      chat: {
        providerChatId: "iMessage;-;fictional-user@example.test",
        type: "direct",
        displayName: "虚构好友",
      },
      message: {
        providerMessageId: "fictional-msg-edit-2",
        senderId: "fictional-user@example.test",
        sentAt: "2026-12-18T10:00:00.000Z",
        text: "把这张图的背景改成雪山",
        contentType: "text",
        isFromMe: false,
        attachments: [],
        linkPreview: { status: "not-requested", errorCode: null, items: [] },
        contentHash: `sha256:${"a".repeat(64)}`,
        replyReference: {
          targetGuid: "fictional-msg-photo-1",
          part: "0",
        },
        replyTo: {
          status: "available",
          message_id: "fictional-msg-photo-1",
          sender_id: "fictional-user@example.test",
          attachments: [
            {
              index: 0,
              file_name: "fictional-portrait.jpg",
              mime_type: "image/jpeg",
            },
          ],
          attachment_count: 1,
        },
      },
      metadata: {
        isReplay: true,
        payloadHash: `sha256:${"b".repeat(64)}`,
        eventType: "new-message",
        adapterVersion: "1",
      },
    };

    const ctx: NodeExecutionContext = {
      executionId: "00000000-0000-4000-8000-000000000e01",
      workflowId: "00000000-0000-4000-8000-000000000301",
      correlationId: envelope.correlationId,
      envelope,
      timeZone: "Asia/Shanghai",
      history: [],
      participantIdentities: {},
      outputs: {},
      contextSnapshot: null,
    };

    const result = await handler.execute(node, ctx);
    expect(result.status).toBe("succeeded");
    expect(capturedInputs).toHaveLength(1);
    const input = capturedInputs[0]!;
    expect(input.imageReplyInput).toMatchObject({
      executionId: ctx.executionId,
      nodeId: "ai_1",
      chatId: "iMessage;-;fictional-user@example.test",
      config: { enabled: true },
      generator: {
        pluginId: "00000000-0000-4000-8000-000000000202",
        server: "image-gen",
      },
    });
    expect(input.attachmentInput).toMatchObject({
      quotedMessageId: "fictional-msg-photo-1",
      config: { enabled: true },
      generator: {
        pluginId: "00000000-0000-4000-8000-000000000202",
        server: "image-gen",
      },
    });
    expect(input.runtimeTools ?? []).toHaveLength(0);
    expect(listTaskTools).not.toHaveBeenCalled();
    expect(memberMemory.tools).not.toHaveBeenCalled();
  });

  it("dispatches manual retry asynchronously without blocking until long-running nodes complete", async () => {
    const repo = new InMemoryWorkflowRepository();
    const def = parseWorkflowDefinition({
      schemaVersion: "1",
      name: "fictional-async-retry",
      startNodeId: "slow",
      nodes: [
        {
          id: "slow",
          type: "log",
          version: 1,
          config: { message: "fictional" },
          onSuccess: "done",
        },
        {
          id: "done",
          type: "end",
          version: 1,
          config: { result: "succeeded" },
        },
      ],
    });
    const created = await repo.createWorkflow("Fictional async retry", def);
    await repo.publishWorkflowVersion(created.workflowId, created.version);
    await repo.createTrigger({
      name: "Fictional async trigger",
      workflowId: created.workflowId,
      workflowVersion: created.version,
      conditions: parseTriggerConditions({
        chatIds: ["iMessage;-;fictional-async@example.test"],
      }),
      includeFromMe: false,
      enabled: true,
    });

    let callCount = 0;
    let releaseSecondRun!: () => void;
    const secondRunGate = new Promise<void>((resolve) => {
      releaseSecondRun = resolve;
    });
    const registry = new NodeRegistry();
    registry.register({
      type: "log",
      version: 1,
      retryPolicy: () => ({ maxAttempts: 1, initialDelayMs: 0 }),
      failureTarget: () => null,
      execute: async () => {
        callCount += 1;
        if (callCount === 2) {
          await secondRunGate;
        }
        return {
          status: "succeeded",
          nextNodeId: "done",
          outputSummary: { step: callCount },
        };
      },
    });
    registry.register({
      type: "end",
      version: 1,
      retryPolicy: () => ({ maxAttempts: 1, initialDelayMs: 0 }),
      failureTarget: () => null,
      execute: () =>
        Promise.resolve({
          status: "succeeded",
          nextNodeId: null,
          completionStatus: "succeeded",
          outputSummary: { result: "succeeded" },
        }),
    });

    const engine = new WorkflowEngine(repo, registry);
    const envelope: MessageEnvelope = {
      schemaVersion: "3",
      eventId: "new-message:fictional-async-1",
      correlationId: "00000000-0000-4000-8000-000000000a02",
      provider: "bluebubbles",
      chat: {
        providerChatId: "iMessage;-;fictional-async@example.test",
        type: "direct",
        displayName: "虚构异步测试",
      },
      message: {
        providerMessageId: "fictional-async-msg-1",
        senderId: "fictional-async@example.test",
        sentAt: "2026-12-18T10:00:00.000Z",
        text: "测试异步重试",
        contentType: "text",
        isFromMe: false,
        attachments: [],
        linkPreview: { status: "not-requested", errorCode: null, items: [] },
        contentHash: `sha256:${"c".repeat(64)}`,
      },
      metadata: {
        isReplay: false,
        payloadHash: `sha256:${"d".repeat(64)}`,
        eventType: "new-message",
        adapterVersion: "1",
      },
    };

    const first = await engine.handleMessage(envelope);
    const firstId = first.executionIds[0]!;
    expect(callCount).toBe(1);

    // retryExecution must resolve immediately even while the second run is blocked.
    const claim = await engine.retryExecution(
      firstId,
      "00000000-0000-4000-8000-000000000a03",
      new Date(Date.now() - 300_000),
      { allowDuplicateDelivery: true, useLatestDefinition: true },
    );
    expect(claim.status).toBe("created");
    if (claim.status !== "created") return;

    const inFlight = await repo.getExecution(claim.execution.id);
    expect(["created", "running"]).toContain(inFlight?.status);

    releaseSecondRun();
    await engine.close();

    await expect(repo.getExecution(claim.execution.id)).resolves.toMatchObject({
      status: "succeeded",
      retryOfExecutionId: firstId,
      recoveryAttempt: 1,
    });
  });
});
