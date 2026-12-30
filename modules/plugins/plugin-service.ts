import { chatDisplayNameSql } from "../archive/index.js";
import type { ToolSyncRecord } from "./plugin-tool-sync.js";
import {
  PluginToolSynchronizer,
  type ToolObservation,
} from "./plugin-tool-synchronizer.js";
import type { AttachmentHandling } from "../attachments/index.js";
import {
  attachmentTargets,
  assertAttachmentBinding,
  findAttachmentTarget,
} from "./plugin-attachments.js";
import { requiredTransportTools } from "./plugin-transport.js";
import { toolContractHash } from "./plugin-tool-sync.js";
import { ApplicationError } from "../shared/errors.js";
import { pluginCatalogueUsage } from "./plugin-catalogue.js";
import type { TrustedHostsProvider } from "../shared/network-settings.js";
import { pluginImportErrorCode } from "./plugin-import-error.js";
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { Pool } from "pg";
import { createKysely, type Database } from "../shared/kysely.js";
import { SettingsCipher } from "../shared/settings-cipher.js";
import type { PluginStorage } from "./plugin-storage.js";
import { importGit, unpackZip } from "./plugin-storage.js";
import { packageDirectories, parsePluginPackage } from "./plugin-package.js";
import { PluginMcp } from "./plugin-mcp.js";
import {
  resolveScopeAuthorizations,
  type PluginAuthorizationChatScope,
  type PluginAuthorizationChatType,
  type PluginAuthorizationRule,
  type PluginAuthorizationUpsertInput,
} from "./plugin-authorization.js";
import {
  pluginError,
  pluginLimits,
  type PluginPackage,
  type PluginConfiguration,
  type InstalledPlugin,
  type Connection,
  type ApprovedTool,
  type ToolRiskTier,
} from "./plugin-types.js";
interface PluginListRow {
  id: string;
  name: string;
  enabled: boolean;
  version: number;
  revision: string;
  created_at: Date;
  updated_at: Date;
  package_version: string;
  source: Record<string, unknown>;
  metadata: {
    description: string;
    skills: number;
    servers: number;
    toolSyncLastCheck?: string;
    toolSyncHistory?: ToolSyncRecord[];
  };
  pending_review: string[] | null;
  encrypted_config: string;
  active_workflow_count: number;
}
export class PluginService {
  readonly pool: Pool;
  private readonly db: Kysely<Database>;
  private readonly jobs = new Set<Promise<void>>();
  readonly cipher: SettingsCipher;
  private cleanupTimer: ReturnType<typeof setInterval> | undefined;
  constructor(
    databaseUrl: string,
    readonly storage: PluginStorage,
    key: string,
    readonly trustedHosts: TrustedHostsProvider = () => Promise.resolve([]),
  ) {
    this.pool = new Pool({ connectionString: databaseUrl });
    this.db = createKysely(this.pool);
    this.cipher = new SettingsCipher(key);
  }
  private syncTimer: ReturnType<typeof setInterval> | undefined;
  private syncJob: Promise<void> | undefined;
  async syncTools(
    id: string,
    source: "scheduled" | "call",
    observation?: ToolObservation,
  ) {
    return new PluginToolSynchronizer(this).check(id, source, observation);
  }
  async syncDueTools() {
    if (this.syncJob) return this.syncJob;
    this.syncJob = (async () => {
      const rows = await this.db
        .selectFrom("plugins as p")
        .innerJoin("plugin_versions as v", (join) =>
          join
            .onRef("v.plugin_id", "=", "p.id")
            .onRef("v.hash", "=", "p.revision"),
        )
        .select("p.id")
        .where("p.enabled", "=", true)
        .where((eb) =>
          eb.or([
            sql<boolean>`v.metadata->>'toolSyncLastCheck' IS NULL`,
            sql<boolean>`(v.metadata->>'toolSyncLastCheck')::timestamptz < now() - interval '1 hour'`,
          ]),
        )
        .execute();
      for (const row of rows)
        await this.syncTools(row.id, "scheduled").catch(() => undefined);
    })();
    try {
      await this.syncJob;
    } finally {
      this.syncJob = undefined;
    }
  }
  async init() {
    await this.storage.init();
    await this.storage.cleanup();
    await this.db
      .updateTable("plugin_imports")
      .set({ state: "failed", error_code: "INTERRUPTED" })
      .where("state", "=", "loading")
      .execute();
    await this.collect();
    this.cleanupTimer = setInterval(() => {
      void this.collect().catch(() => undefined);
    }, 3600000);
    this.cleanupTimer.unref();
    this.syncTimer = setInterval(() => {
      void this.syncDueTools().catch(() => undefined);
    }, 60_000);
    this.syncTimer.unref();
  }
  async collect() {
    const rows = await this.db
      .selectFrom("plugin_versions")
      .select("hash")
      .union(
        this.db
          .selectFrom("plugin_imports")
          .select(sql<string>`package_hash`.as("hash"))
          .where("package_hash", "is not", null)
          .where(sql<boolean>`created_at > now() - interval '24 hours'`),
      )
      .execute();
    await this.storage.collect(new Set(rows.map((r) => r.hash)));
    await this.storage.cleanup();
  }
  async close() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    await this.syncJob;
    await Promise.allSettled([...this.jobs]);
    await this.db.destroy();
  }
  async stage(source: Record<string, unknown>, bytes?: Buffer) {
    if (this.jobs.size >= 4) pluginError("IMPORT_BUSY", 429);
    const id = randomUUID();
    await this.db
      .insertInto("plugin_imports")
      .values({ id, state: "loading", source: JSON.stringify(source) })
      .execute();
    const job = (async () => {
      try {
        const data = bytes
          ? { files: await unpackZip(bytes), sha: null }
          : await importGit(
              this.storage.root,
              String(source.url),
              typeof source.ref === "string" ? source.ref : undefined,
              await this.trustedHosts(),
              typeof source.directory === "string"
                ? source.directory
                : undefined,
            );
        const directories = packageDirectories(data.files);
        if (!directories.length) pluginError("NO_PLUGIN_MANIFEST");
        const pkg: PluginPackage = {
          name: "staging",
          version: "0.0.0",
          description: "staging",
          format: "codex",
          skills: [],
          servers: [],
          files: data.files,
          hash: "",
        };
        const { digest } = await import("./plugin-package.js");
        pkg.hash = digest(
          Object.entries(pkg.files).sort(([a], [b]) => a.localeCompare(b)),
        );
        await this.storage.save(pkg);
        await this.db
          .updateTable("plugin_imports")
          .set({
            state: "staged",
            directories: JSON.stringify(directories),
            package_hash: pkg.hash,
            source: JSON.stringify({
              ...source,
              ...("resolvedSource" in data ? data.resolvedSource : {}),
              sha: data.sha,
            }),
          })
          .where("id", "=", id)
          .execute();
      } catch (error) {
        await this.db
          .updateTable("plugin_imports")
          .set({ state: "failed", error_code: pluginImportErrorCode(error) })
          .where("id", "=", id)
          .execute();
      }
    })();
    this.jobs.add(job);
    void job.finally(() => this.jobs.delete(job)).catch(() => undefined);
    return this.importView(id);
  }
  async importView(id: string) {
    const row = await this.db
      .selectFrom("plugin_imports")
      .select([
        "id",
        "state",
        "source",
        "directories",
        "package_hash",
        "error_code",
        "installed_plugin_id",
      ])
      .where("id", "=", id)
      .executeTakeFirst();
    if (!row) pluginError("IMPORT_NOT_FOUND", 404);
    return row as Record<string, unknown>;
  }
  async inspect(id: string, directory: string) {
    const task = await this.importView(id);
    if (!task?.package_hash) pluginError("IMPORT_NOT_READY", 409);
    const staged = await this.storage.read(task.package_hash as string);
    return parsePluginPackage(staged.files, directory);
  }
  async list() {
    const rows = (await this.db
      .selectFrom("plugins as p")
      .innerJoin("plugin_versions as v", (join) =>
        join
          .onRef("v.plugin_id", "=", "p.id")
          .onRef("v.hash", "=", "p.revision"),
      )
      .select([
        "p.id",
        "p.name",
        "p.enabled",
        "p.version",
        "p.revision",
        "p.created_at",
        "p.updated_at",
        "v.package_version",
        "v.metadata",
        "v.source",
        "v.encrypted_config",
        sql<string[] | null>`v.metadata->'pendingReview'`.as("pending_review"),
        sql<number>`(SELECT count(DISTINCT w.id)::int FROM workflows w
         WHERE w.status='active' AND w.deleted_at IS NULL AND (
           EXISTS (
             SELECT 1 FROM plugin_authorizations pa
             WHERE pa.plugin_id = p.id AND pa.workflow_id = w.id AND pa.enabled = TRUE
           )
           OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(w.definition->'nodes') node
             WHERE node->>'type'='ai-chat'
               AND (node->'config'->'pluginIds') @> jsonb_build_array(p.id::text)
           )
         ))`.as("active_workflow_count"),
      ])
      .orderBy("p.name")
      .execute()) as unknown as PluginListRow[];
    return rows.map((row) => {
      // Only computed counts leave the server; never return decrypted connections
      // or the encrypted configuration in the list response.
      const { encrypted_config, active_workflow_count, ...item } = row;
      const config = JSON.parse(
        this.cipher.decrypt(encrypted_config),
      ) as PluginConfiguration;
      const metadata = item.metadata;
      return {
        ...item,
        summary: {
          toolsEnabled: config.tools.filter(
            (tool) =>
              !config.disabledTools.includes(
                `${tool.server}/${tool.definition.name}`,
              ),
          ).length,
          toolsApproved: config.tools.length,
          skillsEnabled: Math.max(
            0,
            metadata.skills - new Set(config.disabledSkills).size,
          ),
          skillsTotal: metadata.skills,
          servers: metadata.servers,
          activeWorkflows: active_workflow_count,
          autoSyncTools: config.autoSyncTools ?? false,
          lastCheckAt: metadata.toolSyncLastCheck ?? null,
          lastSyncStatus: metadata.toolSyncHistory?.[0]?.status ?? null,
        },
      };
    });
  }
  private async installedByName(name: string): Promise<InstalledPlugin | null> {
    const row = await this.db
      .selectFrom("plugins")
      .select("id")
      .where("name", "=", name)
      .executeTakeFirst();
    return row ? this.get(row.id) : null;
  }
  async get(id: string, revision?: string): Promise<InstalledPlugin> {
    const p = (await this.db
      .selectFrom("plugins as p")
      .innerJoin("plugin_versions as v", (join) =>
        join
          .onRef("v.plugin_id", "=", "p.id")
          .on(sql<boolean>`v.hash = COALESCE(${revision ?? null}, p.revision)`),
      )
      .select([
        "p.id",
        "p.name",
        "p.enabled",
        "p.version",
        "p.revision",
        "v.encrypted_config",
        "v.hash",
        "v.metadata",
      ])
      .where("p.id", "=", id)
      .executeTakeFirst()) as
      | {
          id: string;
          name: string;
          enabled: boolean;
          version: number;
          revision: string;
          hash: string;
          encrypted_config: string;
          metadata: {
            pendingReview?: string[];
            toolSyncHistory?: ToolSyncRecord[];
            toolSyncLastCheck?: string;
          };
        }
      | undefined;
    if (!p) pluginError("NOT_FOUND", 404);
    return {
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      version: p.version,
      revision: p.hash,
      package: parsePluginPackage((await this.storage.read(p.hash)).files, "."),
      pendingReview: p.metadata.pendingReview ?? [],
      toolSyncHistory: p.metadata.toolSyncHistory ?? [],
      toolSyncLastCheck: p.metadata.toolSyncLastCheck ?? null,
      config: JSON.parse(
        this.cipher.decrypt(p.encrypted_config),
      ) as PluginConfiguration,
    };
  }
  async detail(id: string) {
    const p = await this.get(id);
    const versions = await this.db
      .selectFrom("plugin_versions")
      .select(["hash", "package_version", "source", "created_at"])
      .where("plugin_id", "=", id)
      .orderBy("created_at", "desc")
      .execute();
    const references = await this.db
      .selectFrom("workflows")
      .select(["id as workflow_id", "revision as version"])
      .where("deleted_at", "is", null)
      .where(
        sql<boolean>`(definition::text || COALESCE(draft_definition::text, '')) LIKE ${`%${id}%`}`,
      )
      .execute();
    return {
      ...p,
      package: { ...p.package, files: undefined },
      config: {
        ...p.config,
        connections: Object.fromEntries(
          Object.entries(p.config.connections).map(([k, c]) => [
            k,
            { ...c, secret: undefined, secretConfigured: !!c.secret },
          ]),
        ),
      },
      versions: versions as Record<string, unknown>[],
      references,
    };
  }
  async markToolReview(
    id: string,
    revision: string,
    tool: string,
    expectedVersion?: number,
  ) {
    await sql`UPDATE plugin_versions SET metadata=jsonb_set(metadata,'{pendingReview}',
        COALESCE(metadata->'pendingReview','[]'::jsonb) || to_jsonb(${tool}::text))
       WHERE plugin_id=${id} AND hash=${revision} AND NOT COALESCE(metadata->'pendingReview','[]'::jsonb) ? ${tool}
       AND (${expectedVersion ?? null}::integer IS NULL OR EXISTS(SELECT 1 FROM plugins WHERE id=${id} AND version=${expectedVersion ?? null} AND revision=${revision}))`.execute(
      this.db,
    );
  }
  async discover(connections: Record<string, Connection>) {
    const tools: PluginConfiguration["tools"] = [];
    for (const [server, c] of Object.entries(connections)) {
      const client = new PluginMcp(this.trustedHosts);
      try {
        await client.connect(c);
        tools.push(...(await client.discover(server)));
      } finally {
        await client.close();
      }
    }
    return tools;
  }
  async install(
    taskId: string,
    directory: string,
    connections: Record<string, Connection>,
    approved: string[],
    expectedVersion?: number,
  ) {
    const task = await this.importView(taskId);
    if (task?.installed_plugin_id)
      return this.detail(task.installed_plugin_id as string);
    const pkg = await this.inspect(taskId, directory);
    // Upgrading an installed plugin keeps what the administrator already
    // configured: a secret for an unchanged address and auth method, and the
    // skill/tool switches, auto-sync and ordering choices that still apply.
    const previous = await this.installedByName(pkg.name);
    if (previous)
      for (const [name, c] of Object.entries(connections)) {
        const old = previous.config.connections[name];
        if (
          c.secret === undefined &&
          old?.url === c.url &&
          old.auth === c.auth &&
          old.header === c.header
        )
          c.secret = old.secret;
      }
    this.checkConnections(pkg, connections);
    const discovered = await this.discover(connections);
    const tools = discovered.filter((t) =>
      approved.includes(`${t.server}/${t.definition.name}#${t.hash}`),
    );
    if (
      approved.some(
        (a) =>
          !tools.some(
            (t) => `${t.server}/${t.definition.name}#${t.hash}` === a,
          ),
      )
    )
      pluginError("TOOL_CHANGED", 409);
    const toolKeys = new Set(
      tools.map((t) => `${t.server}/${t.definition.name}`),
    );
    const config: PluginConfiguration = {
      connections,
      tools,
      disabledSkills: (previous?.config.disabledSkills ?? []).filter((id) =>
        pkg.skills.some((skill) => skill.id === id),
      ),
      disabledTools: (previous?.config.disabledTools ?? []).filter((key) =>
        toolKeys.has(key),
      ),
      ...(previous?.config.autoSyncTools !== undefined
        ? { autoSyncTools: previous.config.autoSyncTools }
        : {}),
      ...orderingFor(tools, previous?.config.toolOrdering),
      ...riskOverridesFor(tools, previous?.config.toolRiskOverrides),
    };
    await this.storage.save(pkg);
    const installedId = await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${pkg.name}))`.execute(
        trx,
      );
      const installed = await trx
        .selectFrom("plugin_imports")
        .select("installed_plugin_id")
        .where("id", "=", taskId)
        .forUpdate()
        .executeTakeFirst();
      if (installed?.installed_plugin_id) return installed.installed_plugin_id;
      const old = await trx
        .selectFrom("plugins")
        .select(["id", "version"])
        .where("name", "=", pkg.name)
        .forUpdate()
        .executeTakeFirst();
      if (old && old.version !== expectedVersion) pluginError("CONFLICT", 409);
      const id = old?.id ?? randomUUID();
      const existing = await trx
        .selectFrom("plugin_versions")
        .select("hash")
        .where("plugin_id", "=", id)
        .where("package_version", "=", pkg.version)
        .executeTakeFirst();
      if (existing && existing.hash !== pkg.hash)
        pluginError("VERSION_CONTENT_CONFLICT", 409);
      if (existing) {
        await trx
          .updateTable("plugin_imports")
          .set({ state: "installed", installed_plugin_id: id })
          .where("id", "=", taskId)
          .execute();
        return id;
      }
      if (!old) {
        await trx
          .insertInto("plugins")
          .values({ id, name: pkg.name, revision: pkg.hash })
          .execute();
      }
      await trx
        .insertInto("plugin_versions")
        .values({
          plugin_id: id,
          hash: pkg.hash,
          package_version: pkg.version,
          source: JSON.stringify(task?.source ?? {}),
          metadata: JSON.stringify({
            description: pkg.description,
            skills: pkg.skills.length,
            servers: pkg.servers.length,
          }),
          encrypted_config: this.cipher.encrypt(JSON.stringify(config)),
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
      if (old) {
        await trx
          .updateTable("plugins")
          .set({
            revision: pkg.hash,
            version: sql`version + 1`,
            updated_at: sql`now()`,
          })
          .where("id", "=", id)
          .execute();
      }
      await trx
        .updateTable("plugin_imports")
        .set({ state: "installed", installed_plugin_id: id })
        .where("id", "=", taskId)
        .execute();
      return id;
    });
    return this.detail(installedId);
  }
  checkConnections(pkg: PluginPackage, c: Record<string, Connection>) {
    if (
      pkg.servers.some((s) => !c[s.name]) ||
      Object.keys(c).some((n) => !pkg.servers.some((s) => s.name === n))
    )
      pluginError("CONNECTIONS_REQUIRED");
  }
  async mutate(
    id: string,
    expectedVersion: number,
    input: {
      enabled?: boolean;
      revision?: string;
      config?: PluginConfiguration;
    },
  ) {
    await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("plugins")
        .select(["version", "revision"])
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!row || row.version !== expectedVersion) pluginError("CONFLICT", 409);
      if (input.revision) await this.get(id, input.revision);
      if (input.config) {
        await trx
          .updateTable("plugin_versions")
          .set({
            encrypted_config: this.cipher.encrypt(JSON.stringify(input.config)),
            metadata: sql`metadata - 'pendingReview'`,
          })
          .where("plugin_id", "=", id)
          .where("hash", "=", row.revision)
          .execute();
      }
      await trx
        .updateTable("plugins")
        .set({
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.revision !== undefined ? { revision: input.revision } : {}),
          version: sql`version + 1`,
          updated_at: sql`now()`,
        })
        .where("id", "=", id)
        .where("version", "=", expectedVersion)
        .execute();
    });
    return this.detail(id);
  }
  async configure(
    id: string,
    expectedVersion: number,
    connections: Record<string, Connection>,
    approved: string[],
    disabledSkills: string[],
    disabledTools: string[],
    autoSyncTools?: boolean,
    toolOrdering?: Record<string, "chat" | "none">,
    toolRiskOverrides?: Record<string, ToolRiskTier>,
  ) {
    const p = await this.get(id);
    for (const [name, c] of Object.entries(connections))
      if (
        c.secret === undefined &&
        p.config.connections[name]?.url === c.url &&
        p.config.connections[name]?.auth === c.auth &&
        p.config.connections[name]?.header === c.header
      )
        c.secret = p.config.connections[name]?.secret;
    this.checkConnections(p.package, connections);
    if (disabledSkills.some((s) => !p.package.skills.some((k) => k.id === s)))
      pluginError("UNKNOWN_SKILL");
    // Revoking every tool of a plugin that published workflows still use
    // would break them silently; require unbinding those workflows first.
    if (!approved.length && p.config.tools.length && (await this.inUse(id)))
      throw new ApplicationError(
        "PLUGIN_TOOLS_IN_USE",
        "已发布的工作流仍在使用此插件，不能撤销全部工具授权。请先在相关工作流中取消该插件并发布，或至少保留一个工具。",
        409,
      );
    const discovered = await this.discover(connections);
    const tools = discovered.filter((t) =>
      approved.includes(`${t.server}/${t.definition.name}#${t.hash}`),
    );
    if (approved.length !== tools.length) pluginError("TOOL_CHANGED", 409);
    return this.mutate(id, expectedVersion, {
      config: {
        connections,
        tools,
        disabledSkills,
        disabledTools,
        autoSyncTools: autoSyncTools ?? p.config.autoSyncTools ?? false,
        ...orderingFor(tools, toolOrdering ?? p.config.toolOrdering),
        ...riskOverridesFor(
          tools,
          toolRiskOverrides ?? p.config.toolRiskOverrides,
        ),
      },
    });
  }
  /**
   * True when a non-deleted workflow binds the plugin via `plugin_authorizations`
   * or legacy node `pluginIds`. Inactive workflows count: reactivating them must not fail.
   */
  private async inUse(id: string) {
    const result = await sql<{ used: boolean }>`SELECT EXISTS (
         SELECT 1 FROM plugin_authorizations pa
         JOIN workflows w ON w.id = pa.workflow_id
         WHERE pa.plugin_id = ${id}::uuid
           AND pa.enabled = TRUE
           AND w.deleted_at IS NULL
       ) OR EXISTS (
         SELECT 1 FROM workflows w
         WHERE w.deleted_at IS NULL AND EXISTS (
           SELECT 1 FROM jsonb_array_elements(w.definition->'nodes') node
           WHERE node->>'type' = 'ai-chat'
             AND (node->'config'->'pluginIds') @> jsonb_build_array(${id}::text)
         )
       ) AS used`.execute(this.db);
    return result.rows[0]?.used ?? false;
  }

  async listAuthorizations(filter?: {
    pluginId?: string | undefined;
    workflowId?: string | undefined;
    chatId?: string | undefined;
  }): Promise<PluginAuthorizationRule[]> {
    const conditions: ReturnType<typeof sql>[] = [sql`w.deleted_at IS NULL`];
    if (filter?.pluginId)
      conditions.push(sql`pa.plugin_id = ${filter.pluginId}::uuid`);
    if (filter?.workflowId)
      conditions.push(sql`pa.workflow_id = ${filter.workflowId}::uuid`);
    if (filter?.chatId)
      conditions.push(
        sql`(pa.chat_id = ${filter.chatId}::uuid OR pa.chat_scope IN ('all', 'group', 'direct'))`,
      );
    const whereClause = sql.join(conditions, sql` AND `);
    const result = await sql<{
      id: string;
      plugin_id: string;
      workflow_id: string;
      chat_scope: PluginAuthorizationChatScope;
      chat_id: string | null;
      allow_read: boolean;
      allow_write: boolean;
      allow_destructive: boolean;
      extra_allowed_tools: unknown;
      excluded_tools: unknown;
      enabled: boolean;
      created_at: Date;
      updated_at: Date;
      plugin_name: string;
      workflow_name: string;
      chat_display_name: string | null;
    }>`SELECT
        pa.id,
        pa.plugin_id,
        pa.workflow_id,
        pa.chat_scope,
        pa.chat_id,
        pa.allow_read,
        pa.allow_write,
        pa.allow_destructive,
        pa.extra_allowed_tools,
        pa.excluded_tools,
        pa.enabled,
        pa.created_at,
        pa.updated_at,
        p.name AS plugin_name,
        w.name AS workflow_name,
        ${sql.raw(chatDisplayNameSql("c"))} AS chat_display_name
      FROM plugin_authorizations pa
      JOIN plugins p ON p.id = pa.plugin_id
      JOIN workflows w ON w.id = pa.workflow_id
      LEFT JOIN chats c ON c.id = pa.chat_id AND c.deleted_at IS NULL
      WHERE ${whereClause}
      ORDER BY p.name ASC, w.name ASC, pa.chat_scope ASC, pa.created_at ASC`.execute(
      this.db,
    );
    return result.rows.map((row) => ({
      id: row.id,
      pluginId: row.plugin_id,
      workflowId: row.workflow_id,
      chatScope: row.chat_scope,
      chatId: row.chat_id,
      allowRead: row.allow_read,
      allowWrite: row.allow_write,
      allowDestructive: row.allow_destructive,
      extraAllowedTools: Array.isArray(row.extra_allowed_tools)
        ? row.extra_allowed_tools.filter(
            (v): v is string => typeof v === "string",
          )
        : [],
      excludedTools: Array.isArray(row.excluded_tools)
        ? row.excluded_tools.filter((v): v is string => typeof v === "string")
        : [],
      enabled: row.enabled,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      pluginName: row.plugin_name,
      workflowName: row.workflow_name,
      chatDisplayName: row.chat_display_name,
    }));
  }

  async upsertAuthorization(
    input: PluginAuthorizationUpsertInput,
  ): Promise<PluginAuthorizationRule> {
    await this.get(input.pluginId);
    const workflow = await sql<{
      id: string;
    }>`SELECT id FROM workflows WHERE id = ${input.workflowId}::uuid AND deleted_at IS NULL`.execute(
      this.db,
    );
    if (!workflow.rows[0]) {
      throw new ApplicationError(
        "WORKFLOW_NOT_FOUND",
        "目标工作流不存在或已删除。",
        404,
      );
    }
    const chatId = input.chatScope === "chat" ? (input.chatId ?? null) : null;
    if (chatId !== null) {
      const chat = await sql<{
        id: string;
      }>`SELECT id FROM chats WHERE id = ${chatId}::uuid AND deleted_at IS NULL`.execute(
        this.db,
      );
      if (!chat.rows[0]) {
        throw new ApplicationError(
          "CHAT_NOT_FOUND",
          "目标聊天不存在或已删除。",
          404,
        );
      }
    }
    const extraAllowed = [...new Set(input.extraAllowedTools)];
    const excluded = [...new Set(input.excludedTools)];
    const id = randomUUID();
    const saved = await sql<{ id: string }>`INSERT INTO plugin_authorizations (
        id,
        plugin_id,
        workflow_id,
        chat_scope,
        chat_id,
        allow_read,
        allow_write,
        allow_destructive,
        extra_allowed_tools,
        excluded_tools,
        enabled
      ) VALUES (
        ${id}::uuid,
        ${input.pluginId}::uuid,
        ${input.workflowId}::uuid,
        ${input.chatScope},
        ${chatId}::uuid,
        ${input.allowRead},
        ${input.allowWrite},
        ${input.allowDestructive},
        ${JSON.stringify(extraAllowed)}::jsonb,
        ${JSON.stringify(excluded)}::jsonb,
        ${input.enabled}
      )
      ON CONFLICT (
        plugin_id,
        workflow_id,
        chat_scope,
        COALESCE(chat_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
      DO UPDATE SET
        allow_read = EXCLUDED.allow_read,
        allow_write = EXCLUDED.allow_write,
        allow_destructive = EXCLUDED.allow_destructive,
        extra_allowed_tools = EXCLUDED.extra_allowed_tools,
        excluded_tools = EXCLUDED.excluded_tools,
        enabled = EXCLUDED.enabled,
        updated_at = NOW()
      RETURNING id`.execute(this.db);
    const savedId = saved.rows[0]?.id ?? id;
    const all = await this.listAuthorizations({
      pluginId: input.pluginId,
      workflowId: input.workflowId,
    });
    const found = all.find((r) => r.id === savedId);
    if (!found) pluginError("AUTHORIZATION_NOT_FOUND", 404);
    return found;
  }

  async deleteAuthorization(id: string): Promise<void> {
    const deleted = await this.db
      .deleteFrom("plugin_authorizations")
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst();
    if (!deleted) pluginError("AUTHORIZATION_NOT_FOUND", 404);
  }

  async listAuthorizedPluginIdsForWorkflow(
    workflowId: string,
  ): Promise<string[]> {
    const result = await sql<{ plugin_id: string }>`SELECT DISTINCT pa.plugin_id
      FROM plugin_authorizations pa
      JOIN plugins p ON p.id = pa.plugin_id
      WHERE pa.workflow_id = ${workflowId}::uuid
        AND pa.enabled = TRUE
        AND p.enabled = TRUE`.execute(this.db);
    return result.rows.map((r) => r.plugin_id);
  }

  async resolveAuthorizedPluginsForScope(
    workflowId: string,
    providerChatId: string,
  ): Promise<{
    plugins: InstalledPlugin[];
    allowedToolsByPlugin: Map<string, Set<string>>;
  }> {
    const chatRow = await sql<{
      id: string;
      type: PluginAuthorizationChatType;
    }>`SELECT id, type FROM chats
      WHERE provider = 'bluebubbles'
        AND provider_chat_id = ${providerChatId}
        AND deleted_at IS NULL
      LIMIT 1`.execute(this.db);
    const chatId = chatRow.rows[0]?.id ?? null;
    const chatType = chatRow.rows[0]?.type ?? null;
    const rules = await this.listAuthorizations({ workflowId });
    if (rules.length === 0) {
      return { plugins: [], allowedToolsByPlugin: new Map() };
    }
    const candidatePluginIds = [...new Set(rules.map((r) => r.pluginId))];
    const loadedPlugins: InstalledPlugin[] = [];
    for (const pluginId of candidatePluginIds) {
      try {
        const plugin = await this.get(pluginId);
        if (plugin.enabled) loadedPlugins.push(plugin);
      } catch {
        // Ignore uninstalled or broken plugins when resolving scope.
      }
    }
    const resolved = resolveScopeAuthorizations(
      loadedPlugins,
      rules,
      workflowId,
      chatId,
      chatType,
    );
    const allowedToolsByPlugin = new Map<string, Set<string>>();
    for (const item of resolved) {
      allowedToolsByPlugin.set(item.plugin.id, item.allowedToolKeys);
    }
    return {
      plugins: resolved.map((r) => r.plugin),
      allowedToolsByPlugin,
    };
  }
  async runtimeSettings() {
    const row = await this.db
      .selectFrom("plugin_runtime_settings")
      .select(["catalogue_characters", "version", "updated_at"])
      .where("id", "=", 1)
      .executeTakeFirst();
    if (!row) pluginError("SETTINGS_UNAVAILABLE", 503);
    return {
      catalogueCharacters: row.catalogue_characters,
      version: row.version,
      updatedAt: row.updated_at.toISOString(),
    };
  }
  async updateRuntimeSettings(input: {
    catalogueCharacters: number;
    expectedVersion: number;
  }) {
    const row = await this.db
      .updateTable("plugin_runtime_settings")
      .set({
        catalogue_characters: input.catalogueCharacters,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", 1)
      .where("version", "=", input.expectedVersion)
      .returning(["catalogue_characters", "version", "updated_at"])
      .executeTakeFirst();
    if (!row) pluginError("CONFLICT", 409);
    return {
      catalogueCharacters: row.catalogue_characters,
      version: row.version,
      updatedAt: row.updated_at.toISOString(),
    };
  }
  private async enabledPlugins(): Promise<InstalledPlugin[]> {
    const rows = await this.db
      .selectFrom("plugins")
      .select("id")
      .where("enabled", "=", true)
      .orderBy("name")
      .orderBy("id")
      .execute();
    return Promise.all(rows.map((row) => this.get(row.id)));
  }
  async runtimeUsage() {
    return pluginCatalogueUsage(this, await this.enabledPlugins());
  }
  async attachmentTargets() {
    return attachmentTargets(await this.enabledPlugins());
  }
  async imageExportTargets() {
    return imageExportTargets(await this.enabledPlugins());
  }
  async assertImageExportAvailable(ids: string[], config: ImageReply) {
    const plugins = await Promise.all(ids.map((id) => this.get(id)));
    const target = assertImageExportBinding(plugins, config);
    const p = plugins.find((p) => p.id === config.pluginId)!;
    const client = new PluginMcp(this.trustedHosts);
    try {
      await client.connect(p.config.connections[config.server]!);
      const exportCap = client.fileExportCapability();
      if (
        !exportCap?.fileTypes ||
        !allowedReplyFileTypes(config).every((type) =>
          exportCap.fileTypes!.includes(type),
        )
      )
        pluginError("IMAGE_EXPORT_UNSUPPORTED");
      await this.assertTransportToolsUnchanged(
        client,
        p,
        config.server,
        target.anchorTool,
        "export",
        "IMAGE_EXPORT_TOOL_REVIEW_REQUIRED",
      );
    } finally {
      await client.close();
    }
  }
  async assertAttachmentAvailable(ids: string[], config: AttachmentHandling) {
    const plugins = await Promise.all(ids.map((id) => this.get(id)));
    const target = assertAttachmentBinding(plugins, config);
    const plugin = plugins.find((p) => p.id === config.pluginId)!;
    const client = new PluginMcp(this.trustedHosts);
    try {
      await client.connect(plugin.config.connections[config.server]!);
      if (client.attachmentVersion() !== 1)
        pluginError("ATTACHMENT_TARGET_UPGRADE_REQUIRED", 409);
      await this.assertTransportToolsUnchanged(
        client,
        plugin,
        config.server,
        target.anchorTool,
        "attachment",
        "ATTACHMENT_TOOL_REVIEW_REQUIRED",
      );
    } finally {
      await client.close();
    }
  }
  /** A generator target must offer both chat-image import and PNG export. */
  async assertImageGenerationAvailable(
    ids: string[],
    binding: { pluginId: string; server: string },
  ) {
    const plugins = await Promise.all(ids.map((id) => this.get(id)));
    const attachment = findAttachmentTarget(plugins, binding, "generator");
    const exported = findImageExportTarget(plugins, binding, "generator", [
      "png",
    ]);
    if (
      attachment.anchorTool !== exported.anchorTool ||
      attachment.workspacePrefix !== exported.workspacePrefix
    )
      pluginError("TRANSPORT_CAPABILITY_INVALID", 409);
    const plugin = plugins.find((p) => p.id === binding.pluginId)!;
    const client = new PluginMcp(this.trustedHosts);
    try {
      await client.connect(plugin.config.connections[binding.server]!);
      if (
        client.attachmentVersion() !== 1 ||
        !client.fileExportCapability()?.fileTypes?.includes("png")
      )
        pluginError("IMAGE_GENERATION_TARGET_UPGRADE_REQUIRED", 409);
      await this.assertTransportToolsUnchanged(
        client,
        plugin,
        binding.server,
        attachment.anchorTool,
        "attachment",
        "IMAGE_GENERATION_TOOL_REVIEW_REQUIRED",
      );
    } finally {
      await client.close();
    }
  }
  private async assertTransportToolsUnchanged(
    client: PluginMcp,
    plugin: InstalledPlugin,
    server: string,
    anchorTool: string,
    purpose: "export" | "attachment",
    code: string,
  ) {
    const anchor = plugin.config.tools.find(
      (t) => t.server === server && t.definition.name === anchorTool,
    );
    if (!anchor) pluginError(code, 409);
    const names = requiredTransportTools(anchor, purpose);
    if (names.length === 0) pluginError(code, 409);
    const live = await client.discover(server);
    for (const name of names) {
      const approved = plugin.config.tools.find(
        (t) => t.server === server && t.definition.name === name,
      );
      const current = live.find((t) => t.definition.name === name);
      if (
        !approved ||
        !current ||
        toolContractHash(current) !== toolContractHash(approved)
      )
        pluginError(code, 409);
    }
  }
  async assertAvailable(ids: string[]) {
    if (!ids.length) return;
    const plugins = await Promise.all(
      [...new Set(ids)].map((id) => this.get(id)),
    );
    for (const p of plugins) {
      if (!p.enabled) pluginError("DISABLED", 409);
      this.checkConnections(p.package, p.config.connections);
      for (const c of Object.values(p.config.connections))
        if (c.auth !== "none" && !c.secret) pluginError("SECRET_REQUIRED", 409);
    }
    const settings = await this.runtimeSettings();
    const usage = pluginCatalogueUsage(this, plugins);
    if (usage.toolCount > pluginLimits.tools)
      throw new ApplicationError(
        "PLUGIN_TOO_MANY_TOOLS",
        `插件工具数量 ${usage.toolCount} 超过上限 ${pluginLimits.tools}。请减少启用的工具。`,
        409,
      );
    if (usage.characters > settings.catalogueCharacters)
      throw new ApplicationError(
        "PLUGIN_CATALOGUE_TOO_LARGE",
        `插件目录占用 ${usage.characters} 字符，超过上限 ${settings.catalogueCharacters}。请减少启用的工具，或在系统设置 → 插件工具预算调整上限。`,
        409,
      );
  }
  async remove(id: string, version: number) {
    await this.db.transaction().execute(async (trx) => {
      await sql`LOCK TABLE workflows IN SHARE MODE`.execute(trx);
      const refs = await trx
        .selectFrom("workflows")
        .select(["id as workflow_id", "revision as version"])
        .where("deleted_at", "is", null)
        .where(
          sql<boolean>`(definition::text || COALESCE(draft_definition::text, '')) LIKE ${`%${id}%`}`,
        )
        .execute();
      if (refs.length) pluginError("WORKFLOW_REFERENCES_EXIST", 409);
      const p = await trx
        .selectFrom("plugins")
        .select("version")
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!p || p.version !== version) pluginError("CONFLICT", 409);
      await trx
        .updateTable("plugin_imports")
        .set({ installed_plugin_id: null })
        .where("installed_plugin_id", "=", id)
        .execute();
      await trx
        .deleteFrom("plugin_versions")
        .where("plugin_id", "=", id)
        .execute();
      await trx.deleteFrom("plugins").where("id", "=", id).execute();
    });
  }
}
import {
  imageExportTargets,
  assertImageExportBinding,
  findImageExportTarget,
} from "./plugin-image-exports.js";
import {
  allowedReplyFileTypes,
  type ImageReply,
} from "../generated-images/index.js";

/** Keeps administrator ordering choices of tools that are still approved. */
function orderingFor(
  tools: readonly ApprovedTool[],
  choices: Record<string, "chat" | "none"> | undefined,
): { toolOrdering?: Record<string, "chat" | "none"> } {
  if (!choices) return {};
  const known = new Set(tools.map((t) => `${t.server}/${t.definition.name}`));
  const kept = Object.fromEntries(
    Object.entries(choices).filter(([key]) => known.has(key)),
  );
  return Object.keys(kept).length ? { toolOrdering: kept } : {};
}

/** Keeps administrator risk-tier overrides of tools that are still approved. */
function riskOverridesFor(
  tools: readonly ApprovedTool[],
  choices: Record<string, ToolRiskTier> | undefined,
): { toolRiskOverrides?: Record<string, ToolRiskTier> } {
  if (!choices) return {};
  const known = new Set(tools.map((t) => `${t.server}/${t.definition.name}`));
  const kept = Object.fromEntries(
    Object.entries(choices).filter(([key]) => known.has(key)),
  );
  return Object.keys(kept).length ? { toolRiskOverrides: kept } : {};
}
