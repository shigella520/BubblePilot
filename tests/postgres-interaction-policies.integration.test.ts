import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { PostgresInteractionPolicyRepository } from "../modules/capabilities/index.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.runIf(testDatabaseUrl !== undefined)(
  "PostgresInteractionPolicyRepository",
  () => {
    let repository: PostgresInteractionPolicyRepository;
    let pool: Pool;
    let workflowId: string;
    let chatAId: string;
    let chatBId: string;
    let providerChatA: string;
    let providerChatB: string;

    beforeAll(() => {
      repository = new PostgresInteractionPolicyRepository(
        testDatabaseUrl ?? "",
      );
      pool = new Pool({ connectionString: testDatabaseUrl });
    });

    beforeEach(async () => {
      workflowId = randomUUID();
      chatAId = randomUUID();
      chatBId = randomUUID();
      providerChatA = `fictional-policy-chat-a-${workflowId}`;
      providerChatB = `fictional-policy-chat-b-${workflowId}`;

      await pool.query(
        `INSERT INTO workflows (id, name, status, definition, revision)
         VALUES ($1, $2, 'active', '{}'::jsonb, 1)`,
        [workflowId, `fictional-policy-workflow-${workflowId}`],
      );
      await pool.query(
        `INSERT INTO chats (id, provider, provider_chat_id, type, display_name, enabled)
         VALUES
           ($1, 'bluebubbles', $3, 'group', 'Fictional Group A', true),
           ($2, 'bluebubbles', $4, 'direct', 'Fictional Direct B', true)`,
        [chatAId, chatBId, providerChatA, providerChatB],
      );
      await pool.query(
        `INSERT INTO bot_triggers (
           id, name, workflow_id, conditions,
           include_from_me, enabled, message_enabled, idle_enabled, scheduled_enabled
         )
         VALUES (
           $1, $2, $3, '{}'::jsonb,
           false, true, true, false, false
         )`,
        [randomUUID(), `fictional-policy-trigger-${workflowId}`, workflowId],
      );
    });

    afterEach(async () => {
      await pool.query(
        "DELETE FROM workflow_interaction_policies WHERE workflow_id = $1",
        [workflowId],
      );
      await pool.query("DELETE FROM bot_triggers WHERE workflow_id = $1", [
        workflowId,
      ]);
      await pool.query("DELETE FROM workflows WHERE id = $1", [workflowId]);
      await pool.query("DELETE FROM chats WHERE id IN ($1, $2)", [
        chatAId,
        chatBId,
      ]);
    });

    afterAll(async () => {
      await Promise.all([repository.close(), pool.end()]);
    });

    it("enforces all-chat default with per-chat override and explicit deny", async () => {
      await expect(repository.isReady()).resolves.toBe(true);

      await repository.upsertPolicy({
        workflowId,
        capability: "message",
        chatScope: "all",
        chatId: null,
        enabled: true,
        config: {},
      });
      const denyRule = await repository.upsertPolicy({
        workflowId,
        capability: "message",
        chatScope: "chat",
        chatId: chatBId,
        enabled: false,
        config: {},
      });

      await expect(
        repository.evaluateForProviderChat(
          workflowId,
          "message",
          providerChatA,
        ),
      ).resolves.toMatchObject({ hasPolicies: true, enabled: true });

      await expect(
        repository.evaluateForProviderChat(
          workflowId,
          "message",
          providerChatB,
        ),
      ).resolves.toMatchObject({ hasPolicies: true, enabled: false });

      const effective = await repository.listEffectiveChats(
        workflowId,
        "message",
      );
      expect(effective?.chatIds).toContain(chatAId);
      expect(effective?.chatIds).not.toContain(chatBId);

      await expect(repository.deletePolicy(denyRule.id)).resolves.toMatchObject(
        { id: denyRule.id },
      );

      await expect(
        repository.evaluateForChatId(workflowId, "message", chatBId),
      ).resolves.toMatchObject({ hasPolicies: true, enabled: true });
    });

    it("syncs scheduled/idle trigger flags and resolves capability config", async () => {
      await repository.upsertPolicy({
        workflowId,
        capability: "scheduled",
        chatScope: "all",
        chatId: null,
        enabled: true,
        config: { timeZone: "Asia/Shanghai", memberPendingLimit: 15 },
      });
      await repository.upsertPolicy({
        workflowId,
        capability: "idle",
        chatScope: "all",
        chatId: null,
        enabled: false,
        config: {
          idleMinutes: 45,
          timeZone: "Asia/Shanghai",
          dailyLimit: 3,
          quietPeriods: [
            { days: [1, 2, 3, 4, 5, 6, 7], start: "23:00", end: "08:00" },
          ],
          taskInstruction: "Fictional idle instruction",
        },
      });
      await repository.upsertPolicy({
        workflowId,
        capability: "idle",
        chatScope: "chat",
        chatId: chatAId,
        enabled: true,
        config: {},
      });

      const triggerFlags = await pool.query<{
        idle_enabled: boolean;
        scheduled_enabled: boolean;
      }>(
        "SELECT idle_enabled, scheduled_enabled FROM bot_triggers WHERE workflow_id = $1",
        [workflowId],
      );
      expect(triggerFlags.rows[0]).toEqual({
        idle_enabled: true,
        scheduled_enabled: true,
      });

      const scheduled = await repository.resolveScheduledConfig(
        workflowId,
        providerChatA,
      );
      expect(scheduled).toEqual({
        hasPolicies: true,
        allowed: true,
        config: { timeZone: "Asia/Shanghai", memberPendingLimit: 15 },
      });

      const idle = await repository.resolveIdleEffectiveState(workflowId);
      expect(idle.hasPolicies).toBe(true);
      expect(idle.providerChatIds).toEqual([providerChatA]);
      expect(idle.config.idleMinutes).toBe(45);
      expect(idle.config.dailyLimit).toBe(3);
    });

    it("evaluates group and direct independent defaults with chat override precedence", async () => {
      await repository.upsertPolicy({
        workflowId,
        capability: "message",
        chatScope: "all",
        chatId: null,
        enabled: false,
        config: {},
      });
      await repository.upsertPolicy({
        workflowId,
        capability: "message",
        chatScope: "direct",
        chatId: null,
        enabled: true,
        config: {},
      });
      await repository.upsertPolicy({
        workflowId,
        capability: "message",
        chatScope: "group",
        chatId: null,
        enabled: false,
        config: {},
      });

      // chatA is group -> blocked by group=false; chatB is direct -> allowed by direct=true
      await expect(
        repository.evaluateForProviderChat(
          workflowId,
          "message",
          providerChatA,
        ),
      ).resolves.toMatchObject({ hasPolicies: true, enabled: false });
      await expect(
        repository.evaluateForProviderChat(
          workflowId,
          "message",
          providerChatB,
        ),
      ).resolves.toMatchObject({ hasPolicies: true, enabled: true });

      const effective = await repository.listEffectiveChats(
        workflowId,
        "message",
      );
      expect(effective?.chatIds).toContain(chatBId);
      expect(effective?.chatIds).not.toContain(chatAId);
    });
  },
);
