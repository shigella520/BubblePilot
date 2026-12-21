import { sha256 } from "../shared/canonical-json.js";
import { detectInjectionPattern } from "./role-memory-guardrails.js";

export const personalHeading = "## 成员印象与偏好";
export type MemberBindings = Record<
  string,
  { owner: string; evidence: number }
>;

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
  let locked = false;
  for (const [position, line] of lines.entries()) {
    if (/^\s*#/u.test(line)) inSection = line === personalHeading;
    if (/<!--\s*lock:start\s*-->/u.test(line)) locked = true;
    if (/<!--\s*lock:end\s*-->/u.test(line)) locked = false;
    if (!inSection || lines.indexOf(line) !== lines.lastIndexOf(line)) continue;
    const match = /^- (.+?)(（本人确认）)?[：:]\s*(.+)$/u.exec(line);
    if (!match || !namePattern.test(match[1]!)) continue;
    const fact = match[3]!.trim();
    if (!safeFact(fact)) continue;
    result.push({
      line,
      position,
      label: match[1]!,
      confirmed: !!match[2],
      fact,
      locked,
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
  | { action: "remember"; fact: string }
  | { action: "update_memory"; target: string; fact: string }
  | { action: "forget_memory"; target: string };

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
    /^(?:把|将|幫我將|將)?(.+?)(?:改成|改为|改做|改返|更正为)[ ：:]*(.+)$/u.exec(
      text,
    );
  const add = /^(?:记住|记低|記住|记下)[ ：:]*(.+)$/u.exec(text);
  const fact = (update?.[2] ?? add?.[1])?.trim();
  if (!fact || !firstPerson.test(fact) || !safeFact(fact)) return null;
  return update
    ? { action: "update_memory", target: update[1]!.trim(), fact }
    : { action: "remember", fact };
}

export function targetMatches(target: string, id: string, fact: string) {
  return (
    target === id ||
    target === fact ||
    (!fact.startsWith("我") && target === "我" + fact)
  );
}
