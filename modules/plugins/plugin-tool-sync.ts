import { digest } from "./plugin-package.js";
import { isRiskUpgrade, type ApprovedTool } from "./plugin-types.js";

/** Object order is not JSON Schema semantics; array order and schema values are retained. */
export function canonicalToolValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalToolValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonicalToolValue(item)]),
    );
  return value;
}

function contract(tool: ApprovedTool) {
  return canonicalToolValue({
    server: tool.server,
    definition: {
      ...tool.definition,
      description: tool.definition.description.trim(),
    },
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    // Declared only when present, so tools without it keep their approval;
    // adding, changing or removing it is reviewed like any contract change.
    ...(tool.ordering ? { ordering: tool.ordering } : {}),
    ...(tool.riskTier ? { riskTier: tool.riskTier } : {}),
    // Binary transport metadata (attachmentTransferVersion, fileExportVersion,
    // exportFileTypes, transportKind, required tool sets) is independently bound
    // on workflow nodes and re-checked against both saved approval and live MCP
    // capabilities before every transfer. Keeping these out of the ordinary tool
    // contract prevents plugin upgrades from breaking unrelated workflows, while
    // mergeSyncedTool preserves only the administrator's previously approved
    // transport flags.
    // Generator namespaces and accepted inputs change what BP routes and
    // imports, so they still require review when changed.
    ...(tool.transportWorkspacePrefix
      ? { transportWorkspacePrefix: tool.transportWorkspacePrefix }
      : {}),
    ...(tool.attachmentMimeTypes
      ? { attachmentMimeTypes: tool.attachmentMimeTypes }
      : {}),
  });
}

export function toolContractHash(tool: ApprovedTool): string {
  return digest(contract(tool));
}

/**
 * Applies a compatible tool update while preserving ONLY the administrator's
 * previously approved binary transport capability versions (never smuggling
 * newly advertised attachment/image/file transport versions via auto-sync).
 */
export function mergeSyncedTool(
  approved: ApprovedTool,
  next: ApprovedTool,
): ApprovedTool {
  const {
    attachmentTransferVersion: _a,
    fileExportVersion: _f,
    exportFileTypes: _ft,
    transportKind: _tk,
    transportExportRequiredTools: _er,
    transportAttachmentRequiredTools: _ar,
    ...synced
  } = next;
  void _a;
  void _f;
  void _ft;
  void _tk;
  void _er;
  void _ar;
  return {
    ...synced,
    ...(approved.attachmentTransferVersion !== undefined
      ? { attachmentTransferVersion: approved.attachmentTransferVersion }
      : {}),
    ...(approved.fileExportVersion !== undefined
      ? { fileExportVersion: approved.fileExportVersion }
      : {}),
    ...(approved.exportFileTypes !== undefined
      ? { exportFileTypes: [...approved.exportFileTypes] }
      : {}),
    ...(approved.transportKind !== undefined
      ? { transportKind: approved.transportKind }
      : {}),
    ...(approved.transportExportRequiredTools !== undefined
      ? {
          transportExportRequiredTools: [
            ...approved.transportExportRequiredTools,
          ],
        }
      : {}),
    ...(approved.transportAttachmentRequiredTools !== undefined
      ? {
          transportAttachmentRequiredTools: [
            ...approved.transportAttachmentRequiredTools,
          ],
        }
      : {}),
  };
}

export interface ToolChange {
  tool: string;
  kind: "unchanged" | "format" | "compatible" | "review";
  paths: string[];
  before: string;
  after: string | null;
}

function equal(a: unknown, b: unknown) {
  return (
    JSON.stringify(canonicalToolValue(a)) ===
    JSON.stringify(canonicalToolValue(b))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const docKeywords = new Set(["description", "title", "$comment", "examples"]);
const valueLiteralKeywords = new Set(["enum", "const", "default"]);
const schemaMapKeywords = new Set([
  "properties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "patternProperties",
]);
const complexKeywords = new Set([
  "$ref",
  "$defs",
  "definitions",
  "oneOf",
  "anyOf",
  "allOf",
  "not",
  "if",
  "then",
  "else",
  "dependentRequired",
  "dependentSchemas",
  "patternProperties",
  "propertyNames",
]);
const handledInputKeywords = new Set([
  ...docKeywords,
  "properties",
  "required",
  "items",
  "enum",
]);
const handledOutputKeywords = new Set([
  ...docKeywords,
  "properties",
  "required",
  "items",
]);

function stripDocFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDocFields);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (docKeywords.has(k)) continue;
    if (valueLiteralKeywords.has(k)) {
      out[k] = v;
      continue;
    }
    if (schemaMapKeywords.has(k) && isRecord(v)) {
      out[k] = Object.fromEntries(
        Object.entries(v).map(([pk, pv]) => [pk, stripDocFields(pv)]),
      );
      continue;
    }
    out[k] = stripDocFields(v);
  }
  return out;
}

function isCompatibleInputSchema(a: unknown, b: unknown): boolean {
  if (equal(a, b)) return true;
  if (!isRecord(a) || !isRecord(b)) return false;
  if (equal(stripDocFields(a), stripDocFields(b))) return true;
  // Complex composition/reference keywords cannot be widened safely by recursion.
  for (const key of complexKeywords) {
    if (Object.hasOwn(a, key) || Object.hasOwn(b, key)) return false;
  }
  // All scalar/structural constraints outside properties/required/items/enum/docs must match.
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (handledInputKeywords.has(key)) continue;
    if (!equal(a[key], b[key])) return false;
  }
  // Enum values may only be appended; existing values must remain exact (no trimming).
  if (Object.hasOwn(a, "enum") || Object.hasOwn(b, "enum")) {
    if (!Array.isArray(a.enum) || !Array.isArray(b.enum)) return false;
    const nextEnum = b.enum;
    if (!a.enum.every((item) => nextEnum.some((cand) => equal(item, cand))))
      return false;
  }
  // Array item schemas are checked recursively.
  if (Object.hasOwn(a, "items") || Object.hasOwn(b, "items")) {
    if (!isRecord(a.items) || !isRecord(b.items)) return false;
    if (!isCompatibleInputSchema(a.items, b.items)) return false;
  }
  // Object schemas: closed objects may add optional properties or relax required;
  // existing properties must remain present and compatible.
  if (
    Object.hasOwn(a, "properties") ||
    Object.hasOwn(b, "properties") ||
    Object.hasOwn(a, "required") ||
    Object.hasOwn(b, "required")
  ) {
    if (a.type !== "object" || b.type !== "object") return false;
    if (a.additionalProperties !== false || b.additionalProperties !== false)
      return false;
    const oldReq = Array.isArray(a.required)
      ? a.required.filter((x): x is string => typeof x === "string")
      : [];
    const newReq = Array.isArray(b.required)
      ? b.required.filter((x): x is string => typeof x === "string")
      : [];
    const oldReqSet = new Set(oldReq);
    // Never allow adding new required parameters.
    if (newReq.some((k) => !oldReqSet.has(k))) return false;
    const ap = isRecord(a.properties) ? a.properties : {};
    const bp = isRecord(b.properties) ? b.properties : {};
    for (const [propKey, oldProp] of Object.entries(ap)) {
      if (!Object.hasOwn(bp, propKey)) return false;
      if (!isCompatibleInputSchema(oldProp, bp[propKey])) return false;
    }
    const newReqSet = new Set(newReq);
    for (const propKey of Object.keys(bp)) {
      if (!Object.hasOwn(ap, propKey) && newReqSet.has(propKey)) return false;
    }
  }
  return true;
}

function isCompatibleOutputSchema(a: unknown, b: unknown): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if (equal(a, b)) return true;
  if (!isRecord(a) || !isRecord(b)) return false;
  if (equal(stripDocFields(a), stripDocFields(b))) return true;
  for (const key of complexKeywords) {
    if (Object.hasOwn(a, key) || Object.hasOwn(b, key)) return false;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (handledOutputKeywords.has(key)) continue;
    if (!equal(a[key], b[key])) return false;
  }
  if (a.type === "array" && b.type === "array") {
    if (!Object.hasOwn(a, "items") && !Object.hasOwn(b, "items")) return true;
    if (!isRecord(a.items) || !isRecord(b.items)) return false;
    return isCompatibleOutputSchema(a.items, b.items);
  }
  if (a.type !== "object" || b.type !== "object") return false;
  if (Object.hasOwn(a, "items") || Object.hasOwn(b, "items")) return false;
  const oldReq = Array.isArray(a.required)
    ? a.required.filter((x): x is string => typeof x === "string")
    : [];
  const newReq = Array.isArray(b.required)
    ? b.required.filter((x): x is string => typeof x === "string")
    : [];
  const newReqSet = new Set(newReq);
  // Existing required output fields must remain required and compatible.
  if (oldReq.some((k) => !newReqSet.has(k))) return false;
  const ap = isRecord(a.properties) ? a.properties : {};
  const bp = isRecord(b.properties) ? b.properties : {};
  for (const reqKey of oldReq) {
    if (!Object.hasOwn(bp, reqKey)) return false;
  }
  // Surviving output properties must remain compatible; optional properties
  // may be added or removed without breaking consumers.
  for (const [propKey, oldProp] of Object.entries(ap)) {
    if (!Object.hasOwn(bp, propKey)) continue;
    if (!isCompatibleOutputSchema(oldProp, bp[propKey])) return false;
  }
  return true;
}

function paths(a: unknown, b: unknown, path = ""): string[] {
  if (equal(a, b)) return [];
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const x = a as Record<string, unknown>,
      y = b as Record<string, unknown>;
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((key) =>
      paths(
        x[key],
        y[key],
        `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
      ),
    );
  }
  return [path || "/"];
}

export function compareTools(
  old: ApprovedTool,
  next?: ApprovedTool,
): ToolChange {
  const result: ToolChange = {
    tool: `${old.server}/${old.definition.name}`,
    kind: "review",
    paths: next
      ? paths(contract(old), contract(next))
          .slice(0, 30)
          .map((p) => p.slice(0, 300))
      : ["/removed"],
    before: toolContractHash(old),
    after: next ? toolContractHash(next) : null,
  };
  if (!next) return result;
  if (result.before === result.after) {
    result.kind = old.hash === next.hash ? "unchanged" : "format";
    if (result.kind === "format") result.paths = ["/format"];
    return result;
  }
  if (old.riskTier === undefined && next.riskTier !== undefined) {
    const { riskTier: _omittedRiskTier, ...withoutRiskTier } = next;
    void _omittedRiskTier;
    if (toolContractHash(withoutRiskTier) === result.before) {
      result.kind = "format";
      result.paths = ["/riskTier"];
      return result;
    }
  }
  if (
    old.server !== next.server ||
    old.definition.name !== next.definition.name ||
    (old.ordering ?? null) !== (next.ordering ?? null) ||
    isRiskUpgrade(old.riskTier, next.riskTier) ||
    (old.transportWorkspacePrefix ?? null) !==
      (next.transportWorkspacePrefix ?? null) ||
    !equal(old.attachmentMimeTypes ?? null, next.attachmentMimeTypes ?? null)
  )
    return result;
  if (
    isCompatibleInputSchema(
      old.definition.parameters,
      next.definition.parameters,
    ) &&
    isCompatibleOutputSchema(old.outputSchema, next.outputSchema)
  )
    result.kind = "compatible";
  return result;
}

export interface ToolSyncRecord {
  checkedAt: string;
  source: "scheduled" | "call";
  status: "unchanged" | "updated" | "review" | "failed";
  changes: ToolChange[];
  errorCode?: string;
}
