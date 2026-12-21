import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AgentToolContext, RegisteredAgentTool } from "../ai/index.js";
import { hashJson, sha256 } from "../shared/canonical-json.js";
import {
  displayLabel,
  memberCommand,
  personalHeading,
  personalLines,
  supportsLegacyFact,
  targetMatches,
  uniquelyNames,
  type MemberBindings,
  type Participant,
  type PersonalLine,
} from "./member-memory-policy.js";
import {
  normalizeMemoryMarkdown,
  verifyLockedSegmentsPreserved,
} from "./role-memory-guardrails.js";
import type { PostgresRoleMemoryRepository } from "./role-memory-repository.js";

export const memberMemoryInstruction =
  "仅在当前发言人明确要求时管理本人在本聊天的角色记忆。先用 list_memories 查可核实条目，不能凭聊天历史、转述、吐槽、玩笑或称呼授权。不得代改其他成员、群约定或全局记忆。每条消息最多改一项，内容由服务器从原消息提取。只在工具成功后确认。目标不明确时请本人按示例带编号重发；查不到不代表没有记录，无法核实或锁定请联系后台管理员。忘记只移除当前角色记忆，历史版本和聊天记录仍保留。";

const empty = z.strictObject({});
const target = z.strictObject({ id: z.string().regex(/^[a-f0-9]{12}$/u) });
const schemas = {
  list_memories: empty,
  remember: empty,
  update_memory: target,
  forget_memory: target,
};
type ToolName = keyof typeof schemas;
const descriptions: Record<ToolName, string> = {
  list_memories:
    "列出本群当前发言人可核实的个人条目，返回版本相关编号 id、内容及锁定状态。仅用于本人查询或维护。",
  remember:
    "仅按本人明确指示新增一条第一人称偏好，例如「记住我喜欢喝茶」。无需传正文。",
  update_memory:
    "用 list_memories 返回的 id 更正一条本人记忆。原消息须为「把旧原文或编号改成我喜欢喝茶」。",
  forget_memory:
    "用 list_memories 返回的 id 移除一条本人记忆。原消息须为「忘记旧原文或编号」。不删除历史版本或聊天记录。",
};

interface Scope {
  document_id: string;
  chat_id: string;
  sender_id: string;
  message_id: string;
  message_index: string;
  body: string;
  nickname: string | null;
  correlation_id: string;
  content_markdown: string;
  active_version_id: string | null;
  active_version_number: number;
  chat_max_chars: number;
}

async function executionScope(
  db: Pool | PoolClient,
  executionId: string,
  lock: boolean,
) {
  const result = await db.query<Scope>(
    `SELECT d.id AS document_id,d.content_markdown,d.active_version_id,d.active_version_number,
       m.chat_id,m.sender_id,m.id AS message_id,m.message_index,m.body,
       e.correlation_id,e.bot_identity->>'nickname' AS nickname,s.chat_max_chars
     FROM workflow_executions e
     JOIN messages m ON m.id=e.source_message_id
     JOIN chats c ON c.id=m.chat_id
     JOIN workflows w ON w.id=e.workflow_id AND w.revision=e.workflow_revision
     JOIN bot_triggers t ON t.id=e.trigger_id AND t.workflow_id=w.id
     JOIN role_memory_settings s ON s.workflow_id=w.id
     JOIN role_memory_documents d ON d.workflow_id=w.id AND d.chat_id=c.id
       AND d.scope_type='chat' AND d.slot_key='chat_memory' AND d.slot_type='markdown_block'
     WHERE e.id=$1 AND e.status='running' AND e.trigger_event IS NULL
       AND e.retry_of_execution_id IS NULL AND (e.target_chat_id IS NULL OR e.target_chat_id=c.id)
       AND w.status='active' AND w.deleted_at IS NULL AND t.enabled AND t.message_enabled AND t.deleted_at IS NULL
       AND c.enabled AND c.deleted_at IS NULL AND s.enabled AND s.chat_memory_enabled
       AND c.id=ANY(s.authorized_chat_ids)
       AND m.revision_state='active' AND m.content_redacted_at IS NULL
       AND NOT m.is_from_me AND btrim(m.sender_id)<>''
       AND (bot_message_author(m.id)->>'kind')='participant'
       ${lock ? "AND m.revision_number=0 AND btrim(COALESCE(m.body,''))<>'' FOR SHARE OF e,m,c,w,t,s FOR UPDATE OF d" : ""}`,
    [executionId],
  );
  return result.rows[0];
}

// Version-wide evidence is not sufficient. Locate the start of the current
// uninterrupted run of each line, then match the original sender and sentence.
async function legacyEvidence(
  client: PoolClient,
  scope: Scope,
  candidates: PersonalLine[],
) {
  const verified = new Map<string, number>();
  if (!candidates.length) return verified;
  const result = await client.query<{
    line: string;
    body: string;
    message_index: string;
  }>(
    `SELECT candidate.line,m.body,m.message_index
     FROM unnest($2::text[]) AS candidate(line)
     JOIN role_memory_document_versions v ON v.document_id=$1 AND v.source='reflection'
       AND v.version_number=1+COALESCE((
         SELECT p.version_number FROM role_memory_document_versions p
         WHERE p.document_id=$1 AND NOT candidate.line=ANY(string_to_array(p.content_markdown,chr(10)))
         ORDER BY p.version_number DESC LIMIT 1
       ),0)
     JOIN messages m ON m.chat_id=$3 AND m.sender_id=$4
       AND m.message_index=ANY(v.evidence_message_indexes)
     WHERE m.revision_state='active' AND m.revision_number=0 AND m.content_redacted_at IS NULL
       AND m.body IS NOT NULL AND NOT m.is_from_me AND m.created_at<=v.created_at
       AND (bot_message_author(m.id)->>'kind')='participant'
     FOR SHARE OF m`,
    [
      scope.document_id,
      candidates.map((c) => c.line),
      scope.chat_id,
      scope.sender_id,
    ],
  );
  for (const row of result.rows) {
    const entry = candidates.find((c) => c.line === row.line);
    if (entry && supportsLegacyFact(row.body, entry.fact))
      verified.set(row.line, Number(row.message_index));
  }
  return verified;
}

async function ownedEntries(
  client: PoolClient,
  scope: Scope,
  roster: Participant[],
  owner: string,
) {
  const lines = personalLines(scope.content_markdown);
  const bindings =
    (
      await client.query<{ member_entries: MemberBindings }>(
        "SELECT member_entries FROM role_memory_document_versions WHERE document_id=$1 AND id=$2",
        [scope.document_id, scope.active_version_id],
      )
    ).rows[0]?.member_entries ?? {};
  const legacy = await legacyEvidence(
    client,
    scope,
    lines.filter(
      (entry) =>
        !entry.confirmed && uniquelyNames(entry.label, scope.sender_id, roster),
    ),
  );
  return lines.flatMap((entry) => {
    const binding = bindings[sha256(entry.line)];
    const evidence = entry.confirmed
      ? binding?.owner === owner
        ? binding.evidence
        : undefined
      : legacy.get(entry.line);
    if (evidence === undefined) return [];
    return [
      {
        ...entry,
        evidence,
        id: hashJson([scope.active_version_id, owner, entry.line]).slice(-12),
      },
    ];
  });
}

function failed(errorCode: string, guidance: string) {
  return JSON.stringify({ status: "failed", errorCode, guidance });
}
function assertTime(ctx: AgentToolContext) {
  ctx.signal.throwIfAborted();
  if (Date.now() >= ctx.deadline) throw new Error("Deadline");
}

export class MemberMemoryTools {
  constructor(private readonly repo: PostgresRoleMemoryRepository) {}

  async tools(executionId: string): Promise<RegisteredAgentTool[]> {
    if (!(await executionScope(this.repo.pool, executionId, false))) return [];
    return (Object.keys(schemas) as ToolName[]).map((name) => ({
      definition: {
        name,
        description: descriptions[name],
        parameters: z.toJSONSchema(schemas[name], { io: "input" }),
      },
      diagnostics: "metadata-only",
      metadata: { capability: "role-memory" },
      ordered: name !== "list_memories",
      readOnly: name === "list_memories",
      execute: async (args, ctx) => {
        const budget = failed(
          "MEMORY_RESULT_BUDGET",
          "可用输出预算不足，未操作。",
        );
        if (ctx.maxOutputCharacters < 300) return budget;
        let input;
        try {
          input = schemas[name].parse(JSON.parse(args));
        } catch {
          return failed(
            "MEMORY_ARGUMENTS_INVALID",
            "请按工具定义调用，编号只可来自 list_memories。",
          );
        }
        try {
          assertTime(ctx);
          return await this.repo.withTransaction(async (client) => {
            const scope = await executionScope(client, executionId, true);
            if (!scope)
              return failed(
                "MEMORY_UNAUTHORIZED",
                "发言人或当前聊天未获授权。",
              );
            assertTime(ctx);
            const owner = hashJson([scope.document_id, scope.sender_id]);
            const roster = (
              await client.query<Participant>(
                "SELECT sender_id,real_name,nickname FROM chat_participant_identities WHERE chat_id=$1 FOR SHARE",
                [scope.chat_id],
              )
            ).rows;
            const entries = await ownedEntries(client, scope, roster, owner);
            if (name === "list_memories") {
              const result = JSON.stringify({
                status: "listed",
                version: scope.active_version_number,
                results: entries.map(({ id, fact, locked, evidence }) => ({
                  id,
                  fact,
                  locked,
                  evidence,
                })),
              });
              return result.length <= ctx.maxOutputCharacters ? result : budget;
            }
            const requestHash = hashJson([name, input, owner]);
            const prior = (
              await client.query<{
                member_request_hash: string;
                version_number: number;
              }>(
                "SELECT member_request_hash,version_number FROM role_memory_document_versions WHERE document_id=$1 AND member_request_id=$2",
                [scope.document_id, scope.message_id],
              )
            ).rows[0];
            if (prior)
              return prior.member_request_hash === requestHash
                ? JSON.stringify({
                    status: "already_applied",
                    version: prior.version_number,
                  })
                : failed("MEMORY_REQUEST_USED", "本条消息已经维护过一项记忆。");
            const command = memberCommand(scope.body, scope.nickname);
            if (!command || command.action !== name)
              return failed(
                "MEMORY_CONFIRMATION_REQUIRED",
                "请本人重发，例如「记住我喜欢喝茶」「把编号改成我喜欢喝茶」「忘记编号」，编号替换为查询结果中的 id。",
              );
            const entry = entries.find(
              (item) => "id" in input && item.id === input.id,
            );
            if (command.action !== "remember") {
              const matches = entries.filter((item) =>
                targetMatches(command.target, item.id, item.fact),
              );
              if (
                !entry ||
                entry.locked ||
                matches.length !== 1 ||
                matches[0] !== entry
              )
                return failed(
                  "MEMORY_TARGET_UNVERIFIED",
                  "目标无法唯一核实、已锁定或版本已变化。请重新查询，仍无法核实时联系后台管理员。",
                );
            }
            const lines = scope.content_markdown.split("\n");
            const evidence = Number(scope.message_index);
            let added:
              { line: string; owner: string; evidence: number } | undefined;
            if (command.action !== "forget_memory") {
              const label = displayLabel(scope.sender_id, owner, roster);
              const line = "- " + label + "（本人确认）：" + command.fact;
              if (
                lines.includes(line) ||
                entries.some((e) => supportsLegacyFact(command.fact, e.fact))
              )
                return failed("MEMORY_DUPLICATE", "此条个人记忆已存在。");
              added = { line, owner, evidence };
              if (entry) lines[entry.position] = line;
              else if (lines.includes(personalHeading))
                lines.splice(lines.indexOf(personalHeading) + 1, 0, line);
              else lines.unshift(personalHeading, line, "");
            } else if (entry) lines.splice(entry.position, 1);
            const content = normalizeMemoryMarkdown(lines.join("\n"));
            if (content.length > scope.chat_max_chars)
              return failed(
                "MEMORY_OVER_LIMIT",
                "已超过聊天记忆上限，请联系管理员整理。",
              );
            if (
              !verifyLockedSegmentsPreserved(scope.content_markdown, content) ||
              (added &&
                !personalLines(content).some(
                  (e) => e.line === added.line && !e.locked,
                ))
            )
              return failed(
                "MEMORY_PROTECTED",
                "文档结构或管理员锁定标记不允许此项变更。",
              );
            assertTime(ctx);
            const { version } = await this.repo.applyVersionInTransaction(
              client,
              {
                documentId: scope.document_id,
                source: "member",
                contentMarkdown: content,
                createdBy: "system:member",
                changeReason: descriptionsForAudit[name],
                sourceFromMessageIndex: evidence,
                sourceToMessageIndex: evidence,
                evidenceMessageIndexes: entry
                  ? [entry.evidence, evidence]
                  : [evidence],
                expectedVersionNumber: scope.active_version_number,
                member: {
                  requestId: scope.message_id,
                  requestHash,
                  ...(added ? { added } : {}),
                  ...(entry ? { removedHash: sha256(entry.line) } : {}),
                },
              },
            );
            await client.query(
              `INSERT INTO audit_events (id,actor_type,action,target_type,target_id,outcome,correlation_id,metadata)
               VALUES ($1,'system',$2,'role-memory-document',$3,'succeeded',$4,$5)`,
              [
                randomUUID(),
                "role-memory.member." + name,
                scope.document_id,
                scope.correlation_id,
                {
                  executionId,
                  version: version.versionNumber,
                  versionId: version.id,
                },
              ],
            );
            assertTime(ctx);
            return JSON.stringify({
              status: "applied",
              version: version.versionNumber,
            });
          });
        } catch {
          return failed(
            "MEMORY_OPERATION_FAILED",
            "未能确认操作结果，请重新查询。",
          );
        }
      },
    }));
  }
}

const descriptionsForAudit = {
  remember: "本人新增个人记忆",
  update_memory: "本人更正个人记忆",
  forget_memory: "本人移除个人记忆",
};
