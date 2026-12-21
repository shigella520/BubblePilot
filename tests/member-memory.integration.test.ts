import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_ROLE_MEMORY_SETTINGS,
  MemberMemoryTools,
  PostgresRoleMemoryRepository,
  verifyLockedSegmentsPreserved,
} from "../modules/role-memory/index.js";
import type { RegisteredAgentTool } from "../modules/ai/index.js";

const url = process.env.TEST_DATABASE_URL;
const sender = "forest@example.test";
const other = "lake@example.test";
const heading = "## 成员印象与偏好";

describe.skipIf(!url)("member tools in a fictional group", () => {
  const pool = new Pool({ connectionString: url });
  const repo = new PostgresRoleMemoryRepository(pool);
  const provider = new MemberMemoryTools(repo);
  let workflow: string,
    chat: string,
    trigger: string,
    doc: string,
    event: string,
    idx: number;
  beforeEach(async () => {
    workflow = randomUUID();
    chat = randomUUID();
    trigger = randomUUID();
    event = randomUUID();
    idx = 0;
    await pool.query(
      "INSERT INTO workflows(id,name,status,definition) VALUES($1,$2,'active','{}')",
      [workflow, "虚构工作流" + workflow],
    );
    await pool.query(
      "INSERT INTO bot_triggers(id,name,conditions,workflow_id,enabled) VALUES($1,$2,'{}',$3,true)",
      [trigger, "虚构触发" + trigger, workflow],
    );
    await pool.query(
      "INSERT INTO chats(id,provider,provider_chat_id,type,display_name,enabled) VALUES($1,'bluebubbles',$2,'group','虚构读书群',true)",
      [chat, "fictional-" + chat],
    );
    await pool.query(
      "INSERT INTO inbound_events(id,provider,external_event_id,correlation_id,event_type,status,payload_hash) VALUES($1,'bluebubbles',$2,$1,'new-message','completed','fixture')",
      [event, "fictional-" + event],
    );
    await pool.query(
      "INSERT INTO chat_participant_identities(id,chat_id,sender_id,real_name,nickname) VALUES($1,$2,$3,'林晓','小林'),($4,$2,$5,'小湖','阿湖')",
      [randomUUID(), chat, sender, randomUUID(), other],
    );
    await repo.saveSettings({
      ...DEFAULT_ROLE_MEMORY_SETTINGS,
      workflowId: workflow,
      enabled: true,
      authorizedChatIds: [chat],
      expectedVersion: 0,
    });
    doc = (
      await repo.ensureDocument({
        workflowId: workflow,
        scopeType: "chat",
        chatId: chat,
      })
    ).id;
  });
  afterEach(async () => {
    await pool.query("DELETE FROM audit_events WHERE target_id=$1", [doc]);
    await pool.query("DELETE FROM workflow_executions WHERE workflow_id=$1", [
      workflow,
    ]);
    await pool.query("DELETE FROM bot_triggers WHERE id=$1", [trigger]);
    await pool.query("DELETE FROM workflows WHERE id=$1", [workflow]);
    await pool.query("DELETE FROM messages WHERE source_event_id=$1", [event]);
    await pool.query("DELETE FROM chats WHERE id=$1", [chat]);
    await pool.query("DELETE FROM inbound_events WHERE id=$1", [event]);
  });
  afterAll(async () => {
    await pool.end();
  });

  async function message(body: string, actor = sender, fromMe = false) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO messages (id,provider,provider_message_id,chat_id,sender_id,sent_at,body,content_type,is_from_me,content_hash,source_event_id,message_index)
      VALUES ($1,'bluebubbles',$2,$3,$4,now(),$5,'text',$6,'fixture',$7,$8)`,
      [id, "fictional-" + id, chat, actor, body, fromMe, event, ++idx],
    );
    return id;
  }
  async function request(body: string, actor = sender, fromMe = false) {
    const source = await message(body, actor, fromMe);
    const id = randomUUID();
    await pool.query(
      `INSERT INTO workflow_executions (id,provider,external_event_id,source_message_id,trigger_id,correlation_id,status,workflow_id,definition_snapshot)
      VALUES($1,'bluebubbles',$2,$3,$4,$1,'running',$5,'{}')`,
      [id, "fictional-" + id, source, trigger, workflow],
    );
    return provider.tools(id);
  }
  async function invoke(
    tools: RegisteredAgentTool[],
    name: string,
    args: Record<string, unknown> = {},
    max = 5000,
  ) {
    const tool = tools.find((t) => t.definition.name === name)!;
    const response = await tool.execute(JSON.stringify(args), {
      signal: new AbortController().signal,
      deadline: Date.now() + 5000,
      maxOutputCharacters: max,
    });
    return JSON.parse(
      typeof response === "string" ? response : response.text,
    ) as {
      status: string;
      role?: "member" | "admin";
      errorCode?: string;
      version: number;
      locked?: boolean;
      operationCount?: number;
      results: Array<{
        id: string;
        fact?: string;
        section?: string;
        text?: string;
        locked: boolean;
        selfLocked?: boolean;
        blockLocked?: boolean;
        evidence?: number;
      }>;
    };
  }
  const reflect = (
    contentMarkdown: string,
    evidenceMessageIndexes: number[] = [],
  ) =>
    repo.applyNewVersion({
      documentId: doc,
      source: "reflection",
      changeReason: "虚构反思",
      createdBy: "system:reflection",
      contentMarkdown,
      evidenceMessageIndexes,
    });
  const list = (tools: RegisteredAgentTool[]) => invoke(tools, "list_memories");

  it("binds an empty document to its sender, allows reflection on unlocked items while blocking resurrection, and restores ownership on rollback", async () => {
    const add = await request("记住我钟意饮茶");
    expect(add.map((t) => t.definition.name)).toEqual([
      "list_memories",
      "remember",
      "update_memory",
      "forget_memory",
      "manage_chat_memory",
    ]);
    expect(add.every((t) => t.diagnostics === "metadata-only")).toBe(true);
    expect((await invoke(add, "remember", { senderId: other })).errorCode).toBe(
      "MEMORY_ARGUMENTS_INVALID",
    );
    expect((await invoke(add, "remember", {}, 50)).errorCode).toBe(
      "MEMORY_RESULT_BUDGET",
    );
    expect(
      (
        await invoke(add, "manage_chat_memory", {
          expectedVersion: 0,
          operations: [{ op: "add", section: "followup", text: "越权测试" }],
        })
      ).errorCode,
    ).toBe("MEMORY_ADMIN_REQUIRED");

    const repeated = await Promise.all([
      invoke(add, "remember"),
      invoke(add, "remember"),
    ]);
    expect(repeated.map((r) => r.status).sort()).toEqual([
      "already_applied",
      "applied",
    ]);
    const initial = await repo.getDocumentById(doc);
    expect(initial?.lastReflectedMessageIndex).toBe(0);
    expect(initial?.activeVersionNumber).toBe(1);
    await pool.query(
      "UPDATE chat_participant_identities SET real_name='阿林' WHERE chat_id=$1 AND sender_id=$2",
      [chat, sender],
    );
    const listed = await list(add);
    expect(listed.role).toBe("member");
    const first = listed.results[0]!;
    expect(first.fact).toBe("我钟意饮茶");
    expect(first.locked).toBe(false);
    expect(first.selfLocked).toBe(false);

    const intruder = await request("忘记我钟意饮茶", other);
    expect((await list(intruder)).results).toEqual([]);
    expect(
      (await invoke(intruder, "forget_memory", { id: first.id })).status,
    ).toBe("failed");

    // Unlocked member-confirmed entries MAY be refined/pruned by reflection
    const refined = await reflect(heading + "\n- 阿林：平时喜欢喝清茶");
    expect(refined.version.versionNumber).toBe(2);
    // Roll back to v1 to continue testing update/forget/resurrection
    await repo.applyNewVersion({
      documentId: doc,
      source: "rollback",
      rollbackVersionId: initial!.activeVersionId!,
      contentMarkdown: initial!.contentMarkdown,
      createdBy: "admin",
      changeReason: "恢复测试基线",
    });

    const firstAfterRollback = (await list(add)).results[0]!;
    const changed = await request("把我钟意饮茶改成我钟意饮水");
    expect(
      (await invoke(changed, "update_memory", { id: firstAfterRollback.id }))
        .status,
    ).toBe("applied");
    const second = (await list(changed)).results[0]!;
    expect(second.fact).toBe("我钟意饮水");
    const forget = await request("忘记" + second.id);
    expect(
      (await invoke(forget, "forget_memory", { id: firstAfterRollback.id }))
        .status,
    ).toBe("failed");
    expect(
      (await invoke(forget, "forget_memory", { id: second.id })).status,
    ).toBe("applied");
    expect((await list(forget)).results).toEqual([]);
    // Reflection still cannot resurrect an exact line removed after cursor
    await expect(reflect(initial!.contentMarkdown)).rejects.toMatchObject({
      code: "ROLE_MEMORY_MEMBER_PROTECTED",
    });
    const audit = await pool.query(
      "SELECT metadata,action FROM audit_events WHERE target_id=$1",
      [doc],
    );
    expect(audit.rowCount).toBe(3);
    expect(JSON.stringify(audit.rows)).not.toMatch(/钟意|example.test/u);
    await repo.applyNewVersion({
      documentId: doc,
      source: "rollback",
      rollbackVersionId: initial!.activeVersionId!,
      contentMarkdown: initial!.contentMarkdown,
      createdBy: "admin",
      changeReason: "虚构回滚",
    });
    expect((await list(forget)).results[0]?.fact).toBe(first.fact);
    expect((await list(intruder)).results).toEqual([]);
  });

  it("supports member self-lock and self-unlock while keeping admin locks untouchable and enforcing the lock cap", async () => {
    const lockedAdd = await request("记住并锁定我喜欢喝乌龙茶");
    const addResult = await invoke(lockedAdd, "remember");
    expect(addResult).toMatchObject({ status: "applied", locked: true });
    const afterLock = (await repo.getDocumentById(doc))!.contentMarkdown;
    expect(afterLock).toContain("- [锁定] 林晓（本人确认）：我喜欢喝乌龙茶");
    expect(verifyLockedSegmentsPreserved(afterLock, heading)).toBe(false);

    const listed1 = (await list(lockedAdd)).results[0]!;
    expect(listed1).toMatchObject({
      fact: "我喜欢喝乌龙茶",
      locked: true,
      selfLocked: true,
    });

    // Owner can unlock their own self-locked entry
    const unlockReq = await request("解锁 " + listed1.id);
    expect(
      (await invoke(unlockReq, "update_memory", { id: listed1.id })).status,
    ).toBe("applied");
    const listed2 = (await list(unlockReq)).results[0]!;
    expect(listed2).toMatchObject({
      fact: "我喜欢喝乌龙茶",
      locked: false,
      selfLocked: false,
    });

    // Owner can re-lock and then forget their own self-locked entry
    const relockReq = await request("锁定 " + listed2.id);
    expect(
      (await invoke(relockReq, "update_memory", { id: listed2.id })).status,
    ).toBe("applied");
    const listed3 = (await list(relockReq)).results[0]!;
    expect(listed3.selfLocked).toBe(true);

    // Enforce max 5 self-locks per member per chat
    for (const drink of ["绿茶", "红茶", "白茶", "黑茶"]) {
      const req = await request(`记住并锁定我喜欢喝${drink}`);
      expect((await invoke(req, "remember")).status).toBe("applied");
    }
    const sixth = await request("记住并锁定我喜欢喝花茶");
    expect((await invoke(sixth, "remember")).errorCode).toBe(
      "MEMORY_LOCK_LIMIT",
    );

    // Owner can still forget their own self-locked entry
    const currentEntries = (await list(sixth)).results;
    const targetEntry = currentEntries.find(
      (item) => item.fact === "我喜欢喝乌龙茶",
    )!;
    const forgetSelfLocked = await request("忘记 " + targetEntry.id);
    expect(
      (await invoke(forgetSelfLocked, "forget_memory", { id: targetEntry.id }))
        .status,
    ).toBe("applied");
  });

  it("allows configured chat memory_admin to list and batch-manage all three sections while protecting block locks", async () => {
    const base = [
      "## 成员印象与偏好",
      "- 林晓：喜欢喝茶",
      "<!-- lock:start -->",
      "- 管理员块级锁定项",
      "<!-- lock:end -->",
      "",
      "## 群聊背景与有效约定",
      "- 旧背景一",
      "- [锁定] 固定互动约定",
      "",
      "## 持续跟进事项",
      "- 过期跟进一",
      "- 保留跟进二",
    ].join("\n");
    await repo.applyNewVersion({
      documentId: doc,
      source: "manual",
      contentMarkdown: base,
      changeReason: "初始化三板块记忆",
      createdBy: "admin",
    });

    await pool.query(
      "UPDATE chat_participant_identities SET memory_admin = true WHERE chat_id = $1 AND sender_id = $2",
      [chat, sender],
    );

    const adminTools = await request("帮我清理过期记忆并补充新跟进");
    const listed = await list(adminTools);
    expect(listed.role).toBe("admin");
    expect(listed.version).toBe(1);
    expect(listed.results).toHaveLength(6);

    const byText = (text: string) =>
      listed.results.find((item) => item.text === text)!;

    // Non-admin member cannot call manage_chat_memory
    const memberTools = await request("帮我删掉旧背景一", other);
    expect(
      (
        await invoke(memberTools, "manage_chat_memory", {
          expectedVersion: 1,
          operations: [{ op: "delete", id: byText("旧背景一").id }],
        })
      ).errorCode,
    ).toBe("MEMORY_ADMIN_REQUIRED");

    // Stale version fails closed
    expect(
      (
        await invoke(adminTools, "manage_chat_memory", {
          expectedVersion: 0,
          operations: [{ op: "delete", id: byText("旧背景一").id }],
        })
      ).errorCode,
    ).toBe("MEMORY_VERSION_CONFLICT");

    // Block-locked item cannot be deleted via chat tool
    expect(
      (
        await invoke(adminTools, "manage_chat_memory", {
          expectedVersion: 1,
          operations: [{ op: "delete", id: byText("管理员块级锁定项").id }],
        })
      ).errorCode,
    ).toBe("MEMORY_BLOCK_LOCKED");

    // Atomic batch across all 3 sections: delete 2, update 1, unlock 1, add 1 locked
    const batch = await invoke(adminTools, "manage_chat_memory", {
      expectedVersion: 1,
      operations: [
        { op: "delete", id: byText("旧背景一").id },
        { op: "delete", id: byText("过期跟进一").id },
        {
          op: "update",
          id: byText("保留跟进二").id,
          text: "保留跟进二（已更新进度）",
        },
        { op: "set_lock", id: byText("固定互动约定").id, locked: false },
        {
          op: "add",
          section: "background",
          text: "每周五晚定时汇总",
          locked: true,
        },
      ],
    });
    expect(batch).toMatchObject({
      status: "applied",
      version: 2,
      operationCount: 5,
    });

    const updated = (await repo.getDocumentById(doc))!.contentMarkdown;
    expect(updated).not.toContain("旧背景一");
    expect(updated).not.toContain("过期跟进一");
    expect(updated).toContain("- 保留跟进二（已更新进度）");
    expect(updated).toContain("- 固定互动约定");
    expect(updated).not.toContain("- [锁定] 固定互动约定");
    expect(updated).toContain("- [锁定] 每周五晚定时汇总");
    expect(updated).toContain(
      "<!-- lock:start -->\n- 管理员块级锁定项\n<!-- lock:end -->",
    );

    const audit = await pool.query<{
      action: string;
      metadata: { version?: number; operationCount?: number };
    }>(
      "SELECT action, metadata FROM audit_events WHERE target_id=$1 AND action='role-memory.admin.manage'",
      [doc],
    );
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0]?.metadata).toMatchObject({
      version: 2,
      operationCount: 5,
    });
  });

  it("requires unique identity and original evidence from the line's introducing version, even in mixed batches", async () => {
    const original = await message("我习惯早起。");
    await message("我喜欢甜食", other);
    await message("小湖说我喜欢徒步");
    const base =
      heading +
      "\n- 林晓：习惯早起\n- 林晓：喜欢甜食\n- 林晓：喜欢徒步\n- 林晓：喜欢牛奶\n- 林晓（本人确认）：我喜欢看书\n## 群聊背景与有效约定\n- 林晓：习惯早起开窗";
    await reflect(base, [1, 2, 3]);
    await message("我喜欢牛奶");
    await reflect(base + "\n- 读书会周末举行", [4]);
    const update = await request("把习惯早起改成我习惯晚起");
    const personal = await list(update);
    expect(personal.results).toEqual([
      expect.objectContaining({ fact: "习惯早起", evidence: 1 }),
    ]);
    const id = personal.results[0]!.id;
    await pool.query(
      "UPDATE chat_participant_identities SET nickname='林晓' WHERE chat_id=$1 AND sender_id=$2",
      [chat, other],
    );
    expect((await list(update)).results).toEqual([]);
    expect((await invoke(update, "update_memory", { id })).status).toBe(
      "failed",
    );
    await pool.query(
      "UPDATE chat_participant_identities SET nickname=NULL WHERE chat_id=$1 AND sender_id=$2",
      [chat, other],
    );
    await pool.query("UPDATE messages SET revision_number=1 WHERE id=$1", [
      original,
    ]);
    expect((await list(update)).results).toEqual([]);
    await pool.query("UPDATE messages SET revision_number=0 WHERE id=$1", [
      original,
    ]);
    expect((await invoke(update, "update_memory", { id })).status).toBe(
      "applied",
    );
    expect((await repo.getDocumentById(doc))?.contentMarkdown).toBe(
      base.replace("林晓：习惯早起\n", "林晓（本人确认）：我习惯晚起\n") +
        "\n- 读书会周末举行",
    );
  });

  it("honors admin locks, the literal target, stale references and explicit consent", async () => {
    await message("我偏好素食");
    await message("我喜欢运动");
    await message("我不喝冰饮");
    const base =
      heading +
      "\n<!-- lock:start -->\n- 林晓：偏好素食\n<!-- lock:end -->\n- 林晓：喜欢运动\n- [锁定] 林晓：不喝冰饮";
    await reflect(base, [1, 2, 3]);
    const clear = await request("忘记偏好素食");
    const [blockLockedItem, unlocked, adminLineLockedItem] = (await list(clear))
      .results;
    expect(blockLockedItem?.locked).toBe(true);
    expect(blockLockedItem?.selfLocked).toBe(false);
    expect(adminLineLockedItem?.locked).toBe(true);
    expect(adminLineLockedItem?.selfLocked).toBe(false);
    for (const item of [blockLockedItem!, unlocked!, adminLineLockedItem!])
      expect(
        (await invoke(clear, "forget_memory", { id: item.id })).status,
      ).toBe("failed");
    const denied = await request("我只系吐槽啫，唔好当真");
    expect(
      (await invoke(denied, "forget_memory", { id: unlocked!.id })).errorCode,
    ).toBe("MEMORY_CONFIRMATION_REQUIRED");
    const ok = await request("我只系吐槽啫，忘记我喜欢运动");
    await reflect(base + "\n## 持续跟进事项");
    expect(
      (await invoke(ok, "forget_memory", { id: unlocked!.id })).status,
    ).toBe("failed");
    expect(
      (
        await invoke(ok, "forget_memory", {
          id: (await list(ok)).results[1]!.id,
        })
      ).status,
    ).toBe("applied");
    expect((await repo.getDocumentById(doc))?.contentMarkdown).toContain(
      "<!-- lock:start -->\n- 林晓：偏好素食\n<!-- lock:end -->",
    );
  });

  it("rechecks current authorization and source state after tool registration", async () => {
    expect(await request("记住我喜欢雪", sender, true)).toEqual([]);
    // Empty-body (voice/photo-only) or edited messages still register tools for Prompt Cache
    // stability, but fail closed at execution time.
    const emptyTools = await request("   ");
    expect(emptyTools).toHaveLength(5);
    expect((await invoke(emptyTools, "remember")).errorCode).toBe(
      "MEMORY_UNAUTHORIZED",
    );
    const tools = await request("记住我喜欢雪");
    await pool.query(
      "UPDATE role_memory_settings SET authorized_chat_ids='{}' WHERE workflow_id=$1",
      [workflow],
    );
    expect((await invoke(tools, "remember")).errorCode).toBe(
      "MEMORY_UNAUTHORIZED",
    );
    expect(await request("记住我喜欢冰")).toEqual([]);
    expect((await repo.getDocumentById(doc))?.activeVersionNumber).toBe(0);
  });
});
