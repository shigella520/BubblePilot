import type { Config } from "./config.js";

const entityIdPattern = /^[a-z0-9_]+\.[a-z0-9_]+$/u;

const sensitiveAttributeKeyPattern =
  /(?:^|_)(?:latitude|longitude|gps_accuracy|altitude|vertical_accuracy|ip|ip_address|local_ip|wan_ip|public_ip|source_ip|mac|mac_address|entity_picture|access_token|token|password|secret|api_key|ssid|bssid|phone|phone_number|email|imei|user_id|device_id|host|url)(?:$|_)/iu;

const ignoredAttributeKeys = new Set([
  "context",
  "attribution",
  "icon",
  "supported_features",
  "restored",
]);

export function normalizeEntityId(entityId: string): string {
  return entityId.trim().toLowerCase();
}

export function isValidEntityId(entityId: string): boolean {
  return entityIdPattern.test(normalizeEntityId(entityId));
}

export function entityDomain(entityId: string): string {
  const normalized = normalizeEntityId(entityId);
  const dot = normalized.indexOf(".");
  return dot > 0 ? normalized.slice(0, dot) : "";
}

export interface PrivacyPolicyConfig {
  allowedDomains: readonly string[];
  deniedDomains: readonly string[];
  deniedPatterns: readonly string[];
  allowedEntities: readonly string[];
  deniedEntities: readonly string[];
}

export function privacyConfigFromEnv(
  config: Pick<
    Config,
    | "HA_ALLOWED_DOMAINS"
    | "HA_DENIED_DOMAINS"
    | "HA_DENIED_ENTITY_PATTERNS"
    | "HA_ALLOWED_ENTITIES"
    | "HA_DENIED_ENTITIES"
  >,
): PrivacyPolicyConfig {
  return {
    allowedDomains: config.HA_ALLOWED_DOMAINS,
    deniedDomains: config.HA_DENIED_DOMAINS,
    deniedPatterns: config.HA_DENIED_ENTITY_PATTERNS,
    allowedEntities: config.HA_ALLOWED_ENTITIES,
    deniedEntities: config.HA_DENIED_ENTITIES,
  };
}

function matchesPattern(haystack: string, pattern: string): boolean {
  if (!pattern.includes("*")) return haystack.includes(pattern);
  const parts = pattern.split("*").filter(Boolean);
  let cursor = 0;
  for (const part of parts) {
    const found = haystack.indexOf(part, cursor);
    if (found < 0) return false;
    cursor = found + part.length;
  }
  return true;
}

export class PrivacyPolicy {
  private readonly allowedDomains: Set<string>;
  private readonly deniedDomains: Set<string>;
  private readonly deniedPatterns: readonly string[];
  private readonly allowedEntities: Set<string>;
  private readonly deniedEntities: Set<string>;

  constructor(config: PrivacyPolicyConfig) {
    this.allowedDomains = new Set(
      config.allowedDomains.map((v) => v.toLowerCase()),
    );
    this.deniedDomains = new Set(
      config.deniedDomains.map((v) => v.toLowerCase()),
    );
    this.deniedPatterns = config.deniedPatterns
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    this.allowedEntities = new Set(
      config.allowedEntities.map((v) => normalizeEntityId(v)),
    );
    this.deniedEntities = new Set(
      config.deniedEntities.map((v) => normalizeEntityId(v)),
    );
  }

  /**
   * Fail-closed visibility check for group-chat safety.
   * Order: valid ID -> explicit deny -> explicit allow -> domain check -> pattern check.
   */
  isAllowed(entityId: string, friendlyName?: string | null): boolean {
    const normalized = normalizeEntityId(entityId);
    if (!entityIdPattern.test(normalized)) return false;
    if (this.deniedEntities.has(normalized)) return false;
    if (this.allowedEntities.has(normalized)) return true;

    const domain = entityDomain(normalized);
    if (this.allowedDomains.size > 0) {
      if (!this.allowedDomains.has(domain)) return false;
    } else if (this.deniedDomains.has(domain)) {
      return false;
    }

    const loweredName = (friendlyName ?? "").toLowerCase();
    for (const pattern of this.deniedPatterns) {
      if (
        matchesPattern(normalized, pattern) ||
        (loweredName.length > 0 && matchesPattern(loweredName, pattern))
      ) {
        return false;
      }
    }
    return true;
  }
}

function sanitizeAttributeValue(
  value: unknown,
):
  string | number | boolean | null | (string | number | boolean)[] | undefined {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
  }
  if (Array.isArray(value)) {
    const primitives = value
      .slice(0, 10)
      .filter(
        (item): item is string | number | boolean =>
          typeof item === "string" ||
          (typeof item === "number" && Number.isFinite(item)) ||
          typeof item === "boolean",
      )
      .map((item) =>
        typeof item === "string" && item.length > 80
          ? `${item.slice(0, 77)}...`
          : item,
      );
    return primitives.length > 0 ? primitives : undefined;
  }
  return undefined;
}

/** Remove privacy-sensitive and oversized attributes before returning to the model. */
export function sanitizeAttributes(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const result: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 20) break;
    const lowered = key.toLowerCase();
    if (ignoredAttributeKeys.has(lowered)) continue;
    if (sensitiveAttributeKeyPattern.test(lowered)) continue;
    const sanitized = sanitizeAttributeValue(value);
    if (sanitized === undefined) continue;
    result[key] = sanitized;
    count++;
  }
  return result;
}
