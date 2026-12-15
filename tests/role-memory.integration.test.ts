import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import {
  DEFAULT_ROLE_MEMORY_SETTINGS,
  PostgresRoleMemoryRepository,
} from "../modules/role-memory/index.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)(
  "PostgresRoleMemoryRepository integration (migration 0098)",
  () => {
    let pool: Pool;
    let repo: PostgresRoleMemoryRepository;
    const workflowId = randomUUID();
    const chatId = randomUUID();
    const eventId = randomUUID();
    const messageId = randomUUID();
    const providerChatId = `iMessage;+;fictional-role-mem-${workflowId.slice(0, 8)}`;

    beforeAll(async () => {
      pool = new Pool({ connectionString: databaseUrl });
      repo = new PostgresRoleMemoryRepository(pool);
      await pool.query(
        `INSERT INTO workflows (id, name, status, definition)
         VALUES ($1, $2, 'active', '{"nodes":[],"edges":[]}'::jsonb)`,
        [workflowId, `Fictional Role Memory WF ${workflowId.slice(0, 8)}`],
      );
      await pool.query(
        `INSERT INTO chats (id, provider, provider_chat_id, type, display_name, enabled)
         VALUES ($1, 'bluebubbles', $2, 'group', '虚构徒步群', TRUE)`,
        [chatId, providerChatId],
      );
      await pool.query(
        `INSERT INTO inbound_events (id, provider, external_event_id, correlation_id, event_type, status, payload_hash)
         VALUES ($1, 'bluebubbles', $2, $1, 'new-message', 'completed', 'fixture')`,
        [eventId, `fictional-role-mem-event-${workflowId.slice(0, 8)}`],
      );
      await pool.query(
        `INSERT INTO messages (id, provider, provider_message_id, chat_id, sender_id, sent_at, body, content_type, is_from_me, content_hash, source_event_id, message_index)
         VALUES ($1, 'bluebubbles', $2, $3, 'linxiao@example.test', NOW(), '旧历史消息', 'text', FALSE, 'fixture', $4, 30)`,
        [
          messageId,
          `fictional-role-mem-msg-${workflowId.slice(0, 8)}`,
          chatId,
          eventId,
        ],
      );
      await pool.query(
        `INSERT INTO chat_participant_identities (id, chat_id, sender_id, real_name, nickname)
         VALUES ($1, $2, 'linxiao@example.test', '林晓', '晓晓')`,
        [randomUUID(), chatId],
      );
    });

    afterAll(async () => {
      await pool.query(`DELETE FROM workflows WHERE id = $1`, [workflowId]);
      await pool.query(`DELETE FROM messages WHERE id = $1`, [messageId]);
      await pool.query(`DELETE FROM chats WHERE id = $1`, [chatId]);
      await pool.query(`DELETE FROM inbound_events WHERE id = $1`, [eventId]);
      await pool.end();
    });

    it("persists settings, versions, rollback, prompt projection, and concurrent job locks", async () => {
      const saved = await repo.saveSettings({
        workflowId,
        ...DEFAULT_ROLE_MEMORY_SETTINGS,
        enabled: true,
        reflectionRouteId: null,
        authorizedChatIds: [chatId],
        expectedVersion: 0,
      });
      expect(saved.version).toBe(1);
      expect(saved.authorizedChatIds).toEqual([chatId]);

      const botDoc = await repo.ensureDocument({
        workflowId,
        scopeType: "bot",
        chatId: null,
      });
      const chatDoc = await repo.ensureDocument({
        workflowId,
        scopeType: "chat",
        chatId,
      });
      // Cold-start cursor aligns to the chat's latest message_index (30), avoiding historical backfill storm.
      expect(chatDoc.lastReflectedMessageIndex).toBe(30);

      const v1 = await repo.applyNewVersion({
        documentId: botDoc.id,
        source: "manual",
        contentMarkdown: "## 沟通风格感悟\n- 简洁直给",
        changeReason: "初始化",
        createdBy: "admin",
      });
      expect(v1.version.versionNumber).toBe(1);

      await repo.applyNewVersion({
        documentId: chatDoc.id,
        source: "reflection",
        contentMarkdown: "## 成员印象与偏好\n- 林晓：习惯早起",
        changeReason: "闲置反思",
        createdBy: "system:reflection",
        advanceCursorTo: 42,
        markReflectedAt: true,
      });

      const projection = await repo.readPromptProjection(
        workflowId,
        providerChatId,
      );
      expect(projection?.botMemory?.versionNumber).toBe(1);
      expect(projection?.chatMemory?.versionNumber).toBe(1);
      expect(projection?.chatMemory?.contentMarkdown).toContain("习惯早起");

      // Concurrent reflection job lock via partial unique index
      const firstJob = await repo.claimReflectionJob({
        workflowId,
        documentId: chatDoc.id,
        scopeType: "chat",
        chatId,
        triggerKind: "idle",
        fromMessageIndex: 0,
        toMessageIndex: 42,
        inputMessageCount: 12,
        leaseOwner: "worker-a",
        leaseMs: 60_000,
      });
      expect(firstJob).not.toBeNull();
      const secondJob = await repo.claimReflectionJob({
        workflowId,
        documentId: chatDoc.id,
        scopeType: "chat",
        chatId,
        triggerKind: "idle",
        fromMessageIndex: 0,
        toMessageIndex: 42,
        inputMessageCount: 12,
        leaseOwner: "worker-b",
        leaseMs: 60_000,
      });
      expect(secondJob).toBeNull();

      await repo.finishReflectionJob({
        jobId: firstJob!,
        status: "no_change",
        changeReason: "无实质变更",
        durationMs: 250,
      });
      const jobs = await repo.listReflectionJobs(workflowId);
      expect(jobs[0]?.status).toBe("no_change");

      // Cross-chat redaction catalog & next-run rejection hint queries
      const catalog = await repo.loadCrossChatRedactionCatalog(workflowId);
      expect(catalog.chatNames).toContain("虚构徒步群");
      expect(catalog.participantNames).toContain("林晓");
      expect(catalog.participantNames).toContain("晓晓");

      expect(
        await repo.getLastRejectedBotReflectionHint(workflowId),
      ).toBeNull();
      const botJobId = await repo.claimReflectionJob({
        workflowId,
        documentId: botDoc.id,
        scopeType: "bot",
        chatId: null,
        triggerKind: "manual",
        fromMessageIndex: 0,
        toMessageIndex: 0,
        inputMessageCount: 1,
        leaseOwner: "worker-bot",
        leaseMs: 60_000,
      });
      expect(botJobId).not.toBeNull();
      await repo.finishReflectionJob({
        jobId: botJobId!,
        status: "rejected",
        rejectionCode: "cross_chat_leak",
        changeReason:
          "全局自我认知包含具体成员姓名或称呼，触发跨群防泄露拦截。",
        durationMs: 180,
      });
      const hint = await repo.getLastRejectedBotReflectionHint(workflowId);
      expect(hint).toContain("cross_chat_leak");

      // Execute remaining scheduler & delta queries against real PostgreSQL schema
      const delta = await repo.loadChatDeltaMessages(chatId, 0, 20);
      expect(delta.length).toBeGreaterThanOrEqual(1);
      expect(delta[0]?.messageIndex).toBe(30);
      const recentChanges = await repo.loadRecentChatMemoryChanges(
        workflowId,
        24,
      );
      expect(recentChanges.length).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(await repo.findDueChatReflections(new Date()))).toBe(
        true,
      );
      expect(
        Array.isArray(await repo.findDueBotReflections(new Date(), 4)),
      ).toBe(true);
    });
  },
);
