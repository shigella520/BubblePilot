import { z } from "zod";

export const interactionCapabilitySchema = z.enum([
  "message",
  "scheduled",
  "role-memory",
  "idle",
]);
export type InteractionCapability = z.infer<typeof interactionCapabilitySchema>;

export const interactionChatScopeSchema = z.enum([
  "all",
  "group",
  "direct",
  "chat",
]);
export type InteractionChatScope = z.infer<typeof interactionChatScopeSchema>;
export type InteractionChatType = "group" | "direct" | "unknown";

const timeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value }).format(0);
      return true;
    } catch {
      return false;
    }
  }, "Invalid IANA time zone.");

const clockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u);

export const interactionQuietPeriodSchema = z
  .object({
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length),
    start: clockSchema,
    end: clockSchema,
  })
  .strict()
  .refine(
    (period) => period.start !== period.end,
    "Quiet period start and end must differ.",
  );

export const scheduledCapabilityConfigSchema = z
  .object({
    timeZone: timeZoneSchema.default("Asia/Shanghai"),
    memberPendingLimit: z.number().int().min(1).max(100).default(20),
  })
  .strict();

export type ScheduledCapabilityConfig = z.infer<
  typeof scheduledCapabilityConfigSchema
>;

export const DEFAULT_IDLE_TASK_INSTRUCTION =
  '你是聊天中的 Bot。判断此刻是否适合自然发一条简短消息开启话题或跟进之前的话题。如果最近已经有人离开、话题已自然结束或没有合适内容，返回 skip。只输出 JSON：{"action":"skip","reason":"no-suitable-topic"} 或 {"action":"send","text":"..."}。';

export const idleCapabilityConfigSchema = z
  .object({
    idleMinutes: z.number().int().min(2).max(360).default(60),
    timeZone: timeZoneSchema.default("Asia/Shanghai"),
    quietPeriods: z
      .array(interactionQuietPeriodSchema)
      .max(20)
      .default([{ days: [1, 2, 3, 4, 5, 6, 7], start: "23:00", end: "09:00" }]),
    dailyLimit: z.number().int().min(2).max(666).default(2),
    taskInstruction: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .default(DEFAULT_IDLE_TASK_INSTRUCTION),
  })
  .strict();

export type IdleCapabilityConfig = z.infer<typeof idleCapabilityConfigSchema>;

export const interactionPolicyUpsertSchema = z
  .object({
    workflowId: z.string().uuid(),
    capability: interactionCapabilitySchema,
    chatScope: interactionChatScopeSchema,
    chatId: z.string().uuid().nullable().optional(),
    enabled: z.boolean(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.chatScope !== "chat" &&
        (v.chatId === undefined || v.chatId === null)) ||
      (v.chatScope === "chat" && typeof v.chatId === "string"),
    {
      message:
        "chatId must be omitted/null when chatScope is 'all', 'group', or 'direct' and required when chatScope is 'chat'.",
    },
  );

export type InteractionPolicyUpsertInput = z.infer<
  typeof interactionPolicyUpsertSchema
>;

export const interactionPolicyQuerySchema = z.object({
  workflowId: z.string().uuid().optional(),
  capability: interactionCapabilitySchema.optional(),
  chatId: z.string().uuid().optional(),
});

export const interactionPolicyIdParamsSchema = z.object({
  policyId: z.string().uuid(),
});

export interface InteractionPolicyRule {
  readonly id: string;
  readonly workflowId: string;
  readonly capability: InteractionCapability;
  readonly chatScope: InteractionChatScope;
  readonly chatId: string | null;
  readonly enabled: boolean;
  readonly config: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly workflowName?: string | null;
  readonly chatDisplayName?: string | null;
  readonly providerChatId?: string | null;
}

export function normalizeInteractionPolicyConfig(
  capability: InteractionCapability,
  chatScope: InteractionChatScope,
  rawConfig: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (
    chatScope !== "all" ||
    !rawConfig ||
    Object.keys(rawConfig).length === 0
  ) {
    return {};
  }
  if (capability === "scheduled") {
    return scheduledCapabilityConfigSchema.parse(rawConfig);
  }
  if (capability === "idle") {
    return idleCapabilityConfigSchema.parse(rawConfig);
  }
  return {};
}

export function parseScheduledCapabilityConfig(
  raw: Record<string, unknown> | undefined,
): ScheduledCapabilityConfig {
  const parsed = scheduledCapabilityConfigSchema.safeParse(raw ?? {});
  return parsed.success
    ? parsed.data
    : scheduledCapabilityConfigSchema.parse({});
}

export function parseIdleCapabilityConfig(
  raw: Record<string, unknown> | undefined,
): IdleCapabilityConfig {
  const parsed = idleCapabilityConfigSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : idleCapabilityConfigSchema.parse({});
}

/**
 * Override resolution identical to plugin authorizations:
 * explicit `chat` override > chat-type default (`group` | `direct`) > workflow-wide `all` fallback.
 */
export function selectEffectiveInteractionPolicy(
  rules: readonly InteractionPolicyRule[],
  workflowId: string,
  capability: InteractionCapability,
  chatId: string | null,
  chatType: InteractionChatType | null = null,
): InteractionPolicyRule | null {
  if (chatId !== null) {
    const chatRule = rules.find(
      (r) =>
        r.workflowId === workflowId &&
        r.capability === capability &&
        r.chatScope === "chat" &&
        r.chatId === chatId,
    );
    if (chatRule) return chatRule;
  }
  if (chatType === "group" || chatType === "direct") {
    const typeRule = rules.find(
      (r) =>
        r.workflowId === workflowId &&
        r.capability === capability &&
        r.chatScope === chatType,
    );
    if (typeRule) return typeRule;
  }
  return (
    rules.find(
      (r) =>
        r.workflowId === workflowId &&
        r.capability === capability &&
        r.chatScope === "all",
    ) ?? null
  );
}

export function resolveEffectiveInteractionEnabled(
  rules: readonly InteractionPolicyRule[],
  workflowId: string,
  capability: InteractionCapability,
  chatId: string | null,
  defaultWhenAbsent = false,
  chatType: InteractionChatType | null = null,
): { enabled: boolean; source: InteractionChatScope | "default" } {
  const rule = selectEffectiveInteractionPolicy(
    rules,
    workflowId,
    capability,
    chatId,
    chatType,
  );
  if (!rule) return { enabled: defaultWhenAbsent, source: "default" };
  return { enabled: rule.enabled, source: rule.chatScope };
}
