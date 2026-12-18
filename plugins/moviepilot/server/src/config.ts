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

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65534).default(8080),
  LISTEN_HOST: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  LISTEN_EXCLUDE_CIDR: cidrList,
  MAX_MCP_SESSIONS: z.coerce.number().int().min(1).max(128).default(16),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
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
    .default(90),
  MP_CLEANUP_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(2),
  MP_CLEANUP_JOB_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(86400)
    .default(21600),
  MP_TIMEZONE: z.string().trim().min(1).default("Asia/Shanghai"),
});

export type MpServerConfig = Omit<
  z.infer<typeof envSchema>,
  "MCP_BEARER_TOKEN" | "MP_API_TOKEN"
>;

export interface LoadedConfig {
  config: MpServerConfig;
  token: string;
  mpApiToken: string;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const parsed = envSchema.parse(env);
  const { MCP_BEARER_TOKEN, MP_API_TOKEN, ...config } = parsed;
  return {
    config,
    token: MCP_BEARER_TOKEN,
    mpApiToken: MP_API_TOKEN,
  };
}
