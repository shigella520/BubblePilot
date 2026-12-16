import { readFileSync } from "node:fs";
import { z } from "zod";

export const defaultDeniedDomains = [
  "person",
  "device_tracker",
  "camera",
  "lock",
  "alarm_control_panel",
  "notify",
  "update",
  "button",
  "script",
  "scene",
  "automation",
  "tts",
  "stt",
  "conversation",
  "zone",
] as const;

export const defaultDeniedPatterns = [
  "ikuai",
  "bluebubbles",
  "token",
  "password",
  "secret",
  "api_key",
  "ip_address",
  "public_ip",
  "wan_ip",
  "mac_address",
  "gps",
  "latitude",
  "longitude",
  "geocoded",
  "location",
  "ssid",
  "bssid",
  "phone_number",
  "imei",
] as const;

const integer = (value: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(value);

const cidr = z
  .string()
  .regex(/^(?:\d{1,3}\.){3}\d{1,3}\/(?:[0-9]|[12][0-9]|3[0-2])$/u);

const csvList = (fallback: readonly string[] = []) =>
  z
    .string()
    .optional()
    .transform((value) => {
      if (value === undefined) return [...fallback];
      return [
        ...new Set(
          value
            .split(",")
            .map((part) => part.trim().toLowerCase())
            .filter(Boolean),
        ),
      ];
    });

const configObject = z
  .object({
    PORT: integer(8080, 1, 65535),
    LISTEN_HOST: z.string().min(1).optional(),
    LISTEN_EXCLUDE_CIDR: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      )
      .pipe(z.array(cidr)),
    MAX_MCP_SESSIONS: integer(16, 1, 64),
    SESSION_TTL_SECONDS: integer(900, 60, 3600),
    HA_BASE_URL: z.url().refine((value) => {
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    }),
    HA_TIMEOUT_SECONDS: integer(20, 3, 90),
    HA_TIMEZONE: z
      .string()
      .default("Asia/Shanghai")
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format();
          return true;
        } catch {
          return false;
        }
      }),
    HA_REGISTRY_CACHE_SECONDS: integer(300, 10, 3600),
    HA_HISTORY_MAX_DAYS: integer(7, 1, 30),
    HA_HISTORY_MAX_POINTS_PER_ENTITY: integer(60, 5, 200),
    HA_ALLOWED_DOMAINS: csvList([]),
    HA_DENIED_DOMAINS: csvList(defaultDeniedDomains),
    HA_DENIED_ENTITY_PATTERNS: csvList(defaultDeniedPatterns),
    HA_ALLOWED_ENTITIES: csvList([]),
    HA_DENIED_ENTITIES: csvList([]),
    MCP_BEARER_TOKEN: z.string().optional(),
    MCP_BEARER_TOKEN_FILE: z.string().optional(),
    HA_ACCESS_TOKEN: z.string().optional(),
    HA_ACCESS_TOKEN_FILE: z.string().optional(),
  })
  .strict();

export const configSchema = configObject
  .refine((c) => !!c.MCP_BEARER_TOKEN !== !!c.MCP_BEARER_TOKEN_FILE, {
    path: ["MCP_BEARER_TOKEN"],
    message: "Provide exactly one of MCP_BEARER_TOKEN or MCP_BEARER_TOKEN_FILE",
  })
  .refine((c) => !!c.HA_ACCESS_TOKEN !== !!c.HA_ACCESS_TOKEN_FILE, {
    path: ["HA_ACCESS_TOKEN"],
    message: "Provide exactly one of HA_ACCESS_TOKEN or HA_ACCESS_TOKEN_FILE",
  });

export type Config = Omit<
  z.infer<typeof configSchema>,
  | "MCP_BEARER_TOKEN"
  | "MCP_BEARER_TOKEN_FILE"
  | "HA_ACCESS_TOKEN"
  | "HA_ACCESS_TOKEN_FILE"
>;

const ownKeys = new Set(Object.keys(configObject.shape));

function readSecret(value: string | undefined, file: string | undefined) {
  const raw = (file ? readFileSync(file, "utf8") : (value ?? "")).trim();
  if (raw.length < 24 || raw.length > 4096 || /[\r\n]/u.test(raw))
    throw new Error("Invalid secret");
  return raw;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const relevant = Object.fromEntries(
    Object.entries(env).filter(([key]) => ownKeys.has(key)),
  );
  const result = configSchema.safeParse(relevant);
  if (!result.success)
    throw new Error(
      `Invalid configuration: ${result.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
    );
  const {
    MCP_BEARER_TOKEN,
    MCP_BEARER_TOKEN_FILE,
    HA_ACCESS_TOKEN,
    HA_ACCESS_TOKEN_FILE,
    ...config
  } = result.data;
  return {
    config: config satisfies Config,
    token: readSecret(MCP_BEARER_TOKEN, MCP_BEARER_TOKEN_FILE),
    haAccessToken: readSecret(HA_ACCESS_TOKEN, HA_ACCESS_TOKEN_FILE),
  };
}
