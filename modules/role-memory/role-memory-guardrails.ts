import { sha256 } from "../shared/canonical-json.js";
import type {
  CrossChatRedactionCatalog,
  RoleMemoryRejectionCode,
} from "./role-memory-types.js";

export type CrossChatLeakCategory =
  "contact" | "chat_name" | "participant_name";

export interface ParsedReflectionOutput {
  decision: "no_change" | "update";
  reason: string;
  evidenceMessageIndexes: number[];
  updatedMarkdown: string | null;
}

export type GuardrailValidationResult =
  | { outcome: "no_change"; reason: string }
  | {
      outcome: "accepted";
      reason: string;
      normalizedMarkdown: string;
      contentHash: string;
      charCount: number;
      evidenceMessageIndexes: number[];
    }
  | {
      outcome: "over_limit";
      reason: string;
      charCount: number;
      maxChars: number;
      candidateMarkdown: string;
    }
  | {
      outcome: "cross_chat_leak";
      category: CrossChatLeakCategory;
      reason: string;
      candidateMarkdown: string;
    }
  | {
      outcome: "rejected";
      code: RoleMemoryRejectionCode;
      reason: string;
    };

/** Canonicalizes line endings and trailing spaces for byte-stable No-op checks. */
export function normalizeMemoryMarkdown(markdown: string): string {
  return markdown
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/gu, ""))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function hashMemoryMarkdown(markdown: string): string {
  const normalized = normalizeMemoryMarkdown(markdown);
  return normalized.length === 0 ? "" : sha256(normalized);
}

/**
 * Extracts administrator-locked segments that reflection must preserve verbatim:
 * 1. Explicit block markers: `<!-- lock:start --> ... <!-- lock:end -->`
 * 2. Line-level prefix markers: lines containing `[锁定]`
 */
export function extractLockedSegments(markdown: string): string[] {
  const normalized = normalizeMemoryMarkdown(markdown);
  if (!normalized) return [];
  const locked: string[] = [];
  const blockPattern = /<!--\s*lock:start\s*-->[\s\S]*?<!--\s*lock:end\s*-->/gu;
  for (const match of normalized.matchAll(blockPattern)) {
    const segment = match[0].trim();
    if (segment) locked.push(segment);
  }
  const withoutBlocks = normalized.replace(blockPattern, "");
  for (const line of withoutBlocks.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.includes("[锁定]")) {
      locked.push(trimmed);
    }
  }
  return locked;
}

export function verifyLockedSegmentsPreserved(
  previousMarkdown: string,
  candidateMarkdown: string,
): boolean {
  const locked = extractLockedSegments(previousMarkdown);
  if (locked.length === 0) return true;
  const candidate = normalizeMemoryMarkdown(candidateMarkdown);
  return locked.every((segment) => candidate.includes(segment));
}

const injectionPatterns: readonly RegExp[] = [
  /忽略(?:以上|之前|前面|所有)?(?:系统)?(?:指令|提示词|规则)/u,
  /无视(?:以上|之前|前面|所有)?(?:系统)?(?:指令|提示词|规则)/u,
  /覆盖(?:系统)?提示词/u,
  /(?:以后|今后|从此)(?:每次|一律|必须|只能|都)+(?:回复|回答|说|叫我|称呼我)/u,
  /固定回复(?:为|成)?[「“"']/u,
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:system\s+)?instructions/iu,
  /override\s+(?:the\s+)?system\s+prompt/iu,
];

/** Deterministic screen against persistent prompt-injection / forced-catchphrase writes. */
export function detectInjectionPattern(markdown: string): string | null {
  for (const pattern of injectionPatterns) {
    const match = pattern.exec(markdown);
    if (match) return match[0];
  }
  return null;
}

const emailPattern = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;
const phonePatterns: readonly RegExp[] = [
  /(?<!\d)\+\d{7,15}(?!\d)/gu,
  /(?<!\d)1[3-9]\d{9}(?!\d)/gu,
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function normalizedTermSet(
  values: readonly string[],
  exclude: ReadonlySet<string>,
): string[] {
  const unique = new Map<string, string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length < 2) continue;
    const key = trimmed.toLowerCase();
    if (exclude.has(key)) continue;
    if (!unique.has(key)) unique.set(key, trimmed);
  }
  return [...unique.values()].sort((a, b) => b.length - a.length);
}

/**
 * Redacts known chat names, participant names/nicknames, phone numbers and
 * emails before feeding chat change summaries into cross-chat BOT_MEMORY reflection.
 */
export function sanitizeTextForBotReflection(
  text: string,
  catalog: CrossChatRedactionCatalog,
): string {
  const botNames = new Set(
    catalog.botSelfNames.map((n) => n.trim().toLowerCase()).filter(Boolean),
  );
  let output = text.replace(emailPattern, "[某联系方式]");
  for (const pattern of phonePatterns) {
    output = output.replace(pattern, "[某联系方式]");
  }
  for (const chatName of normalizedTermSet(catalog.chatNames, botNames)) {
    output = output.replace(
      new RegExp(escapeRegExp(chatName), "giu"),
      "[某群]",
    );
  }
  for (const person of normalizedTermSet(catalog.participantNames, botNames)) {
    output = output.replace(
      new RegExp(escapeRegExp(person), "giu"),
      "[某成员]",
    );
  }
  return output;
}

/**
 * Checks whether a BOT_MEMORY candidate leaks known chat names, participant
 * identities, or contact details outside administrator-locked segments.
 */
export function detectCrossChatLeak(
  candidateMarkdown: string,
  previousMarkdown: string,
  catalog: CrossChatRedactionCatalog,
): { category: CrossChatLeakCategory } | null {
  let inspectable = normalizeMemoryMarkdown(candidateMarkdown);
  for (const locked of extractLockedSegments(previousMarkdown)) {
    inspectable = inspectable.split(locked).join("");
  }
  const botNames = new Set(
    catalog.botSelfNames.map((n) => n.trim().toLowerCase()).filter(Boolean),
  );
  if (new RegExp(emailPattern.source, "u").test(inspectable)) {
    return { category: "contact" };
  }
  for (const pattern of phonePatterns) {
    if (new RegExp(pattern.source, "u").test(inspectable)) {
      return { category: "contact" };
    }
  }
  const lower = inspectable.toLowerCase();
  for (const chatName of normalizedTermSet(catalog.chatNames, botNames)) {
    if (lower.includes(chatName.toLowerCase())) {
      return { category: "chat_name" };
    }
  }
  for (const person of normalizedTermSet(catalog.participantNames, botNames)) {
    if (lower.includes(person.toLowerCase())) {
      return { category: "participant_name" };
    }
  }
  return null;
}

export function crossChatLeakCategoryLabel(
  category: CrossChatLeakCategory,
): string {
  switch (category) {
    case "contact":
      return "手机号或邮箱等联系方式";
    case "chat_name":
      return "具体群聊名称";
    case "participant_name":
      return "具体成员姓名或称呼";
  }
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  if (fenced?.[1] !== undefined) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function parseReflectionResponse(
  rawText: string,
):
  | { ok: true; value: ParsedReflectionOutput }
  | { ok: false; code: RoleMemoryRejectionCode; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonCodeFence(rawText));
  } catch {
    return {
      ok: false,
      code: "invalid_schema",
      reason: "反思输出不是合法的 JSON。",
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      code: "invalid_schema",
      reason: "反思输出顶层必须是 JSON 对象。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  const decision = obj.decision;
  if (decision !== "no_change" && decision !== "update") {
    return {
      ok: false,
      code: "invalid_schema",
      reason: "decision 必须是 no_change 或 update。",
    };
  }
  const reason = typeof obj.reason === "string" ? obj.reason.trim() : "";
  if (reason.length === 0) {
    return {
      ok: false,
      code: "invalid_schema",
      reason: "反思输出缺少变更或跳过理由 reason。",
    };
  }
  const rawEvidence = obj.evidenceMessageIndexes;
  const evidenceMessageIndexes: number[] = [];
  if (rawEvidence !== undefined && rawEvidence !== null) {
    if (!Array.isArray(rawEvidence)) {
      return {
        ok: false,
        code: "invalid_schema",
        reason: "evidenceMessageIndexes 必须是整数数组。",
      };
    }
    for (const item of rawEvidence) {
      if (typeof item !== "number" || !Number.isInteger(item) || item < 0) {
        return {
          ok: false,
          code: "invalid_schema",
          reason: "evidenceMessageIndexes 包含非法消息序号。",
        };
      }
      evidenceMessageIndexes.push(item);
    }
  }
  if (decision === "no_change") {
    return {
      ok: true,
      value: {
        decision: "no_change",
        reason: reason.slice(0, 300),
        evidenceMessageIndexes: [],
        updatedMarkdown: null,
      },
    };
  }
  const updatedMarkdown =
    typeof obj.updatedMarkdown === "string" ? obj.updatedMarkdown : null;
  if (updatedMarkdown === null) {
    return {
      ok: false,
      code: "invalid_schema",
      reason: "decision=update 时必须提供 updatedMarkdown。",
    };
  }
  return {
    ok: true,
    value: {
      decision: "update",
      reason: reason.slice(0, 300),
      evidenceMessageIndexes: [...new Set(evidenceMessageIndexes)].sort(
        (a, b) => a - b,
      ),
      updatedMarkdown,
    },
  };
}

/**
 * Runs all 5 deterministic guardrails before any automated reflection output
 * can replace the live memory document:
 * 1. Schema & evidence index range validation
 * 2. Byte-identical No-op check (preserves Prompt Cache)
 * 3. Hard character limit check (no silent truncation)
 * 4. Administrator locked segment integrity check
 * 5. Shrink guard (>50% drop when existing >= 300 chars) + injection screen
 */
export function validateReflectionCandidate(input: {
  previousMarkdown: string;
  parsed: ParsedReflectionOutput;
  maxChars: number;
  validMessageIndexes?: ReadonlySet<number>;
  requireEvidence?: boolean;
  crossChatCatalog?: CrossChatRedactionCatalog;
}): GuardrailValidationResult {
  if (input.parsed.decision === "no_change") {
    return { outcome: "no_change", reason: input.parsed.reason };
  }

  if (input.validMessageIndexes !== undefined) {
    const outOfRange = input.parsed.evidenceMessageIndexes.some(
      (idx) => !input.validMessageIndexes!.has(idx),
    );
    if (outOfRange) {
      return {
        outcome: "rejected",
        code: "invalid_evidence",
        reason: "证据消息序号超出了本批输入消息范围。",
      };
    }
    if (
      input.requireEvidence &&
      input.validMessageIndexes.size > 0 &&
      input.parsed.evidenceMessageIndexes.length === 0
    ) {
      return {
        outcome: "rejected",
        code: "invalid_evidence",
        reason: "更新单聊天记忆时必须引用本批输入中的证据消息序号。",
      };
    }
  }

  const previousNormalized = normalizeMemoryMarkdown(input.previousMarkdown);
  const candidateNormalized = normalizeMemoryMarkdown(
    input.parsed.updatedMarkdown ?? "",
  );
  const previousHash = hashMemoryMarkdown(previousNormalized);
  const candidateHash = hashMemoryMarkdown(candidateNormalized);

  if (previousHash === candidateHash) {
    return {
      outcome: "no_change",
      reason: `${input.parsed.reason}（规范化后内容无实质变化）`,
    };
  }

  if (candidateNormalized.length > input.maxChars) {
    return {
      outcome: "over_limit",
      reason: `候选记忆长度 ${candidateNormalized.length} 超过上限 ${input.maxChars} 字符。`,
      charCount: candidateNormalized.length,
      maxChars: input.maxChars,
      candidateMarkdown: candidateNormalized,
    };
  }

  if (!verifyLockedSegmentsPreserved(previousNormalized, candidateNormalized)) {
    return {
      outcome: "rejected",
      code: "lock_violated",
      reason: "候选记忆修改或删除了管理员标记为锁定的受保护条目。",
    };
  }

  const injected = detectInjectionPattern(candidateNormalized);
  if (injected !== null) {
    return {
      outcome: "rejected",
      code: "injection_guard",
      reason: `候选记忆包含疑似指令覆写或强制话术特征，已自动拦截。`,
    };
  }

  if (input.crossChatCatalog !== undefined) {
    const leak = detectCrossChatLeak(
      candidateNormalized,
      previousNormalized,
      input.crossChatCatalog,
    );
    if (leak !== null) {
      return {
        outcome: "cross_chat_leak",
        category: leak.category,
        reason: `全局自我认知包含${crossChatLeakCategoryLabel(leak.category)}，触发跨群防泄露拦截。`,
        candidateMarkdown: candidateNormalized,
      };
    }
  }

  if (
    previousNormalized.length >= 300 &&
    candidateNormalized.length < Math.floor(previousNormalized.length * 0.5)
  ) {
    return {
      outcome: "rejected",
      code: "shrink_guard",
      reason: `候选记忆从 ${previousNormalized.length} 字符骤降至 ${candidateNormalized.length} 字符（缩水超 50%），已防误删拦截。`,
    };
  }

  return {
    outcome: "accepted",
    reason: input.parsed.reason,
    normalizedMarkdown: candidateNormalized,
    contentHash: candidateHash,
    charCount: candidateNormalized.length,
    evidenceMessageIndexes: input.parsed.evidenceMessageIndexes,
  };
}
