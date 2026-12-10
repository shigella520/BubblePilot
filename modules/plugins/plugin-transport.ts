import {
  replyFileTypes,
  type ReplyFileType,
} from "../generated-images/index.js";
import type { ApprovedTool } from "./plugin-types.js";

/**
 * Binary transport capabilities (attachment import, file export) are declared
 * by an MCP server under `experimental` and bound to one approved "anchor"
 * tool. The anchor carries the approval, opens the MCP session used for
 * tickets, and is re-checked before every transfer.
 *
 * Servers must declare explicit `kind`, `anchorTool`, `workspacePrefix`,
 * `requiredTools`, and `fileTypes`/`mimeTypes` metadata. Missing or malformed
 * declarations fail closed.
 */
export const sandboxWorkspacePrefix = "/workspace/";
export const generatorMimeTypes = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;
export type GeneratorMimeType = (typeof generatorMimeTypes)[number];
export type TransportKind = "sandbox" | "generator";

export interface TransportCapability {
  version: 1;
  kind: TransportKind;
  anchorTool: string;
  workspacePrefix: string;
  requiredTools: string[];
  mimeTypes?: GeneratorMimeType[];
  fileTypes?: ReplyFileType[];
}

const toolName = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;
const generatorPrefix = /^\/workspace\/[a-z0-9][a-z0-9-]{0,31}\/$/u;

function parseRequiredTools(raw: unknown, anchorTool: string): string[] | null {
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > 10 ||
    !raw.every((name) => typeof name === "string" && toolName.test(name))
  )
    return null;
  const unique = new Set(raw as string[]);
  if (unique.size !== raw.length || !unique.has(anchorTool)) return null;
  return [...unique];
}

function parseFileTypes(
  raw: unknown,
  required: boolean,
): ReplyFileType[] | null | undefined {
  if (!required) return raw === undefined ? undefined : null;
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > replyFileTypes.length ||
    new Set(raw).size !== raw.length ||
    !raw.every((item) => (replyFileTypes as readonly unknown[]).includes(item))
  )
    return null;
  return raw as ReplyFileType[];
}

/** Returns null for absent, unsupported or malformed declarations (fail closed). */
export function parseTransportCapability(
  value: unknown,
  options: { mimeTypes?: boolean; fileTypes?: boolean } = {},
): TransportCapability | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1) return null;
  if (v.kind !== "sandbox" && v.kind !== "generator") return null;
  if (typeof v.anchorTool !== "string" || !toolName.test(v.anchorTool))
    return null;

  const requiredTools = parseRequiredTools(v.requiredTools, v.anchorTool);
  if (!requiredTools) return null;
  const fileTypes = parseFileTypes(v.fileTypes, options.fileTypes === true);
  if (fileTypes === null) return null;

  if (v.kind === "sandbox") {
    if (
      v.workspacePrefix !== sandboxWorkspacePrefix ||
      v.mimeTypes !== undefined
    )
      return null;
    return {
      version: 1,
      kind: "sandbox",
      anchorTool: v.anchorTool,
      workspacePrefix: sandboxWorkspacePrefix,
      requiredTools,
      ...(fileTypes ? { fileTypes } : {}),
    };
  }

  // Generator target: dedicated /workspace/<name>/ prefix.
  if (
    typeof v.workspacePrefix !== "string" ||
    !generatorPrefix.test(v.workspacePrefix)
  )
    return null;
  let mimeTypes: GeneratorMimeType[] | undefined;
  if (options.mimeTypes) {
    if (
      !Array.isArray(v.mimeTypes) ||
      v.mimeTypes.length === 0 ||
      v.mimeTypes.length > generatorMimeTypes.length ||
      new Set(v.mimeTypes).size !== v.mimeTypes.length ||
      !v.mimeTypes.every((m) =>
        (generatorMimeTypes as readonly unknown[]).includes(m),
      )
    )
      return null;
    mimeTypes = v.mimeTypes as GeneratorMimeType[];
  } else if (v.mimeTypes !== undefined) return null;
  return {
    version: 1,
    kind: "generator",
    anchorTool: v.anchorTool,
    workspacePrefix: v.workspacePrefix,
    requiredTools,
    ...(mimeTypes ? { mimeTypes } : {}),
    ...(fileTypes ? { fileTypes } : {}),
  };
}

export function transportKind(anchor: ApprovedTool): TransportKind | null {
  if (
    anchor.transportKind === "sandbox" ||
    anchor.transportKind === "generator"
  )
    return anchor.transportKind;
  return null;
}

export function transportWorkspacePrefix(anchor: ApprovedTool): string {
  return anchor.transportWorkspacePrefix ?? sandboxWorkspacePrefix;
}

/** Tools that must be approved (and unchanged) for a transport target. */
export function requiredTransportTools(
  anchor: ApprovedTool,
  purpose: "export" | "attachment",
): string[] {
  const declared =
    purpose === "export"
      ? anchor.transportExportRequiredTools
      : anchor.transportAttachmentRequiredTools;
  return declared && declared.length > 0 ? [...declared] : [];
}

export { routeWorkspacePath } from "../shared/workspace-path.js";
