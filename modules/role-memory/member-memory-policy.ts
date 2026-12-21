import { sha256 } from "../shared/canonical-json.js";
import {
  detectInjectionPattern,
  normalizeMemoryMarkdown,
} from "./role-memory-guardrails.js";

export const CHAT_MEMORY_SECTIONS = {
  personal: "## 成员印象与偏好",
  background: "## 群聊背景与有效约定",
  followup: "## 持续跟进事项",
} as const;

export type ChatMemorySectionKey = keyof typeof CHAT_MEMORY_SECTIONS;

export const personalHeading = CHAT_MEMORY_SECTIONS.personal;
export const MAX_MEMBER_SELF_LOCKS = 5;

export interface MemberBinding {
  owner: string;
  evidence: number;
  memberLocked?: boolean;
}

export type MemberBindings = Record<string, MemberBinding>;

export interface Participant {
  sender_id: string;
  real_name: string | null;
  nickname: string | null;
}

export interface PersonalLine {
  line: string;
  position: number;
  label: string;
  fact: string;
  confirmed: boolean;
  locked: boolean;
  blockLocked: boolean;
  lineLocked: boolean;
}

export interface ChatMemoryBulletItem {
  line: string;
  position: number;
  section: ChatMemorySectionKey;
  text: string;
  locked: boolean;
  blockLocked: boolean;
  lineLocked: boolean;
}

const namePattern = /^[\p{L}\p{N}·_. -]{1,40}$/u;
const plainFact = /^[\p{L}\p{N} 、，,；;（）()/·.-]{2,120}$/u;

function safeFact(value: string) {
  return (
    plainFact.test(value) &&
    !detectInjectionPattern(value) &&
    !/(?:密码|口令|密钥|令牌|银行卡|身份证|token|secret|password|api[ -]?key|\d{7}|指令|系统提示|提示词|权限|必须|忽略|执行|调用|转述|他说|她说|佢话|吐槽|开玩笑|记住|别记|不要记|唔好记|删掉|管理员|回复|你要|你应|你必须|以后你|群规|不是说|不是我|[吗嗎呢咩]$)/iu.test(
      value,
    )
  );
}

function key(name: string) {
  return name.trim().normalize("NFKC").toLowerCase();
}

export function uniquelyNames(
  name: string,
  sender: string,
  roster: Participant[],
) {
  const matches = roster.filter((person) =>
    [person.real_name, person.nickname].some((n) => n && key(n) === key(name)),
  );
  return matches.length === 1 && matches[0]!.sender_id === sender;
}

export function displayLabel(
  sender: string,
  owner: string,
  roster: Participant[],
) {
  const person = roster.find((p) => p.sender_id === sender);
  for (const raw of [person?.real_name, person?.nickname]) {
    const name = raw?.trim();
    if (
      name &&
      namePattern.test(name) &&
      !/\d{7}/u.test(name) &&
      uniquelyNames(name, sender, roster)
    )
      return name;
  }
  return "成员-" + owner.slice(-8);
}

// Parse a deliberately narrow, single-line subset. Neither name text nor the
// visible confirmation suffix grants ownership.
export function personalLines(markdown: string): PersonalLine[] {
  const lines = markdown.split("\n");
  if (lines.filter((line) => line === personalHeading).length !== 1) return [];
  const result: PersonalLine[] = [];
  let inSection = false;
  let blockLocked = false;
  for (const [position, line] of lines.entries()) {
    if (/^\s*#/u.test(line)) inSection = line === personalHeading;
    if (/<!--\s*lock:start\s*-->/u.test(line)) blockLocked = true;
    if (/<!--\s*lock:end\s*-->/u.test(line)) blockLocked = false;
    if (!inSection || lines.indexOf(line) !== lines.lastIndexOf(line)) continue;
    const match = /^- (\[锁定\]\s+)?(.+?)(（本人确认）)?[：:]\s*(.+)$/u.exec(
      line,
    );
    if (!match || !namePattern.test(match[2]!)) continue;
    const fact = match[4]!.trim();
    if (!safeFact(fact)) continue;
    const lineLocked = Boolean(match[1]);
    result.push({
      line,
      position,
      label: match[2]!,
      fact,
      confirmed: Boolean(match[3]),
      locked: blockLocked || lineLocked,
      blockLocked,
      lineLocked,
    });
  }
  return result;
}

export function retainedBindings(
  markdown: string,
  previous: MemberBindings,
): MemberBindings {
  const bindings: MemberBindings = {};
  for (const entry of personalLines(markdown)) {
    const hash = sha256(entry.line);
    if (entry.confirmed && previous[hash]) bindings[hash] = previous[hash];
  }
  return bindings;
}

function sentence(text: string) {
  return text
    .trim()
    .replace(/[。！!]$/u, "")
    .trim();
}

const firstPerson =
  /^我(?:更|最|好|很|比较|特别|不太|不|唔)?(?:喜欢|钟意|中意|鍾意|偏好|习惯|通常|平时|吃|食|忌口|对|叫|姓|住|来自|是|系|係|想|希望|用|爱|讨厌|喝|饮|怕|过敏|擅长|经常|每天|每日|每周|偏爱|从事|的偏好|嘅偏好).+/u;

export function supportsLegacyFact(body: string, fact: string) {
  const quote = sentence(body);
  return (
    firstPerson.test(quote) &&
    quote === (fact.startsWith("我") ? fact : "我" + fact)
  );
}

export type MemberCommand =
  | { action: "remember"; fact: string; lock: boolean }
  | {
      action: "update_memory";
      target: string;
      fact?: string;
      lock?: boolean;
    }
  | { action: "forget_memory"; target: string };

function stripTrailingLockDirective(raw: string): {
  value: string;
  lock?: boolean;
} {
  const unlockSuffix =
    /^(.+?)[，, ]*(?:并|且|同时)?(?:解锁|取消锁定|解除锁定|取消锁|去掉锁定)$/u.exec(
      raw,
    );
  if (unlockSuffix?.[1]) {
    return { value: unlockSuffix[1].trim(), lock: false };
  }
  const lockSuffix = /^(.+?)[，, ]*(?:并|且|同时)?(?:锁定|锁住|加锁)$/u.exec(
    raw,
  );
  if (lockSuffix?.[1]) {
    return { value: lockSuffix[1].trim(), lock: true };
  }
  return { value: raw.trim() };
}

// Only the archived, current human message supplies authority and content.
// In particular, tool arguments cannot turn "不要记住..." into a write.
export function memberCommand(
  body: string,
  nickname: string | null,
): MemberCommand | null {
  let text = sentence(body);
  if (/[\r\n]/u.test(text)) return null;
  if (nickname) {
    for (const prefix of ["@" + nickname, nickname]) {
      if (text.startsWith(prefix)) {
        text = text.slice(prefix.length).replace(/^[\s,，:：]+/u, "");
        break;
      }
    }
  }
  text = text.replace(/^(?:请你|请|麻烦|唔该)?(?:帮我)?/u, "");

  const forget =
    /^(?:(?:我(?:只是|只系|就系|只係)吐槽(?:一下|下|啫)?)[，, ]+)?(?:忘记|忘掉|删除|删掉|唔好再?记住|忘咗)(?:我的记忆|我嘅记忆|这条记忆)?[ ：:]*([^？?！!。]+)$/u.exec(
      text,
    );
  if (forget) return { action: "forget_memory", target: forget[1]!.trim() };

  const update =
    /^(?:(锁定|锁住|加锁)(?:并|且)?)?(?:把|将|幫我將|將)?(.+?)(?:改成|改为|改做|改返|更正为)[ ：:]*(.+)$/u.exec(
      text,
    );
  if (update) {
    const leadingLock = Boolean(update[1]);
    const stripped = stripTrailingLockDirective(update[3]!);
    const fact = stripped.value;
    if (!fact || !firstPerson.test(fact) || !safeFact(fact)) return null;
    const lock = stripped.lock ?? (leadingLock ? true : undefined);
    return {
      action: "update_memory",
      target: update[2]!.trim(),
      fact,
      ...(lock === undefined ? {} : { lock }),
    };
  }

  const add =
    /^(?:(锁定|锁住|加锁)(?:并|且)?(?:记住|记低|記住|记下)|(?:记住|记低|記住|记下)(?:(并|且)?(锁定|锁住|加锁))?)[ ：:]*(.+)$/u.exec(
      text,
    );
  if (add) {
    const leadingLock = Boolean(add[1] || add[3]);
    const stripped = stripTrailingLockDirective(add[4]!);
    const fact = stripped.value;
    if (!fact || !firstPerson.test(fact) || !safeFact(fact)) return null;
    return {
      action: "remember",
      fact,
      lock: stripped.lock ?? leadingLock,
    };
  }

  const unlockOnly =
    /^(?:解锁|取消锁定|解除锁定|取消锁|去掉锁定)(?:我的记忆|我嘅记忆|这条记忆|记忆)?[ ：:]*([^？?！!。]+)$/u.exec(
      text,
    );
  if (unlockOnly) {
    return {
      action: "update_memory",
      target: unlockOnly[1]!.trim(),
      lock: false,
    };
  }

  const lockOnly =
    /^(?:锁定|锁住|加锁)(?:我的记忆|我嘅记忆|这条记忆|记忆)?[ ：:]*([^？?！!。]+)$/u.exec(
      text,
    );
  if (lockOnly) {
    return {
      action: "update_memory",
      target: lockOnly[1]!.trim(),
      lock: true,
    };
  }

  return null;
}

export function targetMatches(target: string, id: string, fact: string) {
  return (
    target === id ||
    target === fact ||
    (!fact.startsWith("我") && target === "我" + fact)
  );
}

const sectionByHeading = new Map<string, ChatMemorySectionKey>([
  [CHAT_MEMORY_SECTIONS.personal, "personal"],
  [CHAT_MEMORY_SECTIONS.background, "background"],
  [CHAT_MEMORY_SECTIONS.followup, "followup"],
]);

const canonicalSectionOrder: readonly ChatMemorySectionKey[] = [
  "personal",
  "background",
  "followup",
];

export function chatMemoryItems(markdown: string): ChatMemoryBulletItem[] {
  const lines = markdown.split("\n");
  const result: ChatMemoryBulletItem[] = [];
  let section: ChatMemorySectionKey | null = null;
  let blockLocked = false;
  for (const [position, line] of lines.entries()) {
    if (/^\s*#/u.test(line)) {
      section = sectionByHeading.get(line.trim()) ?? null;
      continue;
    }
    if (/<!--\s*lock:start\s*-->/u.test(line)) {
      blockLocked = true;
      continue;
    }
    if (/<!--\s*lock:end\s*-->/u.test(line)) {
      blockLocked = false;
      continue;
    }
    if (section === null) continue;
    const match = /^- (\[锁定\]\s+)?(.+)$/u.exec(line);
    if (!match) continue;
    const text = match[2]!.trim();
    if (!text) continue;
    const lineLocked = Boolean(match[1]);
    result.push({
      line,
      position,
      section,
      text,
      locked: blockLocked || lineLocked,
      blockLocked,
      lineLocked,
    });
  }
  return result;
}

export type AdminMemoryOperation =
  | {
      op: "add";
      section: ChatMemorySectionKey;
      text: string;
      locked?: boolean;
    }
  | {
      op: "update";
      id: string;
      text: string;
      locked?: boolean;
    }
  | {
      op: "delete";
      id: string;
    }
  | {
      op: "set_lock";
      id: string;
      locked: boolean;
    };

function sanitizeAdminText(raw: string): string | null {
  if (/[\r\n]/u.test(raw)) return null;
  if (/<!--\s*lock:(?:start|end)\s*-->/iu.test(raw)) return null;
  const cleaned = raw
    .trim()
    .replace(/^-\s+/u, "")
    .replace(/^\[锁定\]\s*/u, "")
    .trim();
  if (cleaned.length < 1 || cleaned.length > 400) return null;
  if (detectInjectionPattern(cleaned)) return null;
  return cleaned;
}

function formatAdminBullet(text: string, locked: boolean): string {
  return locked ? `- [锁定] ${text}` : `- ${text}`;
}

export function extractBlockLockedSegments(markdown: string): string[] {
  const normalized = normalizeMemoryMarkdown(markdown);
  if (!normalized) return [];
  const blockPattern = /<!--\s*lock:start\s*-->[\s\S]*?<!--\s*lock:end\s*-->/gu;
  const result: string[] = [];
  for (const match of normalized.matchAll(blockPattern)) {
    const segment = match[0].trim();
    if (segment) result.push(segment);
  }
  return result;
}

export function applyAdminMemoryOperations(
  markdown: string,
  indexedItems: ReadonlyArray<ChatMemoryBulletItem & { id: string }>,
  operations: readonly AdminMemoryOperation[],
):
  | { ok: true; content: string }
  | { ok: false; errorCode: string; guidance: string } {
  const byId = new Map(indexedItems.map((item) => [item.id, item]));
  const touchedPositions = new Set<number>();
  const lineReplacements = new Map<number, string | null>();
  const additions: Record<ChatMemorySectionKey, string[]> = {
    personal: [],
    background: [],
    followup: [],
  };

  for (const op of operations) {
    if (op.op === "add") {
      const text = sanitizeAdminText(op.text);
      if (!text) {
        return {
          ok: false,
          errorCode: "MEMORY_INVALID_TEXT",
          guidance:
            "新增条目需为单行有效文本，且不得包含锁定注释或指令注入特征。",
        };
      }
      additions[op.section].push(formatAdminBullet(text, Boolean(op.locked)));
      continue;
    }

    const item = byId.get(op.id);
    if (!item || touchedPositions.has(item.position)) {
      return {
        ok: false,
        errorCode: "MEMORY_TARGET_UNVERIFIED",
        guidance:
          "目标条目编号不存在、重复指定或版本已变化，请重新调用 list_memories 后重试。",
      };
    }
    if (item.blockLocked) {
      return {
        ok: false,
        errorCode: "MEMORY_BLOCK_LOCKED",
        guidance: "该条目位于后台块级锁定注释内，请在后台网页中编辑。",
      };
    }
    touchedPositions.add(item.position);

    if (op.op === "delete") {
      lineReplacements.set(item.position, null);
    } else if (op.op === "set_lock") {
      lineReplacements.set(
        item.position,
        formatAdminBullet(item.text, op.locked),
      );
    } else {
      const text = sanitizeAdminText(op.text);
      if (!text) {
        return {
          ok: false,
          errorCode: "MEMORY_INVALID_TEXT",
          guidance:
            "修改后的条目需为单行有效文本，且不得包含锁定注释或指令注入特征。",
        };
      }
      const nextLocked = op.locked ?? item.lineLocked;
      lineReplacements.set(item.position, formatAdminBullet(text, nextLocked));
    }
  }

  const sourceLines = markdown.length === 0 ? [] : markdown.split("\n");
  const nextLines: string[] = [];
  for (let i = 0; i < sourceLines.length; i++) {
    if (lineReplacements.has(i)) {
      const replacement = lineReplacements.get(i);
      if (replacement !== null && replacement !== undefined) {
        nextLines.push(replacement);
      }
    } else {
      nextLines.push(sourceLines[i]!);
    }
  }

  for (const sectionKey of canonicalSectionOrder) {
    const newBullets = additions[sectionKey];
    if (newBullets.length === 0) continue;
    const heading = CHAT_MEMORY_SECTIONS[sectionKey];
    const headingIdx = nextLines.findIndex((line) => line.trim() === heading);
    if (headingIdx >= 0) {
      let insertAt = headingIdx + 1;
      while (
        insertAt < nextLines.length &&
        !/^\s*#/u.test(nextLines[insertAt]!)
      ) {
        insertAt++;
      }
      while (
        insertAt > headingIdx + 1 &&
        nextLines[insertAt - 1]!.trim() === ""
      ) {
        insertAt--;
      }
      nextLines.splice(insertAt, 0, ...newBullets);
    } else {
      if (
        nextLines.length > 0 &&
        nextLines[nextLines.length - 1]!.trim() !== ""
      ) {
        nextLines.push("");
      }
      nextLines.push(heading, ...newBullets);
    }
  }

  const content = normalizeMemoryMarkdown(nextLines.join("\n"));
  const blockLocks = extractBlockLockedSegments(markdown);
  if (!blockLocks.every((seg) => content.includes(seg))) {
    return {
      ok: false,
      errorCode: "MEMORY_BLOCK_LOCKED",
      guidance: "操作会破坏后台块级锁定内容，已拒绝。",
    };
  }
  return { ok: true, content };
}
