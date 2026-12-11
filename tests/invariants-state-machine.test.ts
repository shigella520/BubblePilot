import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresArchiveRepository } from "../modules/archive/postgres-archive-repository.js";
import type {
  ReplyGateway,
  SendReplyCommand,
} from "../modules/integrations/bluebubbles/reply-gateway.js";
import { BlueBubblesWebhookAdapter } from "../modules/integrations/bluebubbles/webhook-adapter.js";
import { createDefaultNodeRegistry } from "../modules/workflow/node-registry.js";
import { PostgresWorkflowRepository } from "../modules/workflow/postgres-workflow-repository.js";
import { parseTriggerConditions } from "../modules/workflow/trigger-matcher.js";
import { parseWorkflowDefinition } from "../modules/workflow/workflow-definition.js";
import { WorkflowEngine } from "../modules/workflow/workflow-engine.js";
import type { WorkflowRepository } from "../modules/workflow/workflow-repository.js";
import { newMessageWebhook } from "./fixtures/bluebubbles.js";
import { InMemoryWorkflowRepository } from "./support/in-memory-workflow-repository.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const adapter = new BlueBubblesWebhookAdapter();

function makeEnvelope(
  eventId: string,
  text = "fictional ping",
  chatGuid = "iMessage;-;fictional-inv10-chat",
) {
  const result = adapter.normalize(
    newMessageWebhook({
      messageGuid: eventId,
      chatGuid,
      senderAddress: "fictional-user@example.test",
      text,
    }),
    randomUUID(),
  );
  if (result.kind !== "message") {
    throw new Error("Expected normalized message fixture.");
  }
  return result.envelope;
}

const simpleReplyDefinition = (replyText: string) =>
  parseWorkflowDefinition({
    schemaVersion: "1",
    name: "Fictional INV-10 workflow",
    startNodeId: "reply-1",
    nodes: [
      {
        id: "reply-1",
        type: "reply",
        version: 1,
        config: {
          text: replyText,
        },
        onSuccess: "end-1",
      },
      {
        id: "end-1",
        type: "end",
        version: 1,
        config: {},
      },
    ],
  });

function registerStateMachineInvariantSuite(
  label: string,
  createContext: () => Promise<{
    repository: WorkflowRepository;
    seedArchivedMessage?: (
      envelope: ReturnType<typeof makeEnvelope>,
    ) => Promise<void>;
    cleanup?: () => Promise<void>;
  }>,
): void {
  describe(`INV-10 state-machine invariants (${label})`, () => {
    let repository: WorkflowRepository;
    let seedArchivedMessage:
      | ((envelope: ReturnType<typeof makeEnvelope>) => Promise<void>)
      | undefined;
    let cleanup: (() => Promise<void>) | undefined;

    beforeAll(async () => {
      const ctx = await createContext();
      repository = ctx.repository;
      seedArchivedMessage = ctx.seedArchivedMessage;
      cleanup = ctx.cleanup;
    }, 30_000);

    afterAll(async () => {
      await cleanup?.();
    });

    it("enforces strict execution idempotency under concurrent bursts", async () => {
      const v1 = await repository.createWorkflow(
        `INV-10 idempotency ${randomUUID()}`,
        simpleReplyDefinition("fictional reply v1"),
      );
      await repository.publishWorkflowVersion(v1.workflowId, v1.version);
      await repository.setWorkflowEnabled(v1.workflowId, true);
      const trigger = await repository.createTrigger({
        name: "INV-10 trigger",
        workflowId: v1.workflowId,
        workflowVersion: v1.version,
        conditions: parseTriggerConditions({
          chatIds: ["iMessage;-;fictional-inv10-idempotency"],
        }),
        includeFromMe: false,
        enabled: true,
      });
      expect(trigger).not.toBeNull();
      const binding = (await repository.listActiveTriggerBindings()).find(
        (b) => b.id === trigger!.id,
      )!;
      expect(binding).toBeDefined();

      // Run 5 independent concurrent bursts of 12 identical arrivals each.
      for (let round = 0; round < 5; round++) {
        const envelope = makeEnvelope(
          `inv10-exec-${randomUUID()}`,
          "fictional ping",
          "iMessage;-;fictional-inv10-idempotency",
        );
        await seedArchivedMessage?.(envelope);
        const attempts = await Promise.all(
          Array.from({ length: 12 }, () =>
            repository.createExecution({
              envelope,
              trigger: binding,
            }),
          ),
        );
        const createdCount = attempts.filter((a) => a.created).length;
        const distinctIds = new Set(attempts.map((a) => a.execution.id));
        expect(createdCount).toBe(1);
        expect(distinctIds.size).toBe(1);
      }
    });

    it("enforces strict outbound delivery claim idempotency under concurrent bursts", async () => {
      const v1 = await repository.createWorkflow(
        `INV-10 delivery ${randomUUID()}`,
        simpleReplyDefinition("fictional delivery"),
      );
      await repository.publishWorkflowVersion(v1.workflowId, v1.version);
      await repository.setWorkflowEnabled(v1.workflowId, true);
      const trigger = await repository.createTrigger({
        name: "INV-10 delivery trigger",
        workflowId: v1.workflowId,
        workflowVersion: v1.version,
        conditions: parseTriggerConditions({
          chatIds: ["iMessage;-;fictional-inv10-delivery"],
        }),
        includeFromMe: false,
        enabled: true,
      });
      const binding = (await repository.listActiveTriggerBindings()).find(
        (b) => b.id === trigger!.id,
      )!;
      const envelope = makeEnvelope(
        `inv10-deliv-${randomUUID()}`,
        "fictional ping",
        "iMessage;-;fictional-inv10-delivery",
      );
      await seedArchivedMessage?.(envelope);
      const { execution } = await repository.createExecution({
        envelope,
        trigger: binding,
      });

      const idempotencyKey = `inv10-idem-${randomUUID()}`;
      const claims = await Promise.all(
        Array.from({ length: 12 }, () =>
          repository.claimDelivery({
            executionId: execution.id,
            nodeId: "reply-1",
            idempotencyKey,
            providerChatId: envelope.chat.providerChatId,
            replyToProviderMessageId: envelope.message.providerMessageId,
            bodyHash: "a".repeat(64),
          }),
        ),
      );
      expect(claims.filter((c) => c.created)).toHaveLength(1);
      expect(new Set(claims.map((c) => c.delivery.id)).size).toBe(1);
      expect(new Set(claims.map((c) => c.delivery.providerTempGuid)).size).toBe(
        1,
      );
    });

    it("never re-sends or allows manual retry once an outbound delivery is confirmed or unknown", async () => {
      const v1 = await repository.createWorkflow(
        `INV-10 no-resend ${randomUUID()}`,
        simpleReplyDefinition("fictional outbound message"),
      );
      await repository.publishWorkflowVersion(v1.workflowId, v1.version);
      await repository.setWorkflowEnabled(v1.workflowId, true);
      const isolatedChat = `iMessage;-;fictional-inv10-no-resend-${randomUUID()}`;
      const trigger = await repository.createTrigger({
        name: "INV-10 no-resend trigger",
        workflowId: v1.workflowId,
        workflowVersion: v1.version,
        conditions: parseTriggerConditions({ chatIds: [isolatedChat] }),
        includeFromMe: false,
        enabled: true,
      });
      const binding = (await repository.listActiveTriggerBindings()).find(
        (b) => b.id === trigger!.id,
      )!;

      // Case A: confirmed outbound delivery cannot be manually retried or resent.
      const confirmedEnvelope = makeEnvelope(
        `inv10-confirmed-${randomUUID()}`,
        "fictional ping",
        isolatedChat,
      );
      await seedArchivedMessage?.(confirmedEnvelope);
      const sentCommands: SendReplyCommand[] = [];
      const confirmingGateway: ReplyGateway = {
        sendReply: (cmd) => {
          sentCommands.push(cmd);
          return Promise.resolve({
            status: "confirmed",
            providerMessageId: `fictional-confirmed-${sentCommands.length}`,
          });
        },
      };
      const engine = new WorkflowEngine(
        repository,
        createDefaultNodeRegistry(repository, confirmingGateway),
      );
      await engine.handleMessage(confirmedEnvelope);
      // Duplicate webhook arrival for same message must not send again.
      await engine.handleMessage(confirmedEnvelope);
      expect(sentCommands).toHaveLength(1);

      const confirmedExecution = (
        await repository.listExecutionsForMessages([
          confirmedEnvelope.message.providerMessageId,
        ])
      ).find((item) => item.execution.triggerId === trigger!.id)!.execution;
      const confirmedRetry = await repository.createManualRetry(
        confirmedExecution.id,
        randomUUID(),
        new Date(Date.now() + 60_000),
      );
      expect(confirmedRetry.status).toBe("conflict");

      // Case B: failed execution whose outbound delivery is `unknown` MUST refuse manual retry.
      const unknownEnvelope = makeEnvelope(`inv10-unknown-${randomUUID()}`);
      await seedArchivedMessage?.(unknownEnvelope);
      const { execution: unknownExecution } = await repository.createExecution({
        envelope: unknownEnvelope,
        trigger: binding,
      });
      const { delivery: unknownDelivery } = await repository.claimDelivery({
        executionId: unknownExecution.id,
        nodeId: "reply-1",
        idempotencyKey: `inv10-unknown-${randomUUID()}`,
        providerChatId: unknownEnvelope.chat.providerChatId,
        replyToProviderMessageId: unknownEnvelope.message.providerMessageId,
        bodyHash: "b".repeat(64),
      });
      await repository.markDeliverySending(unknownDelivery.id);
      await repository.failDelivery(unknownDelivery.id, "unknown", {
        code: "GATEWAY_TIMEOUT",
        summary: "Fictional gateway timeout after dispatch.",
        retryable: false,
      });
      await repository.finishExecution(unknownExecution.id, "failed", {
        code: "GATEWAY_TIMEOUT",
        summary: "Fictional gateway timeout after dispatch.",
      });

      const unknownRetry = await repository.createManualRetry(
        unknownExecution.id,
        randomUUID(),
        new Date(Date.now() + 60_000),
      );
      expect(unknownRetry).toEqual({
        status: "conflict",
        reason: "outbound-result-unknown",
      });
    });

    it("guarantees in-place workflow edits bump revision monotonically while preserving immutable per-execution snapshots", async () => {
      const def1 = simpleReplyDefinition("fictional immutable v1");
      const v1 = await repository.createWorkflow(
        `INV-10 immutable ${randomUUID()}`,
        def1,
      );
      const publishedV1 = await repository.publishWorkflowVersion(
        v1.workflowId,
        v1.version,
      );
      expect(publishedV1?.status).toBe("published");
      const snapshotV1 = JSON.stringify(publishedV1!.definition);

      const trigger = await repository.createTrigger({
        name: "INV-10 trigger",
        workflowId: v1.workflowId,
        workflowVersion: 1,
        conditions: parseTriggerConditions({}),
        includeFromMe: false,
        enabled: true,
      });
      expect(trigger).not.toBeNull();
      const binding = (await repository.listActiveTriggerBindings()).find(
        (item) => item.id === trigger!.id,
      )!;
      const envelope = makeEnvelope(`fictional-inv10-snap-${randomUUID()}`);
      await seedArchivedMessage?.(envelope);
      const { execution } = await repository.createExecution({
        envelope,
        trigger: binding,
      });
      await repository.finishExecution(execution.id, "failed", {
        code: "FICTIONAL_ERR",
        summary: "fictional failure",
      });

      const def2 = simpleReplyDefinition("fictional immutable v2");
      const v2 = await repository.createWorkflowVersion(v1.workflowId, def2);
      expect(v2).not.toBeNull();
      expect(v2!.version).toBe(2);
      expect(v2!.id).toBe(v1.workflowId);

      // Editing a published workflow stages a draft; v1 stays live until v2 is published.
      expect(
        (await repository.getWorkflowVersion(v1.workflowId, 1))?.status,
      ).toBe("published");
      expect(
        (await repository.listActiveTriggerBindings()).find(
          (item) => item.id === trigger!.id,
        )?.workflowVersion,
      ).toBe(1);
      const publishedV2 = await repository.publishWorkflowVersion(
        v1.workflowId,
        2,
      );
      expect(publishedV2?.status).toBe("published");
      expect(JSON.stringify(publishedV2?.definition)).toBe(
        JSON.stringify(def2),
      );

      // Creating v3 allocates strictly monotonic revision 3.
      const v3 = await repository.createWorkflowVersion(
        v1.workflowId,
        simpleReplyDefinition("fictional immutable v3"),
      );
      expect(await repository.getWorkflowVersion(v1.workflowId, 1)).toBeNull();
      expect(v3?.version).toBe(3);
      const versions = await repository.listWorkflowVersions(v1.workflowId);
      expect(versions.map((v) => [v.version, v.status])).toEqual([
        [3, "validated"],
        [2, "published"],
      ]);

      // The historical execution's frozen definition_snapshot remains byte-for-byte
      // unchanged even after the workflow was edited to v2 and v3.
      const retry = await repository.createManualRetry(
        execution.id,
        randomUUID(),
        new Date(Date.now() - 60_000),
      );
      expect(retry.status).toBe("created");
      if (retry.status === "created") {
        expect(retry.trigger.workflowVersion).toBe(1);
        expect(JSON.stringify(retry.trigger.definition)).toBe(snapshotV1);
      }
    });
  });
}

// Always verify INV-10 against InMemoryWorkflowRepository on every `pnpm test`.
registerStateMachineInvariantSuite("InMemoryWorkflowRepository", () =>
  Promise.resolve({ repository: new InMemoryWorkflowRepository() }),
);

// Also verify INV-10 against real PostgreSQL constraints & transactions when TEST_DATABASE_URL is configured.
if (testDatabaseUrl !== undefined) {
  registerStateMachineInvariantSuite("PostgresWorkflowRepository", async () => {
    const dbName = `bubblepilot_inv10_${randomUUID().replaceAll("-", "")}_test`;
    const admin = new Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${dbName}"`);
    const address = new URL(testDatabaseUrl);
    address.pathname = `/${dbName}`;
    const connection = address.toString();
    const db = new Client({ connectionString: connection });
    await db.connect();
    try {
      for (const file of (
        await readdir(new URL("../migrations/", import.meta.url))
      )
        .filter((file) => file.endsWith(".sql"))
        .sort()) {
        await db.query(
          await readFile(
            new URL(`../migrations/${file}`, import.meta.url),
            "utf8",
          ),
        );
      }
    } finally {
      await db.end();
    }
    const repository = new PostgresWorkflowRepository(connection);
    const archive = new PostgresArchiveRepository(connection);
    return {
      repository,
      seedArchivedMessage: async (envelope) => {
        await archive.ingestMessage(envelope, true);
      },
      cleanup: async () => {
        await Promise.all([repository.close(), archive.close()]);
        await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
        await admin.end();
      },
    };
  });
}
