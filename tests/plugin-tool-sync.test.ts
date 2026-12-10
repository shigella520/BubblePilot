import { describe, it, expect } from "vitest";
import {
  compareTools,
  mergeSyncedTool,
  toolContractHash,
} from "../modules/plugins/plugin-tool-sync.js";
import type { ApprovedTool } from "../modules/plugins/plugin-types.js";
const tool = (): ApprovedTool => ({
  server: "fixture",
  hash: "old",
  definition: {
    name: "lookup",
    description: "\nRead fictional public data.\n",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
  },
});
describe("approved tool compatibility", () => {
  it("keeps ordinary approval stable when binary transport versions appear and never smuggles them", () => {
    const previous = tool();
    previous.definition.name = "prepare_sandbox";
    const upgraded: ApprovedTool = {
      ...previous,
      attachmentTransferVersion: 1,
      fileExportVersion: 1,
      transportKind: "sandbox",
      exportFileTypes: ["png", "pdf"],
      transportExportRequiredTools: ["prepare_sandbox", "run_command"],
      transportAttachmentRequiredTools: [
        "prepare_sandbox",
        "run_command",
        "read_file",
        "write_file",
      ],
    };
    expect(compareTools(previous, upgraded).kind).toBe("unchanged");
    expect(compareTools(upgraded, previous).kind).toBe("unchanged");

    const compatibleNext: ApprovedTool = {
      ...upgraded,
      hash: "new-hash",
      definition: {
        ...previous.definition,
        description: "Prepare an isolated fictional sandbox.",
      },
    };
    const merged = mergeSyncedTool(previous, compatibleNext);
    expect(merged.definition.description).toBe(
      "Prepare an isolated fictional sandbox.",
    );
    expect(merged.attachmentTransferVersion).toBeUndefined();
    expect(merged.fileExportVersion).toBeUndefined();
    expect(merged.transportKind).toBeUndefined();
    expect(merged.exportFileTypes).toBeUndefined();

    const approvedWithAttachment: ApprovedTool = {
      ...previous,
      attachmentTransferVersion: 1,
      transportKind: "sandbox",
      transportAttachmentRequiredTools: ["prepare_sandbox", "run_command"],
    };
    const mergedKeepingExisting = mergeSyncedTool(
      approvedWithAttachment,
      compatibleNext,
    );
    expect(mergedKeepingExisting.attachmentTransferVersion).toBe(1);
    expect(mergedKeepingExisting.transportKind).toBe("sandbox");
    expect(mergedKeepingExisting.transportAttachmentRequiredTools).toEqual([
      "prepare_sandbox",
      "run_command",
    ]);
    expect(mergedKeepingExisting.fileExportVersion).toBeUndefined();
    expect(mergedKeepingExisting.exportFileTypes).toBeUndefined();
  });
  it("accepts legacy hashes, description edge whitespace and object key order", () => {
    const a = tool(),
      b = tool();
    b.hash = "new";
    b.definition.description = b.definition.description.trim();
    b.definition.parameters = {
      additionalProperties: false,
      required: ["query"],
      properties: { query: { type: "string" } },
      type: "object",
    };
    expect(toolContractHash(a)).toBe(toolContractHash(b));
    expect(compareTools(a, b).kind).toBe("format");
  });
  it("allows compatible input evolution: nested optional fields, relaxed required, append-only enums and docs", () => {
    const a = tool(),
      b = tool();
    a.definition.parameters = {
      type: "object",
      properties: {
        query: { type: "string", description: "Search term" },
        formats: {
          type: "array",
          items: { type: "string", enum: ["markdown", "html"] },
        },
        options: {
          type: "object",
          properties: {
            timeout: { type: "integer", description: "Timeout in ms" },
          },
          required: ["timeout"],
          additionalProperties: false,
        },
      },
      required: ["query"],
      additionalProperties: false,
    };
    b.definition.description = "Read fictional public search results.";
    b.definition.parameters = {
      type: "object",
      properties: {
        query: { type: "string", description: "Updated search term docs" },
        limit: { type: "integer", minimum: 1 },
        formats: {
          type: "array",
          items: {
            type: "string",
            enum: ["markdown", "html", "branding"],
          },
        },
        options: {
          type: "object",
          properties: {
            timeout: { type: "integer", description: "Updated timeout docs" },
            proxy: { type: "string" },
          },
          additionalProperties: false,
        },
      },
      required: ["query"],
      additionalProperties: false,
    };
    expect(compareTools(a, b)).toMatchObject({
      kind: "compatible",
    });
  });
  it("allows optional outputSchema property additions/removals while protecting required and surviving output types", () => {
    const a = tool(),
      b = tool();
    a.outputSchema = {
      type: "object",
      properties: {
        web: {
          type: "array",
          items: {
            type: "object",
            properties: { url: { type: "string" } },
            required: ["url"],
          },
        },
        answer: { type: "string", description: "Optional summary" },
      },
      required: ["web"],
    };
    b.outputSchema = {
      type: "object",
      properties: {
        web: {
          type: "array",
          items: {
            type: "object",
            properties: {
              url: { type: "string", description: "Canonical URL" },
              snippet: { type: "string" },
            },
            required: ["url"],
          },
        },
        news: { type: "array", items: { type: "object" } },
      },
      required: ["web"],
    };
    expect(compareTools(a, b).kind).toBe("compatible");

    // Removing a required output field must require review.
    const removedRequired = structuredClone(a);
    removedRequired.outputSchema = {
      type: "object",
      properties: { answer: { type: "string" } },
    };
    expect(compareTools(a, removedRequired).kind).toBe("review");

    // Breaking the type of a surviving optional output field must require review.
    const brokenOptional = structuredClone(a);
    (
      brokenOptional.outputSchema!.properties as Record<string, unknown>
    ).answer = { type: "number" };
    expect(compareTools(a, brokenOptional).kind).toBe("review");
  });
  it("protects literal properties named description/title and literal defaults during doc stripping", () => {
    const a = tool(),
      b = tool();
    a.definition.parameters = {
      type: "object",
      properties: {
        title: { type: "string", default: { title: "v1" } },
      },
      additionalProperties: false,
    };
    b.definition.parameters = {
      type: "object",
      properties: {
        title: { type: "string", default: { title: "v2" } },
      },
      additionalProperties: false,
    };
    expect(compareTools(a, b).kind).toBe("review");
  });
  it.each([
    "required",
    "removed",
    "type",
    "outputAdded",
    "outputRemoved",
    "complex",
    "server",
    "open",
    "ordering",
    "workspacePrefix",
    "mimeTypes",
    "enumShrunk",
  ])("requires review for %s", (kind) => {
    const a = tool(),
      b = tool();
    switch (kind) {
      case "required":
        (b.definition.parameters as Record<string, unknown>).required = [
          "query",
          "limit",
        ];
        break;
      case "removed":
        (b.definition.parameters as Record<string, unknown>).properties = {};
        break;
      case "type":
        (b.definition.parameters as Record<string, unknown>).properties = {
          query: { type: "number" },
        };
        break;
      case "outputAdded":
        b.outputSchema = { type: "string" };
        break;
      case "outputRemoved":
        a.outputSchema = { type: "object", properties: {} };
        break;
      case "complex":
        (b.definition.parameters as Record<string, unknown>).allOf = [];
        break;
      case "server":
        b.server = "other";
        break;
      case "open":
        (
          a.definition.parameters as Record<string, unknown>
        ).additionalProperties = true;
        (
          b.definition.parameters as Record<string, unknown>
        ).additionalProperties = true;
        (b.definition.parameters.properties as Record<string, unknown>).limit =
          { type: "integer" };
        break;
      case "ordering":
        b.ordering = "chat";
        break;
      case "workspacePrefix":
        b.transportWorkspacePrefix = "/workspace/other/";
        break;
      case "mimeTypes":
        b.attachmentMimeTypes = ["image/png"];
        break;
      case "enumShrunk":
        (a.definition.parameters as Record<string, unknown>).properties = {
          query: { type: "string", enum: ["a", "b"] },
        };
        (b.definition.parameters as Record<string, unknown>).properties = {
          query: { type: "string", enum: ["a"] },
        };
        break;
    }
    expect(compareTools(a, b).kind).toBe("review");
  });
  it("does not normalize enum values, array order or user string contents", () => {
    const a = tool(),
      b = tool();
    (a.definition.parameters as Record<string, unknown>).properties = {
      query: { enum: [" x", "y"] },
    };
    (b.definition.parameters as Record<string, unknown>).properties = {
      query: { enum: ["x", "y"] },
    };
    expect(compareTools(a, b).kind).toBe("review");
    expect(compareTools(a).paths).toEqual(["/removed"]);
  });
});
