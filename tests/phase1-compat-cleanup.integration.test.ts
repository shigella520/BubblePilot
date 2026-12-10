import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";

import { Client } from "pg";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { PostgresAiRepository } from "../modules/ai/postgres-ai-repository.js";
import { validateReplyFile } from "../modules/generated-images/file-validation.js";
import { parseWorkflowDefinition } from "../modules/workflow/workflow-definition.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe("Phase 1 compatibility cleanup invariants", () => {
  it("requires an explicit encryption key for PostgresAiRepository", () => {
    expect(
      () =>
        new PostgresAiRepository("postgresql://localhost:5432/fictional", ""),
    ).toThrow(/settingsEncryptionKey/);
  });

  it("classifies JPEG validation failures accurately instead of generic FILE_TYPE_MISMATCH", async () => {
    const pngBytes = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();

    await expect(
      validateReplyFile(
        pngBytes,
        "/workspace/wrong.jpg",
        ["jpeg"],
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "FILE_TYPE_MISMATCH" });

    await expect(
      validateReplyFile(
        Buffer.from("not-a-valid-image"),
        "/workspace/corrupt.jpg",
        ["jpeg"],
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "IMAGE_INVALID" });
  });

  describe.runIf(testDatabaseUrl !== undefined)(
    "migration 0090 legacy workflow normalization",
    () => {
      it("deterministically rewrites legacy maxOutputCharacters, webSearch required, outputVariable, and mustache keys", async () => {
        const databaseName = `bp_m0090_${randomUUID().replaceAll("-", "")}_test`;
        const admin = new Client({ connectionString: testDatabaseUrl });
        await admin.connect();
        await admin.query(`CREATE DATABASE "${databaseName}"`);
        const url = new URL(testDatabaseUrl!);
        url.pathname = `/${databaseName}`;
        const db = new Client({ connectionString: url.href });
        await db.connect();
        try {
          const migrations = (
            await readdir(new URL("../migrations/", import.meta.url))
          )
            .filter((name) => name.endsWith(".sql"))
            .sort();
          const before0090 = migrations.filter(
            (name) => name < "0090_unify_workflow_templates_and_policy.sql",
          );
          for (const file of before0090) {
            await db.query(
              await readFile(
                new URL(`../migrations/${file}`, import.meta.url),
                "utf8",
              ),
            );
          }

          const workflowId = randomUUID();
          const versionId = randomUUID();
          const routeId = randomUUID();
          const legacyDefinition = {
            schemaVersion: "1",
            name: "Legacy fictional workflow",
            startNodeId: "ai-main",
            maxSteps: 16,
            nodes: [
              {
                id: "ai-main",
                type: "ai-chat",
                version: 1,
                config: {
                  providerRouteId: routeId,
                  systemPrompt: "Sender: {{message.senderId}}",
                  promptTemplate: "Msg: {{ message.text }} ({{event.type}})",
                  includeLoadedContext: true,
                  maxOutputCharacters: 3000,
                  webSearch: "required",
                  outputVariable: "customAnswer",
                },
                onSuccess: "reply-1",
              },
              {
                id: "reply-1",
                type: "reply",
                version: 1,
                config: { text: "Reply: {{ variables.customAnswer }}" },
                inputs: {
                  text: {
                    kind: "path",
                    path: "context.variables.customAnswer",
                  },
                },
                onSuccess: "done",
              },
              {
                id: "done",
                type: "end",
                version: 1,
                config: { result: "succeeded" },
              },
            ],
          };
          await db.query(
            `INSERT INTO workflows (id, name, status) VALUES ($1, 'Legacy', 'inactive')`,
            [workflowId],
          );
          await db.query(
            `INSERT INTO workflow_versions (id, workflow_id, version, status, definition) VALUES ($1, $2, 1, 'draft', $3::jsonb)`,
            [versionId, workflowId, JSON.stringify(legacyDefinition)],
          );

          await db.query(
            await readFile(
              new URL(
                "../migrations/0090_unify_workflow_templates_and_policy.sql",
                import.meta.url,
              ),
              "utf8",
            ),
          );

          const row = (
            await db.query<{ definition: unknown }>(
              "SELECT definition FROM workflow_versions WHERE id = $1",
              [versionId],
            )
          ).rows[0]!;
          const parsed = parseWorkflowDefinition(row.definition);
          const ai = parsed.nodes.find((n) => n.id === "ai-main");
          const reply = parsed.nodes.find((n) => n.id === "reply-1");
          expect(ai?.type).toBe("ai-chat");
          if (ai?.type === "ai-chat") {
            expect(ai.config.targetOutputCharacters).toBe(3000);
            expect(ai.config.maxOutputTokens).toBe(1024);
            expect(ai.config.webSearch).toBe("auto");
            expect(ai.config.systemPrompt).toBe(
              "Sender: {{context.event.message.senderId}}",
            );
            expect(ai.config.promptTemplate).toBe(
              "Msg: {{context.event.message.text}} ({{context.event.type}})",
            );
            expect(ai.config).not.toHaveProperty("maxOutputCharacters");
            expect(ai.config).not.toHaveProperty("outputVariable");
          }
          expect(reply?.type).toBe("reply");
          if (reply?.type === "reply") {
            expect(reply.config.text).toBe(
              "Reply: {{context.outputs.ai-main.text}}",
            );
            expect(reply.inputs?.text).toEqual({
              kind: "output",
              blockId: "ai-main",
              port: "text",
            });
          }
        } finally {
          await db.end();
          await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
          await admin.end();
        }
      }, 30_000);
    },
  );
});
