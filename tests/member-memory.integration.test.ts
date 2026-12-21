import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_ROLE_MEMORY_SETTINGS,
  MemberMemoryTools,
  PostgresRoleMemoryRepository,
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
    args: Record<string, string> = {},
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
      errorCode?: string;
      version: number;
      results: Array<{
        id: string;
        fact: string;
        locked: boolean;
        evidence: number;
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

  it("binds an empty document to its sender, versions every change once and restores ownership on rollback", async () => {
    const add = await request("记住我钟意饮茶");
    expect(add.map((t) => t.definition.name)).toEqual([
      "list_memories",
      "remember",
      "update_memory",
      "forget_memory",
    ]);
    expect(add.every((t) => t.diagnostics === "metadata-only")).toBe(true);
    expect((await invoke(add, "remember", { senderId: other })).errorCode).toBe(
      "MEMORY_ARGUMENTS_INVALID",
    );
    expect((await invoke(add, "remember", {}, 50)).errorCode).toBe(
      "MEMORY_RESULT_BUDGET",
    );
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
    const first = (await list(add)).results[0]!;
    expect(first.fact).toBe("我钟意饮茶");
    const intruder = await request("忘记我钟意饮茶", other);
    expect((await list(intruder)).results).toEqual([]);
    expect(
      (await invoke(intruder, "forget_memory", { id: first.id })).status,
    ).toBe("failed");
    await expect(reflect(heading)).rejects.toMatchObject({
      code: "ROLE_MEMORY_MEMBER_PROTECTED",
    });
    const changed = await request("把我钟意饮茶改成我钟意饮水");
    expect(
      (await invoke(changed, "update_memory", { id: first.id })).status,
    ).toBe("applied");
    const second = (await list(changed)).results[0]!;
    expect(second.fact).toBe("我钟意饮水");
    const forget = await request("忘记" + second.id);
    expect(
      (await invoke(forget, "forget_memory", { id: first.id })).status,
    ).toBe("failed");
    expect(
      (await invoke(forget, "forget_memory", { id: second.id })).status,
    ).toBe("applied");
    expect((await list(forget)).results).toEqual([]);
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

  it("honors locks, the literal target, stale references and explicit consent", async () => {
    await message("我偏好素食");
    await message("我喜欢运动");
    const base =
      heading +
      "\n<!-- lock:start -->\n- 林晓：偏好素食\n<!-- lock:end -->\n- 林晓：喜欢运动\n- [锁定] 林晓：不喝冰饮";
    await reflect(base, [1, 2]);
    const clear = await request("忘记偏好素食");
    const [locked, unlocked] = (await list(clear)).results;
    expect(locked?.locked).toBe(true);
    for (const item of [locked!, unlocked!])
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
    expect(emptyTools).toHaveLength(4);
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
