import { AiRoutingService } from "../modules/ai/ai-routing-service.js";
import { EnvironmentSecretResolver } from "../modules/ai/secret-resolver.js";
import { InMemoryAiRepository } from "./support/in-memory-ai-repository.js";
import { InMemoryArchiveRepository } from "./support/in-memory-archive-repository.js";
import { contextLoadFailure } from "../modules/workflow/context-load-failure.js";
import { WorkflowExecutionError } from "../modules/workflow/workflow-errors.js";
import { defaultAgentSettings } from "../modules/ai/agent-settings-types.js";
import { WorkflowEngine } from "../modules/workflow/workflow-engine.js";
import {
  createDefaultNodeRegistry,
  NodeRegistry,
} from "../modules/workflow/node-registry.js";
import type { HistoryCoverage } from "../modules/workflow/conversation-context-service.js";
import { expect, it, vi } from "vitest";

import type { MessageEnvelope } from "../modules/ingestion/message-envelope.js";
import type { TriggerBinding } from "../modules/workflow/workflow-repository.js";
import { InMemoryWorkflowRepository } from "./support/in-memory-workflow-repository.js";

const envelope: MessageEnvelope = {
  schemaVersion: "3",
  eventId: "new-message:context-snapshot",
  correlationId: "11111111-1111-4111-8111-111111111111",
  provider: "bluebubbles",
  chat: {
    providerChatId: "iMessage;-;fictional-context-chat",
    type: "direct",
    displayName: "Fictional context chat",
  },
  message: {
    providerMessageId: "fictional-context-message",
    senderId: "alice@example.test",
    sentAt: "2026-09-04T00:00:00.000Z",
    text: "Fictional current message",
    contentType: "text",
    isFromMe: false,
    attachments: [],
    linkPreview: { status: "not-requested", errorCode: null, items: [] },
    contentHash: "fictional-context-content-hash",
  },
  metadata: {
    isReplay: false,
    payloadHash: "fictional-context-payload-hash",
    eventType: "new-message",
    adapterVersion: "1",
  },
};

const trigger: TriggerBinding = {
  id: "11111111-1111-4111-8111-111111111112",
  name: "Fictional trigger",
  workflowId: "11111111-1111-4111-8111-111111111113",
  workflowVersionId: "11111111-1111-4111-8111-111111111114",
  workflowVersion: 1,
  conditions: {
    chatIds: [],
    senderIds: [],
    contentTypes: [],
    text: null,
    timeWindow: null,
  },
  includeFromMe: false,
  enabled: true,
  messageEnabled: true,
  idleEnabled: false,
  scheduledEnabled: false,
  createdAt: "2026-09-04T00:00:00.000Z",
  updatedAt: "2026-09-04T00:00:00.000Z",
  definition: {
    schemaVersion: "1",
    name: "fictional-context-workflow",
    startNodeId: "done",
    maxSteps: 1,
    nodes: [
      {
        id: "done",
        type: "end",
        version: 1,
        config: { result: "succeeded" },
      },
    ],
  },
};

it("shares coverage across node contexts and records the same execution snapshot", async () => {
  const snapshot = vi.fn().mockResolvedValue(undefined);
  const repository = Object.assign(new InMemoryWorkflowRepository(), {
    recordContextSnapshot: snapshot,
  });
  const binding: TriggerBinding = {
    ...trigger,
    definition: {
      ...trigger.definition,
      startNodeId: "load",
      maxSteps: 2,
      nodes: [
        {
          id: "load",
          type: "load-context",
          version: 1,
          config: {},
          onSuccess: "done",
        },
        ...trigger.definition.nodes,
      ],
    },
  };
  vi.spyOn(repository, "listActiveTriggerBindings").mockResolvedValue([
    binding,
  ]);
  const coverage: HistoryCoverage = {
    windowEvicted: null,
    retained: null,
    omitted: {
      count: 1,
      firstMessageIndex: "4",
      lastMessageIndex: "4",
      earliestSentAt: "2026-09-01T00:00:00Z",
      latestSentAt: "2026-09-01T00:00:00Z",
    },
  };
  const registry = new NodeRegistry();
  registry.register({
    type: "load-context",
    version: 1,
    retryPolicy: () => ({ maxAttempts: 1, initialDelayMs: 0 }),
    failureTarget: () => null,
    execute: (_node, context) => {
      context.historyCoverage = coverage;
      context.contextIncompleteReasons = ["history-trimmed"];
      return Promise.resolve({
        status: "succeeded",
        nextNodeId: "done",
        outputSummary: {
          historyCoverage: coverage,
          contextIncomplete: true,
          contextIncompleteReasons: ["history-trimmed"],
        },
      });
    },
  });
  let observed: HistoryCoverage | undefined;
  registry.register({
    type: "end",
    version: 1,
    retryPolicy: () => ({ maxAttempts: 1, initialDelayMs: 0 }),
    failureTarget: () => null,
    execute: (_node, context) => {
      observed = context.historyCoverage;
      return Promise.resolve({
        status: "succeeded",
        nextNodeId: null,
        outputSummary: {},
      });
    },
  });
  const result = await new WorkflowEngine(repository, registry).handleMessage(
    envelope,
  );
  expect(observed).toEqual(coverage);
  expect(snapshot).toHaveBeenCalledWith(
    result.executionIds[0],
    expect.objectContaining({
      historyCoverage: coverage,
      contextIncomplete: true,
      contextIncompleteReasons: ["history-trimmed"],
    }),
  );
});

it("persists failed Agent budget metadata in the node JSON snapshot", async () => {
  const repository = new InMemoryWorkflowRepository();
  vi.spyOn(repository, "listActiveTriggerBindings").mockResolvedValue([
    trigger,
  ]);
  const finish = vi.spyOn(repository, "finishNodeExecution");
  const budget = {
    settings: {
      ...defaultAgentSettings,
      source: "defaults",
      version: 0,
      updatedAt: null,
    },
    modelTurns: 3,
    toolCalls: 2,
    toolOutputCharacters: 128,
    toolDurationMs: 30,
    finalizingDueToBudget: true,
    reasons: ["tool-calls"],
    outcome: "failed",
    citationHandling: {
      invalidResponses: 2,
      correctionAttempts: 1,
      finalAction: "failed",
    },
  };
  const registry = new NodeRegistry();
  registry.register({
    type: "end",
    version: 1,
    retryPolicy: () => ({ maxAttempts: 1, initialDelayMs: 0 }),
    failureTarget: () => null,
    execute: () => {
      return Promise.reject(
        new WorkflowExecutionError(
          "AI_AGENT_TOOL_LIMIT_EXCEEDED",
          "Fictional failure",
          false,
          false,
          undefined,
          { agentBudget: budget },
        ),
      );
    },
  });
  await new WorkflowEngine(repository, registry).handleMessage(envelope);
  expect(finish).toHaveBeenCalledWith(
    expect.objectContaining({
      status: "failed",
      outputSummary: { agentBudget: budget },
    }),
  );
});

function contextRetryFixture() {
  const repository = new InMemoryWorkflowRepository();
  const archive = new InMemoryArchiveRepository();
  const sendReply = vi.fn().mockResolvedValue({
    status: "confirmed",
    providerMessageId: "fictional-reply",
  });
  const model = vi
    .fn()
    .mockRejectedValue(new Error("Model must not be called"));
  const registry = createDefaultNodeRegistry(
    repository,
    { sendReply },
    {
      archive,
      aiRouting: new AiRoutingService(
        new InMemoryAiRepository(),
        { call: model },
        new EnvironmentSecretResolver({}),
      ),
    },
  );
  vi.spyOn(repository, "listActiveTriggerBindings").mockResolvedValue([
    {
      ...trigger,
      definition: {
        ...trigger.definition,
        startNodeId: "load",
        maxSteps: 3,
        nodes: [
          {
            id: "load",
            type: "load-context",
            version: 1,
            config: {},
            onSuccess: "reply",
          },
          {
            id: "reply",
            type: "reply",
            version: 1,
            config: {
              text: "Fictional reply",
              replyToSourceMessage: false,
              retry: { maxAttempts: 1, initialDelayMs: 0 },
            },
            onSuccess: "done",
          },
          ...trigger.definition.nodes,
        ],
      },
    },
  ]);
  return {
    repository,
    archive,
    sendReply,
    model,
    engine: new WorkflowEngine(repository, registry),
  };
}

it("retries a transient context failure inside the same execution and sends only once", async () => {
  const f = contextRetryFixture();
  const secret = "fictional-private-database-detail";
  const read = vi
    .spyOn(f.archive, "loadRecentMessages")
    .mockRejectedValueOnce(
      Object.assign(new Error(secret), {
        code: "40P01",
        detail: secret,
        query: secret,
      }),
    )
    .mockResolvedValue([]);
  const result = await f.engine.handleMessage(envelope);
  const execution = f.repository.executions.get(result.executionIds[0]!)!;
  expect(execution.status).toBe("succeeded");
  expect(f.repository.executions.size).toBe(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(f.sendReply).toHaveBeenCalledTimes(1);
  expect(f.model).not.toHaveBeenCalled();
  expect(
    execution.nodes
      .filter((n) => n.nodeType === "load-context")
      .map((n) => [n.attempt, n.status]),
  ).toEqual([
    [1, "failed"],
    [2, "succeeded"],
  ]);
  expect(execution.nodes[0]).toMatchObject({
    errorCode: "CONTEXT_LOAD_FAILED",
    errorSummary: "读取聊天上下文时发生数据库死锁。",
    retryable: true,
    outputSummary: {
      contextLoadFailure: {
        databaseCode: "40P01",
        maxAttempts: 3,
        retryable: true,
      },
    },
  });
  expect(JSON.stringify(execution.nodes)).not.toContain(secret);
});

it("stops after three transient context failures without sending or calling the model", async () => {
  const f = contextRetryFixture();
  const read = vi
    .spyOn(f.archive, "loadRecentMessages")
    .mockRejectedValue(
      Object.assign(new Error("fictional private SQL"), { code: "40001" }),
    );
  const result = await f.engine.handleMessage(envelope);
  const execution = f.repository.executions.get(result.executionIds[0]!)!;
  expect(read).toHaveBeenCalledTimes(3);
  expect(execution.status).toBe("dead-lettered");
  expect(execution.nodes.map((n) => n.attempt)).toEqual([1, 2, 3]);
  expect(f.sendReply).not.toHaveBeenCalled();
  expect(f.model).not.toHaveBeenCalled();
});

it("does not retry or expose unrecognized context failures", async () => {
  const f = contextRetryFixture();
  const read = vi
    .spyOn(f.archive, "loadRecentMessages")
    .mockRejectedValue(
      Object.assign(new Error("fictional secret SQL"), { code: "23503" }),
    );
  const result = await f.engine.handleMessage(envelope);
  const execution = f.repository.executions.get(result.executionIds[0]!)!;
  expect(read).toHaveBeenCalledTimes(1);
  expect(execution.status).toBe("failed");
  expect(execution.nodes[0]).toMatchObject({
    retryable: false,
    outputSummary: {
      contextLoadFailure: { databaseCode: null, maxAttempts: 1 },
    },
  });
  expect(JSON.stringify(execution.nodes)).not.toContain("fictional secret SQL");
  expect(f.sendReply).not.toHaveBeenCalled();
});

it.each([
  "40P01",
  "40001",
  "55P03",
  "57014",
  "08006",
  "57P01",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
])(
  "recognizes transient database code %s without copying driver details",
  (code) => {
    expect(
      contextLoadFailure({
        code,
        message: "fictional secret",
        detail: "fictional SQL",
      }),
    ).toMatchObject({ databaseCode: code, retryable: true, maxAttempts: 3 });
  },
);

it.each([
  null,
  new Error("fictional secret"),
  { code: "constructor" },
  { code: "40P01\nfictional-secret" },
])("redacts unknown context error %#", (error) => {
  expect(contextLoadFailure(error)).toMatchObject({
    databaseCode: null,
    retryable: false,
    maxAttempts: 1,
  });
});
