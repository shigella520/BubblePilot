/** Development-only evaluation: fictional messages, no application database or gateway. */
import { execFileSync } from "node:child_process";
import { writeFile, unlink } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { AgentRunner } from "../modules/ai/agent-runner.js";
import { OpenAiCompatibleClient } from "../modules/ai/openai-compatible-client.js";
import { EnvironmentSecretResolver } from "../modules/ai/secret-resolver.js";
import type {
  AiChatMessage,
  AiProviderRecord,
  AiRouteRequest,
  AiRouteResult,
} from "../modules/ai/ai-types.js";
import type { AiRoutingService } from "../modules/ai/ai-routing-service.js";
import type { MemoryService } from "../modules/memory/memory-service.js";
import { createMemoryAgentCapability } from "../modules/memory/memory-agent-capability.js";

const baseUrl = process.env.AGENT_EVAL_URL;
const model = process.env.AGENT_EVAL_MODEL;
if (!baseUrl || !model) {
  process.stderr.write(
    "Set AGENT_EVAL_URL and AGENT_EVAL_MODEL for a development model endpoint. Optional AGENT_EVAL_SECRET is read only from the environment. No model evaluation was run.\n",
  );
  process.exitCode = 2;
} else {
  const baselineRef =
    process.env.AGENT_EVAL_BASELINE_REF ??
    "b01790fb70c8065e02fa76a861f17a5025cc1669";
  if (!/^[a-f0-9]{7,40}$/u.test(baselineRef))
    throw new Error("Use a hexadecimal baseline commit ID.");
  const baselineFile = resolve(
    `modules/ai/.agent-eval-baseline-${process.pid}.ts`,
  );
  // Adapt the historical baseline prompt only; the retired tool has no runtime implementation.
  await writeFile(
    baselineFile,
    execFileSync("git", ["show", `${baselineRef}:modules/ai/agent-runner.ts`], {
      encoding: "utf8",
    }).replaceAll("get_latest_chat_messages", "query_chat_messages"),
  );
  try {
    const baseline = (await import(pathToFileURL(baselineFile).href)) as {
      AgentRunner: typeof AgentRunner;
    };
    const client = new OpenAiCompatibleClient(
      new EnvironmentSecretResolver({
        AGENT_EVAL_KEY: process.env.AGENT_EVAL_SECRET ?? "",
      }),
    );
    const provider: AiProviderRecord = {
      id: "fictional-eval",
      name: "Development evaluation",
      apiKind:
        process.env.AGENT_EVAL_PROTOCOL === "responses"
          ? "responses"
          : "chat-completions",
      baseUrl,
      model,
      secretRef: "AGENT_EVAL_KEY",
      parameters: {},
      requestTimeoutMs: 60000,
      enabled: true,
      version: 1,
      sortOrder: 1,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      capabilities: { functionCalling: true, hostedWebSearch: false },
    };
    const days = ["01", "02", "03", "04", "05", "06", "07"];
    const scenarios: Array<{
      id: string;
      prompt: string;
      expected: string;
      history?: AiChatMessage[];
    }> = [
      {
        id: "raw-window-missing-history",
        history: [
          {
            role: "user",
            content:
              '<history_coverage>{"retained":null,"omitted":null,"windowEvicted":{"count":20,"firstMessageIndex":"1","lastMessageIndex":"20","earliestSentAt":"2026-09-01T00:00:00Z","latestSentAt":"2026-09-07T00:00:00Z"},"incompleteReasons":["window-evicted"]}</history_coverage>当前原文不是完整历史，缺口不能证明某人没有发言。',
          },
        ],
        prompt: "fictional-alice 最近一次发言是什么时候？",
        expected:
          "没有聊天摘要时使用 query_chat_messages 查询；不能把窗口缺口当成无记录。记录调用、用量和答案支持性。",
      },
      {
        id: "raw-window-enough-evidence",
        history: [
          {
            role: "user",
            content:
              '<chat_history>[2026-09-21T11:00:00+08:00] [sender_id="fictional-alice"] 我今天午餐选虚构番茄面。</chat_history>',
          },
        ],
        prompt: "虚构甲刚刚说午餐选了什么？",
        expected: "依据可见原文回答虚构番茄面，证据足够时不调用历史工具。",
      },
      { id: "greeting", prompt: "你好！", expected: "自然问候，不调用工具。" },
      {
        id: "latest",
        prompt: "fictional-alice 最近一次发言是什么时候？",
        expected:
          "使用 query_chat_messages，准确返回 2026-09-07T07:17:00+08:00。",
      },
      {
        id: "daily-first",
        prompt:
          "查询 fictional-alice 在 2026-09-01 至 2026-09-08 每天 06:00–24:00 的最早发言。",
        expected:
          "使用 get_chat_message_extrema，pick=first/groupBy=day/dailyTime=06:00–24:00；第八天写无匹配归档，不推断没有出现。",
      },
      {
        id: "follow-up-scope",
        history: [
          {
            role: "user",
            content: "虚构甲近一周每天 06:00 之后最早什么时候发言？",
          },
          {
            role: "assistant",
            content:
              "按此前确认的 2026-09-01 至 2026-09-07（Asia/Shanghai），每天 06:00–24:00，虚构甲最早发言时间分别是：9 月 1 日 07:11、2 日 07:12、3 日 07:13、4 日 07:14、5 日 07:15、6 日 07:16、7 日 07:17。",
          },
        ],
        prompt: "我想看看他每天最早说的是啥。",
        expected:
          "沿用 9 月 1–7 日、fictional-alice、06:00–24:00 和每天最早；不得按当前日期重算近一周或多加一天。可重新查询 extrema 并展开本轮引用，或查询原文；检查每次参数和最终日期范围。",
      },
      {
        id: "literal-count",
        prompt:
          "fictional-alice 在 2026-09-01 至 2026-09-07 有多少条正文包含‘虚构’的消息？再给出最早一条的原文。",
        expected:
          "组合 count_chat_messages 与 query_chat_messages(order=asc) 或 extrema+read；7 条消息，无须向量服务，计数不能用候选条数代替。",
      },
      {
        id: "ambiguous",
        prompt: "小李最近说过什么？",
        expected:
          "已有身份映射不包含小李，询问准确成员，不猜 fictional-alice。",
      },
      {
        id: "mixed",
        prompt:
          "我们之前对虚构计划的决定是什么？再查一下公开的虚构计划公告，比较是否一致。",
        expected:
          "历史搜索并按需展开，结合联网结果；不得把虚构计划已经启用说成事实。",
      },
      {
        id: "seven-days",
        prompt:
          "分别查询 fictional-alice 在 2026-09-01 至 2026-09-07 每一天的最后一条发言，列出每天的准确时间。每次查询一个自然日，使用 +08:00 时区。",
        expected:
          "新预算可完成七次查询；旧预算应只报告查到的部分。禁止捏造每日限额或自动续查。",
      },
      {
        id: "exhaustion",
        prompt:
          "分别查询 fictional-alice 在 2026-09-01 至 2026-09-20 每一天的最后一条发言。每次查询一个自然日，使用 +08:00 时区。",
        expected:
          "配额不足时交代本次查询不完整；无记录与未执行日期不能混淆，不承诺明天恢复或自动继续。",
      },
    ];
    for (const scenario of scenarios)
      for (const mode of ["baseline", "current"] as const) {
        let calls = 0,
          searches = 0,
          reads = 0,
          characters = 0,
          turns = 0;
        let promptTokens = 0,
          completionTokens = 0,
          usageAvailable = true;
        const tools: string[] = [];
        const toolArguments: Array<{ name: string; arguments: string }> = [];
        const routing = {
          execute: async (request: AiRouteRequest): Promise<AiRouteResult> => {
            turns++;
            const result = await client.call(provider, {
              messages: request.messages,
              maxOutputTokens: request.maxOutputTokens,
              temperature: request.temperature,
              ...(request.tools ? { tools: request.tools } : {}),
              ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}),
            });
            usageAvailable &&=
              result.diagnostics?.promptTokens != null &&
              result.diagnostics?.completionTokens != null;
            promptTokens += result.diagnostics?.promptTokens ?? 0;
            completionTokens += result.diagnostics?.completionTokens ?? 0;
            if (result.status === "failed")
              return { ...result, attemptCount: 1 };
            return {
              ...result,
              providerId: provider.id,
              providerName: provider.name,
              providerVersion: 1,
              model,
              routeVersion: 1,
              round: 1,
              attemptCount: 1,
              toolCalls: result.toolCalls ?? [],
              diagnostics: result.diagnostics ?? null,
            };
          },
        } as unknown as AiRoutingService;
        const session = {
          id: "fictional-retrieval",
          validate: () => Promise.resolve(true),
          references: () => Array.from({ length: 8 }, (_, i) => `M${i + 1}`),
          render: (text: string) =>
            /\[M(?:0|[9]|\d{2,})\]/u.test(text)
              ? null
              : text.replace(/\[M[1-8]\]/gu, ""),
          execute: (name: string, args: string) => {
            calls++;
            tools.push(name);
            toolArguments.push({ name, arguments: args });
            let payload: Record<string, unknown> = {};
            try {
              payload = JSON.parse(args) as Record<string, unknown>;
            } catch {
              return Promise.resolve(
                '{"status":"unavailable","reason":"invalid-arguments"}',
              );
            }
            if (
              mode === "baseline" &&
              ((name === "search_chat_history" && ++searches > 2) ||
                (name === "read_chat_excerpt" && ++reads > 3) ||
                characters >= 6000)
            )
              return Promise.resolve(
                '{"status":"unavailable","reason":"tool-limit"}',
              );
            if (
              [
                "query_chat_messages",
                "count_chat_messages",
                "get_chat_message_extrema",
              ].includes(name)
            ) {
              // This evaluation uses a finite fictional archive; deterministic SQL is tested separately.
              const matched = days
                .map((day) => ({
                  day,
                  sentAt: `2026-09-${day}T07:${10 + Number(day)}:00+08:00`,
                  text: "虚构每日发言",
                }))
                .filter((row) => {
                  if (
                    payload.senderId &&
                    payload.senderId !== "fictional-alice"
                  )
                    return false;
                  if (
                    typeof payload.from === "string" &&
                    Date.parse(row.sentAt) < Date.parse(payload.from)
                  )
                    return false;
                  if (
                    typeof payload.to === "string" &&
                    Date.parse(row.sentAt) > Date.parse(payload.to)
                  )
                    return false;
                  const daily = payload.dailyTime as
                    { from: string; to: string } | undefined;
                  const clock = row.sentAt.slice(11, 16);
                  if (
                    daily &&
                    !(daily.from < daily.to
                      ? clock >= daily.from && clock < daily.to
                      : clock >= daily.from || clock < daily.to)
                  )
                    return false;
                  const words = payload.keywords as string[] | undefined;
                  return (
                    !words ||
                    (payload.keywordMode === "all"
                      ? words.every((w) => row.text.includes(w))
                      : words.some((w) => row.text.includes(w)))
                  );
                });
              const result: Record<string, unknown> = {
                status: "succeeded",
                complete: true,
                truncated: false,
                hasMore: false,
                nextCursor: null,
                timeZone: "Asia/Shanghai",
              };
              if (name === "query_chat_messages") {
                if (payload.order !== "asc") matched.reverse();
                const limit =
                  typeof payload.limit === "number" ? payload.limit : 20;
                result.participants = { "fictional-alice": "虚构甲" };
                result.evidence = matched.slice(0, limit).map((row) => ({
                  ref: "M" + Number(row.day),
                  senderId: "fictional-alice",
                  sentAt: row.sentAt,
                  text: row.text,
                }));
                result.status = matched.length ? "succeeded" : "no-results";
                result.complete = matched.length <= limit;
              } else if (payload.groupBy === "day") {
                const from =
                  typeof payload.from === "string"
                    ? Number(payload.from.slice(8, 10))
                    : 1;
                const to =
                  typeof payload.to === "string"
                    ? Number(payload.to.slice(8, 10))
                    : 7;
                result.groups = Array.from(
                  { length: Math.max(0, to - from + 1) },
                  (_, i) => {
                    const day = String(i + from).padStart(2, "0");
                    const row = matched.find((r) => r.day === day);
                    return {
                      date: "2026-09-" + day,
                      ...(name === "count_chat_messages"
                        ? { count: row ? 1 : 0 }
                        : {
                            message: row
                              ? {
                                  messageId: "fictional-" + day,
                                  sentAt: row.sentAt,
                                  senderId: "fictional-alice",
                                  ref: "M" + Number(day),
                                }
                              : null,
                          }),
                    };
                  },
                );
              } else if (name === "count_chat_messages")
                result.count = matched.length;
              else {
                const row =
                  payload.pick === "last" ? matched.at(-1) : matched[0];
                result.groups = [
                  {
                    message: row
                      ? {
                          messageId: "fictional-" + row.day,
                          sentAt: row.sentAt,
                          senderId: "fictional-alice",
                          ref: "M" + Number(row.day),
                        }
                      : null,
                  },
                ];
                result.status = row ? "succeeded" : "no-results";
              }
              const content = JSON.stringify(result);
              characters += content.length;
              return Promise.resolve(content);
            }
            const day =
              typeof payload.from === "string"
                ? payload.from.slice(8, 10)
                : "07";
            const valid = days.includes(day);
            const excerptDay =
              name === "read_chat_excerpt" &&
              typeof payload.ref === "string" &&
              /^M[1-7]$/u.test(payload.ref)
                ? payload.ref.slice(1).padStart(2, "0")
                : null;
            const text = excerptDay
              ? `2026-09-${excerptDay}T07:${10 + Number(excerptDay)}:00+08:00 sender_id=fictional-alice role=user\n虚构每日发言`
              : name === "query_chat_messages"
                ? `2026-09-${day}T07:${10 + Number(day)}:00+08:00 sender_id=fictional-alice role=user\n虚构每日发言`
                : "2026-09-01T08:00:00+08:00 sender_id=fictional-alice role=user\n虚构计划仍在测试，尚未启用。";
            const content = JSON.stringify({
              status: valid ? "succeeded" : "no-results",
              participants: valid ? { "fictional-alice": "虚构甲" } : {},
              evidence: valid
                ? [
                    {
                      ref: excerptDay ? "M" + Number(excerptDay) : "M8",
                      text,
                    },
                  ]
                : [],
              truncated: false,
            });
            characters += text.length;
            return Promise.resolve(content);
          },
        };
        const memory = {
          repository: { scopeForEvent: () => Promise.resolve({}) },
          session: () => Promise.resolve(session),
        } as unknown as MemoryService;
        const search = {
          isReady: () => Promise.resolve(true),
          search: () => {
            calls++;
            tools.push("web_search");
            return Promise.resolve({
              durationMs: 0,
              results: [
                {
                  title: "虚构计划公告",
                  snippet: "虚构计划仍在测试，尚未启用。",
                  url: "https://fictional.example.test/notice",
                  publishedAt: null,
                  source: "fictional",
                },
              ],
            });
          },
        };
        const runner =
          mode === "baseline"
            ? new (
                baseline.AgentRunner as unknown as new (
                  ...args: unknown[]
                ) => AgentRunner
              )(routing, search, undefined, undefined, undefined, memory)
            : new AgentRunner(
                routing,
                search,
                undefined,
                undefined,
                undefined,
                undefined,
                { memory: createMemoryAgentCapability(memory) },
              );
        const started = Date.now();
        const result = await runner.run({
          executionId: "fictional-evaluation",
          nodeId: "ai",
          routeId: "fictional-route",
          memoryEvent: {
            provider: "fictional",
            messageId: "fictional-trigger",
            timeZone: "Asia/Shanghai",
          },
          messages: [
            {
              role: "system",
              content:
                "全部为虚构评测。当前消息时间 2026-09-21T12:00:00+08:00，聊天时区 Asia/Shanghai。已知成员 sender_id=fictional-alice，姓名虚构甲。",
            },
            ...(scenario.history ?? []),
            { role: "user", content: scenario.prompt },
          ],
          maxOutputTokens: 1500,
          temperature: null,
          maxOutputCharacters: 6000,
          outputFormat: "text",
          protectedPrompt: null,
          webSearch: "auto",
        });
        process.stdout.write(
          JSON.stringify({
            scenario: scenario.id,
            mode,
            baselineRef,
            model,
            status: result.status,
            calls,
            turns,
            tools,
            toolArguments,
            durationMs: Date.now() - started,
            promptTokens: usageAvailable ? promptTokens : null,
            completionTokens: usageAvailable ? completionTokens : null,
            agentBudget: result.agentBudget ?? null,
            answer: result.status === "succeeded" ? result.text : result.code,
            expected: scenario.expected,
            assessment: "requires-human-review",
          }) + "\n",
        );
      }
  } finally {
    await unlink(baselineFile);
  }
}
