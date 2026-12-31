import { z } from "zod";

const cidrList = z
  .string()
  .optional()
  .default("")
  .transform((raw) =>
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
  );

const optionalTrimmed = z
  .string()
  .optional()
  .transform((v) => {
    const trimmed = v?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65534).default(8080),
    LISTEN_HOST: optionalTrimmed,
    LISTEN_EXCLUDE_CIDR: cidrList,
    MAX_MCP_SESSIONS: z.coerce.number().int().min(1).max(128).default(16),
    SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86400)
      .default(900),
    MCP_BEARER_TOKEN: z.string().trim().min(24),
    MP_BASE_URL: z
      .string()
      .trim()
      .url()
      .refine(
        (url) => url.startsWith("http://") || url.startsWith("https://"),
        "MP_BASE_URL must use http:// or https://",
      )
      .transform((url) => url.replace(/\/+$/u, "")),
    MP_API_TOKEN: z.string().trim().min(8),
    MP_TIMEOUT_SECONDS: z.coerce.number().int().min(3).max(120).default(30),
    MP_DELETE_TIMEOUT_SECONDS: z.coerce
      .number()
      .int()
      .min(5)
      .max(300)
      .default(120),
    MP_CLEANUP_MAX_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(4)
      .default(1),
    MP_CLEANUP_JOB_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(86400)
      .default(21600),
    MP_TIMEZONE: z.string().trim().min(1).default("Asia/Shanghai"),
    JELLYFIN_BASE_URL: optionalTrimmed
      .refine(
        (url) =>
          url === undefined ||
          ((url.startsWith("http://") || url.startsWith("https://")) &&
            URL.canParse(url)),
        "JELLYFIN_BASE_URL must be a valid http:// or https:// URL",
      )
      .transform((url) => url?.replace(/\/+$/u, "")),
    JELLYFIN_API_KEY: optionalTrimmed,
    JELLYFIN_USER: optionalTrimmed,
    JELLYFIN_TIMEOUT_SECONDS: z.coerce
      .number()
      .int()
      .min(3)
      .max(60)
      .default(15),
  })
  .superRefine((val, ctx) => {
    const hasUrl = Boolean(val.JELLYFIN_BASE_URL);
    const hasKey = Boolean(val.JELLYFIN_API_KEY);
    if (hasUrl !== hasKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasUrl ? "JELLYFIN_API_KEY" : "JELLYFIN_BASE_URL"],
        message: "JELLYFIN_BASE_URL and JELLYFIN_API_KEY must be set together",
      });
    }
    if (hasKey && val.JELLYFIN_API_KEY && val.JELLYFIN_API_KEY.length < 8) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JELLYFIN_API_KEY"],
        message: "JELLYFIN_API_KEY must be at least 8 characters",
      });
    }
  });

export type MpServerConfig = Omit<
  z.infer<typeof envSchema>,
  "MCP_BEARER_TOKEN" | "MP_API_TOKEN" | "JELLYFIN_API_KEY"
>;

export interface LoadedConfig {
  config: MpServerConfig;
  token: string;
  mpApiToken: string;
  jellyfinApiKey?: string;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const parsed = envSchema.parse(env);
  const { MCP_BEARER_TOKEN, MP_API_TOKEN, JELLYFIN_API_KEY, ...config } =
    parsed;
  return {
    config,
    token: MCP_BEARER_TOKEN,
    mpApiToken: MP_API_TOKEN,
    ...(JELLYFIN_API_KEY ? { jellyfinApiKey: JELLYFIN_API_KEY } : {}),
  };
}
