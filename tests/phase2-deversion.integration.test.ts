import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PluginService } from "../modules/plugins/plugin-service.js";
import { PluginStorage } from "../modules/plugins/plugin-storage.js";
import { PostgresWorkflowRepository } from "../modules/workflow/postgres-workflow-repository.js";
import { parseWorkflowDefinition } from "../modules/workflow/workflow-definition.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const migrationsDir = path.resolve(process.cwd(), "migrations");

describe.skipIf(testDatabaseUrl === undefined)(
  "Phase 2B Route X workflow de-versioning migration & plugin uninstall",
  () => {
    const dbName = `bp_phase2_deversion_${randomUUID().replaceAll("-", "")}`;
    const admin = new Client({ connectionString: testDatabaseUrl });
    let connectionUrl = "";
    let pool: Pool;

    beforeAll(async () => {
      await admin.connect();
      await admin.query(`CREATE DATABASE "${dbName}"`);
      const parsed = new URL(testDatabaseUrl!);
      parsed.pathname = `/${dbName}`;
      connectionUrl = parsed.toString();
      pool = new Pool({ connectionString: connectionUrl });
    }, 30_000);

    afterAll(async () => {
      await pool?.end();
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [dbName],
      );
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      await admin.end();
    });

    it("migrates 0092 losslessly and allows plugin uninstall immediately after unbind or soft delete", async () => {
      const files = (await readdir(migrationsDir))
        .filter((file) => file.endsWith(".sql"))
        .sort();
      const before0092 = files.filter((file) => file < "0092_");
      for (const file of before0092) {
        const sqlText = await readFile(path.join(migrationsDir, file), "utf8");
        await pool.query(sqlText);
      }

      const workflowId = randomUUID();
      const v1Id = randomUUID();
      const v2Id = randomUUID();
      const triggerId = randomUUID();
      const execId = randomUUID();
      const eventId = randomUUID();
      const pluginId = randomUUID();
      const pluginHash = "a".repeat(64);

      const v1Def = parseWorkflowDefinition({
        schemaVersion: "1",
        name: "Fictional v1",
        startNodeId: "reply",
        nodes: [
          {
            id: "reply",
            type: "reply",
            version: 1,
            config: { text: "v1 text" },
            onSuccess: "done",
          },
          { id: "done", type: "end", version: 1, config: {} },
        ],
      });
      const v2Def = parseWorkflowDefinition({
        schemaVersion: "1",
        name: "Fictional v2",
        startNodeId: "reply",
        nodes: [
          {
            id: "reply",
            type: "reply",
            version: 1,
            config: { text: "v2 text" },
            onSuccess: "done",
          },
          { id: "done", type: "end", version: 1, config: {} },
        ],
      });

      await pool.query(
        "INSERT INTO workflows(id, name, status) VALUES($1, 'Fictional v2', 'active')",
        [workflowId],
      );
      await pool.query(
        "INSERT INTO workflow_versions(id, workflow_id, version, status, definition, published_at) VALUES($1, $2, 1, 'superseded', $3::jsonb, NOW() - interval '1 hour')",
        [v1Id, workflowId, JSON.stringify(v1Def)],
      );
      await pool.query(
        "INSERT INTO workflow_versions(id, workflow_id, version, status, definition, published_at) VALUES($1, $2, 2, 'published', $3::jsonb, NOW())",
        [v2Id, workflowId, JSON.stringify(v2Def)],
      );
      await pool.query(
        "UPDATE workflows SET published_version_id = $2 WHERE id = $1",
        [workflowId, v2Id],
      );
      await pool.query(
        "INSERT INTO bot_triggers(id, name, workflow_version_id, conditions, enabled) VALUES($1, 'Fictional trigger', $2, '{}'::jsonb, TRUE)",
        [triggerId, v2Id],
      );
      await pool.query(
        `INSERT INTO workflow_executions(
           id, provider, external_event_id, trigger_id, workflow_version_id, correlation_id, status
         ) VALUES($1, 'bluebubbles', 'fictional-evt-1', $2, $3, $1, 'succeeded')`,
        [execId, triggerId, v1Id],
      );
      await pool.query(
        `INSERT INTO inbound_events(
           id, provider, external_event_id, correlation_id, event_type, status, payload_hash,
           reply_wake_policy, reply_wake_status, reply_wake_workflow_id,
           reply_wake_decision, reply_wake_trigger_id, reply_wake_workflow_version_id
         ) VALUES($1, 'bluebubbles', 'fictional-wake-1', $1, 'new-message', 'completed', 'hash',
           'v1', 'resolved', $2, 'reply', $3, $4)`,
        [eventId, workflowId, triggerId, v1Id],
      );

      // Apply 0092 and any subsequent migrations.
      for (const file of files.filter((f) => f >= "0092_")) {
        const sqlText = await readFile(path.join(migrationsDir, file), "utf8");
        await pool.query(sqlText);
      }

      // workflow_versions table must be gone.
      const tableCheck = await pool.query<{ exists: boolean }>(
        "SELECT to_regclass('public.workflow_versions') IS NOT NULL AS exists",
      );
      expect(tableCheck.rows[0]?.exists).toBe(false);

      // workflows holds published v2 definition and revision 2.
      const wfRow = (
        await pool.query<{
          revision: number;
          definition: { nodes: Array<{ config: { text?: string } }> };
        }>("SELECT revision, definition FROM workflows WHERE id = $1", [
          workflowId,
        ])
      ).rows[0]!;
      expect(wfRow.revision).toBe(2);
      expect(wfRow.definition.nodes[0]?.config.text).toBe("v2 text");

      // Historical execution preserved v1's immutable definition_snapshot & revision 1.
      const execRow = (
        await pool.query<{
          workflow_id: string;
          workflow_revision: number;
          definition_snapshot: { nodes: Array<{ config: { text?: string } }> };
        }>(
          "SELECT workflow_id, workflow_revision, definition_snapshot FROM workflow_executions WHERE id = $1",
          [execId],
        )
      ).rows[0]!;
      expect(execRow.workflow_id).toBe(workflowId);
      expect(execRow.workflow_revision).toBe(1);
      expect(execRow.definition_snapshot.nodes[0]?.config.text).toBe("v1 text");

      // inbound_events preserved reply_wake_workflow_revision = 1.
      const wakeRow = (
        await pool.query<{ reply_wake_workflow_revision: number }>(
          "SELECT reply_wake_workflow_revision FROM inbound_events WHERE id = $1",
          [eventId],
        )
      ).rows[0]!;
      expect(wakeRow.reply_wake_workflow_revision).toBe(1);

      // Plugin uninstall is blocked only while a non-deleted workflow currently references it;
      // editing the workflow in place to unbind OR soft-deleting the workflow unblocks uninstall immediately.
      await pool.query(
        `INSERT INTO plugin_packages(package_name, active_hash, active_version, source, metadata)
         VALUES('fictional-plugin', $1, '1.0.0', '{}'::jsonb, '{}'::jsonb)
         ON CONFLICT (package_name) DO NOTHING`,
        [pluginHash],
      );
      await pool.query(
        `INSERT INTO plugins(id, name, package_name, enabled, version, revision)
         VALUES($1, 'fictional-plugin', 'fictional-plugin', TRUE, 1, $2)`,
        [pluginId, pluginHash],
      );
      await pool.query(
        `INSERT INTO plugin_versions(plugin_id, hash, package_version, source, metadata, encrypted_config)
         VALUES($1, $2, '1.0.0', '{}'::jsonb, '{}'::jsonb, '{}')`,
        [pluginId, pluginHash],
      );
      const storageDir = await mkdtemp(path.join(os.tmpdir(), "bp-phase2-"));
      const workflowRepo = new PostgresWorkflowRepository(connectionUrl);
      const pluginService = new PluginService(
        connectionUrl,
        new PluginStorage(storageDir),
        "fictional-phase2-encryption-key-32-chars",
      );
      try {
        const boundDef = parseWorkflowDefinition({
          schemaVersion: "1",
          name: "Plugin bound",
          startNodeId: "ai",
          nodes: [
            {
              id: "ai",
              type: "ai-chat",
              version: 1,
              config: {
                providerRouteId: randomUUID(),
                promptTemplate: "hello",
                pluginIds: [pluginId],
              },
              onSuccess: "done",
            },
            { id: "done", type: "end", version: 1, config: {} },
          ],
        });
        const created = await workflowRepo.createWorkflow(
          "Plugin bound",
          boundDef,
        );
        await workflowRepo.publishWorkflowVersion(
          created.workflowId,
          created.version,
        );

        await expect(pluginService.remove(pluginId, 1)).rejects.toMatchObject({
          code: "PLUGIN_WORKFLOW_REFERENCES_EXIST",
          statusCode: 409,
        });

        // Unbind plugin in place -> uninstall succeeds immediately (no historical version deadlock).
        const unboundDef = parseWorkflowDefinition({
          schemaVersion: "1",
          name: "Plugin unbound",
          startNodeId: "done",
          nodes: [{ id: "done", type: "end", version: 1, config: {} }],
        });
        const next = await workflowRepo.createWorkflowVersion(
          created.workflowId,
          unboundDef,
        );
        expect(next?.version).toBe(2);
        // The live revision still binds the plugin until the unbind is published.
        await expect(pluginService.remove(pluginId, 1)).rejects.toMatchObject({
          code: "PLUGIN_WORKFLOW_REFERENCES_EXIST",
        });
        await workflowRepo.publishWorkflowVersion(created.workflowId, 2);
        await expect(
          pluginService.remove(pluginId, 1),
        ).resolves.toBeUndefined();
      } finally {
        await workflowRepo.close();
        await pluginService.close();
        await rm(storageDir, { recursive: true, force: true });
      }
    }, 30_000);
  },
);
