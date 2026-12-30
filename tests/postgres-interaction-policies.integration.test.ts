import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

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

      await pool.query("DELETE FROM workflow_interaction_policies");
      await pool.query("DELETE FROM bot_triggers");
      await pool.query("DELETE FROM workflows WHERE name LIKE 'fictional-%'");
      await pool.query(
        "DELETE FROM chats WHERE provider_chat_id LIKE 'fictional-%'",
      );

      await pool.query(
        `INSERT INTO workflows (id, name, description, status, latest_version)
         VALUES ($1, 'fictional-policy-workflow', 'Fictional workflow', 'active', 1)`,
        [workflowId],
      );
      await pool.query(
        `INSERT INTO chats (id, provider, provider_chat_id, type, display_name, enabled)
         VALUES
           ($1, 'bluebubbles', 'fictional-chat-a', 'group', 'Fictional Group A', true),
           ($2, 'bluebubbles', 'fictional-chat-b', 'direct', 'Fictional Direct B', true)`,
        [chatAId, chatBId],
      );
      await pool.query(
        `INSERT INTO bot_triggers (
           id, name, workflow_id, workflow_version, conditions,
           include_from_me, enabled, message_enabled, idle_enabled, scheduled_enabled
         )
         VALUES (
           $1, 'fictional-trigger', $2, 1, '{}'::jsonb,
           false, true, true, false, false
         )`,
        [randomUUID(), workflowId],
      );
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
          "fictional-chat-a",
        ),
      ).resolves.toMatchObject({ hasPolicies: true, enabled: true });

      await expect(
        repository.evaluateForProviderChat(
          workflowId,
          "message",
          "fictional-chat-b",
        ),
      ).resolves.toMatchObject({ hasPolicies: true, enabled: false });

      const effective = await repository.listEffectiveChats(
        workflowId,
        "message",
      );
      expect(effective?.chatIds).toEqual([chatAId]);

      await expect(repository.deletePolicy(denyRule.id)).resolves.toBe(true);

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
        "fictional-chat-a",
      );
      expect(scheduled).toEqual({
        hasPolicies: true,
        allowed: true,
        config: { timeZone: "Asia/Shanghai", memberPendingLimit: 15 },
      });

      const idle = await repository.resolveIdleEffectiveState(workflowId);
      expect(idle.hasPolicies).toBe(true);
      expect(idle.providerChatIds).toEqual(["fictional-chat-a"]);
      expect(idle.config.idleMinutes).toBe(45);
      expect(idle.config.dailyLimit).toBe(3);
    });
  },
);
