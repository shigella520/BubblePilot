import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AgentToolContext, RegisteredAgentTool } from "../ai/index.js";
import { hashJson, sha256 } from "../shared/canonical-json.js";
import {
  MAX_MEMBER_SELF_LOCKS,
  applyAdminMemoryOperations,
  chatMemoryItems,
  displayLabel,
  memberCommand,
  personalHeading,
  personalLines,
  supportsLegacyFact,
  targetMatches,
  uniquelyNames,
  type AdminMemoryOperation,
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
  "仅在当前发言人明确要求时管理本聊天的角色记忆。先调用 list_memories 查看当前发言人的角色权限（role: member 或 admin）、版本号与条目编号 id。普通成员（role=member）仅可管理本人在本聊天的个人偏好（remember / update_memory / forget_memory），不能凭聊天历史、转述、吐槽、玩笑或称呼授权，不得代改他人、群约定或全局记忆；每条消息最多改一项，内容及锁定意图由服务器从原消息提取；未锁定条目允许后台反思按需精简，若需禁止反思修改可在原话中说明锁定（如「记住并锁定我喜欢喝茶」「锁定 编号」「解锁 编号」）。记忆管理员（role=admin）在收到本人明确指示后，可调用 manage_chat_memory 对全部三个板块（personal 成员印象与偏好、background 群聊背景与有效约定、followup 持续跟进事项）一次性批量新增、修改、删除或加解锁条目。只在工具返回成功后向用户确认；忘记只移除当前角色记忆，历史版本和聊天记录仍保留。";

const empty = z.strictObject({});
const target = z.strictObject({ id: z.string().regex(/^[a-f0-9]{12}$/u) });
const sectionEnum = z.enum(["personal", "background", "followup"]);
const adminOperationWireSchema = z.strictObject({
  op: z.enum(["add", "update", "delete", "set_lock"]),
  section: sectionEnum
    .optional()
    .describe("仅 op=add 必填：personal / background / followup"),
  id: z
    .string()
    .regex(/^[a-f0-9]{12}$/u)
    .optional()
    .describe(
      "op=update / delete / set_lock 必填：list_memories 返回的 12 位编号",
    ),
  text: z
    .string()
    .min(1)
    .max(400)
    .optional()
    .describe("op=add / update 必填：单行记忆正文"),
  locked: z
    .boolean()
    .optional()
    .describe("op=set_lock 必填；op=add / update 可选"),
});

const adminOperationStrictSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("add"),
    section: sectionEnum,
    text: z.string().min(1).max(400),
    locked: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("update"),
    id: z.string().regex(/^[a-f0-9]{12}$/u),
    text: z.string().min(1).max(400),
    locked: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("delete"),
    id: z.string().regex(/^[a-f0-9]{12}$/u),
  }),
  z.strictObject({
    op: z.literal("set_lock"),
    id: z.string().regex(/^[a-f0-9]{12}$/u),
    locked: z.boolean(),
  }),
]);

const manageWireSchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  operations: z.array(adminOperationWireSchema).min(1).max(30),
});

const manageStrictSchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  operations: z.array(adminOperationStrictSchema).min(1).max(30),
});

const wireSchemas = {
  list_memories: empty,
  remember: empty,
  update_memory: target,
  forget_memory: target,
  manage_chat_memory: manageWireSchema,
};
const parseSchemas = {
  list_memories: empty,
  remember: empty,
  update_memory: target,
  forget_memory: target,
  manage_chat_memory: manageStrictSchema,
};
type ToolName = keyof typeof wireSchemas;
const descriptions: Record<ToolName, string> = {
  list_memories:
    "列出当前发言人在本群有权查看的记忆条目及权限角色（普通成员返回可核实的个人条目；记忆管理员返回全部三个板块的完整条目与编号 id）。",
  remember:
    "普通成员按本人明确指示新增一条第一人称偏好（例如「记住我喜欢喝茶」「记住并锁定我喜欢喝茶」）。无需传正文。",
  update_memory:
    "普通成员用 list_memories 返回的 id 更正、锁定或解锁一条本人记忆。原消息须为「把旧原文或编号改成我喜欢喝茶」「锁定编号」「解锁编号」等。",
  forget_memory:
    "普通成员用 list_memories 返回的 id 移除一条本人记忆（含本人自锁条目）。原消息须为「忘记旧原文或编号」。不删除历史版本或聊天记录。",
  manage_chat_memory:
    "仅记忆管理员（list_memories 返回 role=admin）可用：按 expectedVersion 原子批量新增、修改、删除或加解锁本群任意板块（personal / background / followup）的长期记忆条目。",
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
  is_memory_admin: boolean;
}

async function executionScope(
  db: Pool | PoolClient,
  executionId: string,
  lock: boolean,
) {
  const result = await db.query<Scope>(
    `SELECT d.id AS document_id,d.content_markdown,d.active_version_id,d.active_version_number,
       m.chat_id,m.sender_id,m.id AS message_id,m.message_index,m.body,
       e.correlation_id,e.bot_identity->>'nickname' AS nickname,s.chat_max_chars,
       COALESCE(p.memory_admin, false) AS is_memory_admin
     FROM workflow_executions e
     JOIN messages m ON m.id=e.source_message_id
     JOIN chats c ON c.id=m.chat_id
     JOIN workflows w ON w.id=e.workflow_id AND w.revision=e.workflow_revision
     JOIN bot_triggers t ON t.id=e.trigger_id AND t.workflow_id=w.id
     JOIN role_memory_settings s ON s.workflow_id=w.id
     JOIN role_memory_documents d ON d.workflow_id=w.id AND d.chat_id=c.id
       AND d.scope_type='chat' AND d.slot_key='chat_memory' AND d.slot_type='markdown_block'
     LEFT JOIN chat_participant_identities p ON p.chat_id=m.chat_id AND p.sender_id=m.sender_id
     WHERE e.id=$1 AND e.status='running' AND e.trigger_event IS NULL
       AND e.retry_of_execution_id IS NULL AND (e.target_chat_id IS NULL OR e.target_chat_id=c.id)
       AND w.status='active' AND w.deleted_at IS NULL AND t.enabled AND t.message_enabled AND t.deleted_at IS NULL
       AND c.enabled AND c.deleted_at IS NULL AND s.enabled AND s.chat_memory_enabled
       AND (
         CASE
           WHEN EXISTS (
             SELECT 1 FROM workflow_interaction_policies wip
             WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
           ) THEN COALESCE(
             (SELECT wip.enabled FROM workflow_interaction_policies wip
              WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
                AND wip.chat_scope = 'chat' AND wip.chat_id = c.id LIMIT 1),
             (SELECT wip.enabled FROM workflow_interaction_policies wip
              WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
                AND wip.chat_scope = c.type AND c.type IN ('group', 'direct') LIMIT 1),
             (SELECT wip.enabled FROM workflow_interaction_policies wip
              WHERE wip.workflow_id = s.workflow_id AND wip.capability = 'role-memory'
                AND wip.chat_scope = 'all' LIMIT 1),
             FALSE
           )
           ELSE c.id = ANY(s.authorized_chat_ids)
         END
       )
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
    const selfLocked =
      !entry.blockLocked &&
      entry.lineLocked &&
      entry.confirmed &&
      binding?.owner === owner &&
      binding.memberLocked === true;
    const adminLocked = entry.blockLocked || (entry.lineLocked && !selfLocked);
    return [
      {
        ...entry,
        evidence,
        selfLocked,
        adminLocked,
        id: hashJson([scope.active_version_id, owner, entry.line]).slice(-12),
      },
    ];
  });
}

function indexedAdminItems(scope: Scope) {
  return chatMemoryItems(scope.content_markdown).map((item) => ({
    ...item,
    id: hashJson([
      scope.active_version_id,
      "admin",
      item.section,
      item.position,
      item.line,
    ]).slice(-12),
  }));
}

function failed(errorCode: string, guidance: string) {
  return JSON.stringify({ status: "failed", errorCode, guidance });
}
function assertTime(ctx: AgentToolContext) {
  ctx.signal.throwIfAborted();
  if (Date.now() >= ctx.deadline) throw new Error("Deadline");
}

export function memberMemoryToolDefinitions() {
  return (Object.keys(wireSchemas) as ToolName[]).map((name) => ({
    name,
    description: descriptions[name],
    parameters: z.toJSONSchema(wireSchemas[name], { io: "input" }),
  }));
}

export class MemberMemoryTools {
  constructor(private readonly repo: PostgresRoleMemoryRepository) {}

  async tools(executionId: string): Promise<RegisteredAgentTool[]> {
    if (!(await executionScope(this.repo.pool, executionId, false))) return [];
    return memberMemoryToolDefinitions().map((definition) => {
      const name = definition.name;
      return {
        definition,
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
          let input: unknown;
          try {
            input = parseSchemas[name].parse(JSON.parse(args));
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

              if (name === "list_memories") {
                if (scope.is_memory_admin) {
                  const items = indexedAdminItems(scope);
                  const result = JSON.stringify({
                    status: "listed",
                    role: "admin",
                    version: scope.active_version_number,
                    charCount: scope.content_markdown.length,
                    maxChars: scope.chat_max_chars,
                    results: items.map(
                      ({ id, section, text, locked, blockLocked }) => ({
                        id,
                        section,
                        text,
                        locked,
                        blockLocked,
                      }),
                    ),
                  });
                  return result.length <= ctx.maxOutputCharacters
                    ? result
                    : budget;
                }
                const entries = await ownedEntries(
                  client,
                  scope,
                  roster,
                  owner,
                );
                const result = JSON.stringify({
                  status: "listed",
                  role: "member",
                  version: scope.active_version_number,
                  results: entries.map(
                    ({ id, fact, locked, selfLocked, evidence }) => ({
                      id,
                      fact,
                      locked,
                      selfLocked,
                      evidence,
                    }),
                  ),
                });
                return result.length <= ctx.maxOutputCharacters
                  ? result
                  : budget;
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
                  : failed("MEMORY_REQUEST_USED", "本条消息已经维护过记忆。");

              if (name === "manage_chat_memory") {
                if (!scope.is_memory_admin) {
                  return failed(
                    "MEMORY_ADMIN_REQUIRED",
                    "当前发言人未配置为本群记忆管理员，仅管理员可批量维护全部板块记忆。",
                  );
                }
                const parsed = input as z.infer<typeof manageStrictSchema>;
                if (parsed.expectedVersion !== scope.active_version_number) {
                  return failed(
                    "MEMORY_VERSION_CONFLICT",
                    "记忆文档版本已变化，请重新调用 list_memories 获取最新版本号和条目编号后重试。",
                  );
                }
                const items = indexedAdminItems(scope);
                const applied = applyAdminMemoryOperations(
                  scope.content_markdown,
                  items,
                  parsed.operations as readonly AdminMemoryOperation[],
                );
                if (!applied.ok) {
                  return failed(applied.errorCode, applied.guidance);
                }
                if (
                  applied.content ===
                  normalizeMemoryMarkdown(scope.content_markdown)
                ) {
                  return JSON.stringify({
                    status: "already_applied",
                    version: scope.active_version_number,
                  });
                }
                if (applied.content.length > scope.chat_max_chars) {
                  return failed(
                    "MEMORY_OVER_LIMIT",
                    `变更后总长度 ${applied.content.length} 超过聊天记忆上限 ${scope.chat_max_chars} 字符，请先删减后再保存。`,
                  );
                }
                assertTime(ctx);
                const evidence = Number(scope.message_index);
                const { version } = await this.repo.applyVersionInTransaction(
                  client,
                  {
                    documentId: scope.document_id,
                    source: "member",
                    contentMarkdown: applied.content,
                    createdBy: "chat-admin:" + owner.slice(-12),
                    changeReason: `记忆管理员批量维护（${parsed.operations.length} 项）`,
                    sourceFromMessageIndex: evidence,
                    sourceToMessageIndex: evidence,
                    evidenceMessageIndexes: [evidence],
                    expectedVersionNumber: scope.active_version_number,
                    member: {
                      requestId: scope.message_id,
                      requestHash,
                    },
                  },
                );
                await client.query(
                  `INSERT INTO audit_events (id,actor_type,action,target_type,target_id,outcome,correlation_id,metadata)
                 VALUES ($1,'system','role-memory.admin.manage','role-memory-document',$2,'succeeded',$3,$4)`,
                  [
                    randomUUID(),
                    scope.document_id,
                    scope.correlation_id,
                    {
                      executionId,
                      version: version.versionNumber,
                      versionId: version.id,
                      operationCount: parsed.operations.length,
                      ops: parsed.operations.map((op) => op.op),
                    },
                  ],
                );
                assertTime(ctx);
                return JSON.stringify({
                  status: "applied",
                  version: version.versionNumber,
                  charCount: applied.content.length,
                  maxChars: scope.chat_max_chars,
                  operationCount: parsed.operations.length,
                });
              }

              const entries = await ownedEntries(client, scope, roster, owner);
              const command = memberCommand(scope.body, scope.nickname);
              if (!command || command.action !== name)
                return failed(
                  "MEMORY_CONFIRMATION_REQUIRED",
                  "请本人重发，例如「记住我喜欢喝茶」「记住并锁定我喜欢喝茶」「把编号改成我喜欢喝茶」「锁定编号」「解锁编号」「忘记编号」，编号替换为查询结果中的 id。",
                );
              const targetId =
                input !== null &&
                typeof input === "object" &&
                "id" in input &&
                typeof (input as { id?: unknown }).id === "string"
                  ? (input as { id: string }).id
                  : undefined;
              const entry = entries.find((item) => item.id === targetId);
              if (command.action !== "remember") {
                const matches = entries.filter((item) =>
                  targetMatches(command.target, item.id, item.fact),
                );
                if (
                  !entry ||
                  entry.adminLocked ||
                  matches.length !== 1 ||
                  matches[0] !== entry
                )
                  return failed(
                    "MEMORY_TARGET_UNVERIFIED",
                    "目标无法唯一核实、已被管理员锁定或版本已变化。请重新查询，仍无法核实时联系后台管理员。",
                  );
              }
              const lines = scope.content_markdown.split("\n");
              const evidence = Number(scope.message_index);
              let added:
                | {
                    line: string;
                    owner: string;
                    evidence: number;
                    memberLocked?: boolean;
                  }
                | undefined;
              if (command.action !== "forget_memory") {
                const fact =
                  command.action === "remember"
                    ? command.fact
                    : (command.fact ?? entry!.fact);
                const nextLocked =
                  command.action === "remember"
                    ? command.lock
                    : (command.lock ?? entry!.selfLocked);
                if (nextLocked) {
                  const existingSelfLocks = entries.filter(
                    (item) => item.selfLocked && item !== entry,
                  ).length;
                  if (existingSelfLocks >= MAX_MEMBER_SELF_LOCKS) {
                    return failed(
                      "MEMORY_LOCK_LIMIT",
                      `每人每群最多锁定 ${MAX_MEMBER_SELF_LOCKS} 条个人记忆，请先解锁旧条目后再锁定。`,
                    );
                  }
                }
                const label = displayLabel(scope.sender_id, owner, roster);
                const prefix = nextLocked ? "- [锁定] " : "- ";
                const line = `${prefix}${label}（本人确认）：${fact}`;
                if (entry && line === entry.line) {
                  return JSON.stringify({
                    status: "already_applied",
                    version: scope.active_version_number,
                  });
                }
                const duplicateOtherLine = lines.some(
                  (existing, idx) =>
                    existing === line && idx !== entry?.position,
                );
                const duplicateOtherFact = entries.some(
                  (e) =>
                    e !== entry &&
                    (e.fact === fact || supportsLegacyFact(fact, e.fact)),
                );
                if (duplicateOtherLine || duplicateOtherFact)
                  return failed("MEMORY_DUPLICATE", "此条个人记忆已存在。");
                added = {
                  line,
                  owner,
                  evidence,
                  ...(nextLocked ? { memberLocked: true } : {}),
                };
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
              const previousForLockCheck = entry?.selfLocked
                ? scope.content_markdown
                    .split("\n")
                    .filter((_, idx) => idx !== entry.position)
                    .join("\n")
                : scope.content_markdown;
              if (
                !verifyLockedSegmentsPreserved(previousForLockCheck, content) ||
                (added &&
                  !personalLines(content).some(
                    (e) =>
                      e.line === added.line &&
                      !e.blockLocked &&
                      e.lineLocked === Boolean(added.memberLocked),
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
                    ...(added?.memberLocked ? { memberLocked: true } : {}),
                  },
                ],
              );
              assertTime(ctx);
              return JSON.stringify({
                status: "applied",
                version: version.versionNumber,
                ...(added ? { locked: Boolean(added.memberLocked) } : {}),
              });
            });
          } catch {
            return failed(
              "MEMORY_OPERATION_FAILED",
              "未能确认操作结果，请重新查询。",
            );
          }
        },
      };
    });
  }
}

const descriptionsForAudit = {
  remember: "本人新增个人记忆",
  update_memory: "本人维护个人记忆",
  forget_memory: "本人移除个人记忆",
};
