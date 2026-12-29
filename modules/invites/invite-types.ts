import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

export type InviteStatus = "pending" | "activated" | "revoked" | "expired";
export type InviteWelcomeDeliveryStatus =
  "pending" | "sending" | "confirmed" | "failed" | "unknown";

const CONTROL_CHARS = /[\p{Cc}\p{Cf}]/u;
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ACTIVATION_CODE_REGEX = /#BP-([0-9A-HJKMNP-TV-Z]{8})(?![0-9A-Z])/iu;

function noControlChars(value: string): boolean {
  return !CONTROL_CHARS.test(value);
}

function noControlExceptNewlines(value: string): boolean {
  // Allow \n, \r (normalized to \n) and ZWJ (\u200D for compound emoji)
  // while blocking other control/format characters.
  return !/[\p{Cc}\p{Cf}]/u.test(
    value.replaceAll("\r", "").replaceAll("\n", "").replaceAll("\u200D", ""),
  );
}

function isSafeHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

const MAX_AVATAR_DATA_URL_LENGTH = 180_000; // ~130 KiB base64 payload

function isSafeAvatarDataUrl(value: string): boolean {
  if (value.length > MAX_AVATAR_DATA_URL_LENGTH) return false;
  return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/u.test(value);
}

export const inviteSettingsUpdateSchema = z
  .object({
    enabled: z.boolean(),
    publicBaseUrl: z
      .string()
      .trim()
      .max(300)
      .refine(isSafeHttpUrl, "Public base URL must use http:// or https://.")
      .nullable(),
    botImessageAddress: z
      .string()
      .trim()
      .min(3)
      .max(200)
      .refine(noControlChars, "iMessage address contains invalid characters.")
      .nullable(),
    botDisplayName: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine(noControlChars, "Display name contains invalid characters."),
    vcardName: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine(noControlChars, "vCard name contains invalid characters.")
      .nullable()
      .optional()
      .default(null),
    botTagline: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine(noControlChars, "Tagline contains invalid characters."),
    botAvatarDataUrl: z
      .string()
      .trim()
      .refine(
        isSafeAvatarDataUrl,
        "Avatar must be a PNG, JPEG, or WebP data URL within 128 KiB.",
      )
      .nullable(),
    privacyNotice: z
      .string()
      .transform((value) =>
        value.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
      )
      .pipe(
        z
          .string()
          .trim()
          .min(1)
          .max(1_000)
          .refine(
            noControlExceptNewlines,
            "Privacy notice contains invalid characters.",
          ),
      ),
    welcomeMessageTemplate: z
      .string()
      .transform((value) =>
        value.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
      )
      .pipe(
        z
          .string()
          .trim()
          .min(1)
          .max(2_000)
          .refine(
            noControlExceptNewlines,
            "Welcome template contains invalid characters.",
          ),
      ),
    brandFooterText: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(noControlChars, "Brand footer contains invalid characters."),
    brandFooterUrl: z
      .string()
      .trim()
      .max(300)
      .refine(isSafeHttpUrl, "Brand footer URL must use http:// or https://.")
      .nullable(),
    defaultExpiryHours: z.number().int().min(1).max(720),
    expectedVersion: z.number().int().positive(),
  })
  .strict();

export type InviteSettingsUpdate = z.infer<typeof inviteSettingsUpdateSchema>;

export const createInviteBodySchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(noControlChars, "Label contains invalid characters.")
      .nullable()
      .optional(),
    workflowId: z.string().uuid(),
    triggerId: z.string().uuid().nullable().optional(),
    enableLongTermMemory: z.boolean().optional().default(true),
    expiresInHours: z.number().int().min(1).max(720).optional(),
  })
  .strict();

export type CreateInviteInput = z.infer<typeof createInviteBodySchema>;

export const inviteListQuerySchema = z.object({
  status: z.enum(["pending", "activated", "revoked", "expired"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const inviteIdParamsSchema = z.object({
  inviteId: z.string().uuid(),
});

export const publicInviteTokenParamsSchema = z.object({
  token: z
    .string()
    .trim()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/u, "Invalid invite token format."),
});

export const publicInviteClaimBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "请输入你的称呼")
      .max(40, "称呼最多 40 个字符")
      .refine(noControlChars, "称呼包含非法控制字符"),
  })
  .strict();

export interface InviteSettingsView {
  readonly enabled: boolean;
  readonly publicBaseUrl: string | null;
  readonly botImessageAddress: string | null;
  readonly botDisplayName: string;
  readonly vcardName: string | null;
  readonly botTagline: string;
  readonly botAvatarDataUrl: string | null;
  readonly privacyNotice: string;
  readonly welcomeMessageTemplate: string;
  readonly brandFooterText: string;
  readonly brandFooterUrl: string | null;
  readonly defaultExpiryHours: number;
  readonly version: number;
  readonly updatedAt: string;
}

export interface InviteRecordView {
  readonly id: string;
  readonly label: string | null;
  readonly status: InviteStatus;
  readonly inviteUrl: string | null;
  readonly activationCodeHint: string;
  readonly workflowId: string;
  readonly workflowName: string | null;
  readonly workflowBotNickname: string | null;
  readonly triggerId: string | null;
  readonly triggerName: string | null;
  readonly enableLongTermMemory: boolean;
  readonly inviteeName: string | null;
  readonly inviteeClaimedAt: string | null;
  readonly expiresAt: string;
  readonly activatedAt: string | null;
  readonly activatedChatId: string | null;
  readonly activatedChatName: string | null;
  readonly welcomeDeliveryStatus: InviteWelcomeDeliveryStatus;
  readonly welcomeErrorCode: string | null;
  readonly welcomeSentAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface PublicInviteClaimResult {
  readonly inviteeName: string;
  readonly botImessageAddress: string;
  readonly activationCode: string;
  readonly prefillText: string;
  readonly smsUrl: string;
}

export interface InviteActivationResult {
  readonly activated: boolean;
  readonly inviteId?: string;
  readonly chatId?: string;
  readonly workflowId?: string;
  readonly welcomeDeliveryStatus?: InviteWelcomeDeliveryStatus;
}

export function hashInviteSecret(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function generatePageToken(): string {
  return randomBytes(24).toString("base64url");
}

export function generateActivationCode(): string {
  const bytes = randomBytes(8);
  let suffix = "";
  for (let i = 0; i < 8; i++) {
    suffix += CROCKFORD_ALPHABET[bytes[i]! % CROCKFORD_ALPHABET.length];
  }
  return `BP-${suffix}`;
}

export function activationCodeHint(code: string): string {
  // e.g. "BP-7K4M9Q2X" -> "BP-7K****"
  return `${code.slice(0, 5)}****`;
}

export function extractActivationCodeFromMessage(
  body: string | null | undefined,
): string | null {
  if (!body) return null;
  const match = ACTIVATION_CODE_REGEX.exec(body);
  if (!match || !match[1]) return null;
  return `BP-${match[1].toUpperCase()}`;
}

export function normalizePublicBaseUrl(url: string | null): string | null {
  if (!url) return null;
  return url.trim().replace(/\/+$/u, "");
}

export function buildInviteUrl(
  publicBaseUrl: string | null,
  pageToken: string,
): string | null {
  const normalized = normalizePublicBaseUrl(publicBaseUrl);
  if (!normalized) return null;
  return `${normalized}/invite/${encodeURIComponent(pageToken)}`;
}

export function buildPrefillMessage(
  inviteeName: string,
  botDisplayName: string,
  activationCode: string,
): string {
  const cleanName = inviteeName.trim();
  const cleanBot = botDisplayName.trim() || "助理";
  return `你好 ${cleanBot}，我是${cleanName} #${activationCode}`;
}

export function buildSmsLaunchUrl(
  address: string,
  prefillText: string,
): string {
  // iOS 8+ & macOS Messages accept `sms:<recipient>&body=<encoded>`.
  const recipient = address.trim();
  return `sms:${encodeURIComponent(recipient)}&body=${encodeURIComponent(prefillText)}`;
}

export function renderWelcomeMessage(
  template: string,
  vars: { name: string | null; botName: string },
): string {
  const displayName = vars.name?.trim() || "朋友";
  return template
    .replaceAll("{{name}}", displayName)
    .replaceAll("{{botName}}", vars.botName.trim() || "助理")
    .trim();
}

export function resolveInviteRoleName(
  workflowBotNickname: string | null | undefined,
  fallbackDisplayName: string,
): string {
  const role = workflowBotNickname?.trim();
  if (role) return role;
  return fallbackDisplayName.trim() || "助理";
}

export function resolveInviteVCardName(
  configuredVCardName: string | null | undefined,
  workflowBotNickname: string | null | undefined,
  fallbackDisplayName: string,
): string {
  const configured = configuredVCardName?.trim();
  if (configured) return configured;
  return resolveInviteRoleName(workflowBotNickname, fallbackDisplayName);
}

export function buildVCardFilenames(displayName: string): {
  readonly filename: string;
  readonly asciiFilename: string;
} {
  const cleaned = displayName
    .trim()
    .replaceAll(/[/\\:*?"<>|\r\n]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .slice(0, 64)
    .trim();
  const base = cleaned || "bubblepilot-assistant";
  const asciiBase = base
    .replaceAll(/[^A-Za-z0-9._ -]/gu, "")
    .replaceAll(/\s+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  return {
    filename: `${base}.vcf`,
    asciiFilename: `${asciiBase || "bubblepilot-assistant"}.vcf`,
  };
}
