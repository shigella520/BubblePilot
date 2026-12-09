import { constants } from "node:fs";
import {
  mkdir,
  open,
  lstat,
  realpath,
  readdir,
  rm,
  rename,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { Pool } from "pg";
import { createKysely, type Database } from "../shared/kysely.js";
import { validateReplyFile } from "./file-validation.js";
export { validateGeneratedPng } from "./file-validation.js";
import {
  GeneratedImageError,
  type ReplyFileType,
  type GeneratedImageRef,
} from "./image-policy.js";
export interface ImageOwner {
  executionId: string;
  nodeId: string;
  runId: string;
  pluginId: string;
  server: string;
  chatId: string;
}
export interface ImageArtifact {
  id: string;
  execution_id: string;
  node_id: string;
  run_id: string;
  provider_chat_id: string;
  storage_key: string;
  sha256: string;
  size: number;
  width: number | null;
  height: number | null;
  filename: string;
  mime_type: string;
  file_type: ReplyFileType;
  state: "ready" | "bound" | "deleting" | "deleted";
  expires_at: Date;
}

export class GeneratedImageStore {
  private readonly db: Kysely<Database>;

  constructor(
    readonly pool: Pool,
    readonly root: string,
    readonly maximumBytes = 1024 * 1024 * 1024,
    readonly retentionDays = 30,
  ) {
    this.db = createKysely(pool);
  }

  async init(forbiddenRoots: string[] = []) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const target = await realpath(this.root),
      info = await lstat(this.root);
    for (const root of forbiddenRoots) {
      const forbidden = await realpath(root).catch(() => resolve(root));
      if (
        target === forbidden ||
        target.startsWith(forbidden + "/") ||
        forbidden.startsWith(target + "/")
      )
        throw new Error(
          "Generated image storage overlaps another data directory",
        );
    }
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      (info.mode & 0o077) !== 0 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw new Error("Generated image storage must be private");
  }

  private file(key: string) {
    if (!/^[a-f0-9-]{36}\.(?:png|file)(?:\.partial)?$/.test(key))
      throw new GeneratedImageError("GENERATED_IMAGE_UNAVAILABLE");
    return join(this.root, key);
  }

  async save(
    owner: ImageOwner,
    bytes: Buffer,
    signal: AbortSignal,
    options: { filename: string; allowedTypes: readonly ReplyFileType[] } = {
      filename: "chart.png",
      allowedTypes: ["png"],
    },
  ): Promise<ImageArtifact> {
    const image = await validateReplyFile(
      bytes,
      options.filename,
      options.allowedTypes,
      signal,
    );
    signal.throwIfAborted();
    const key = `${randomUUID()}.file`;
    let written = false;
    try {
      return await this.db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended('generated-image-storage', 0))`.execute(
          trx,
        );
        const allowed = await trx
          .selectFrom("workflow_executions as e")
          .innerJoin("messages as m", "m.id", "e.source_message_id")
          .innerJoin("chats as c", "c.id", "m.chat_id")
          .select("e.id")
          .where("e.id", "=", owner.executionId)
          .where("e.status", "=", "running")
          .where("c.provider_chat_id", "=", owner.chatId)
          .where("c.enabled", "=", true)
          .where("c.deleted_at", "is", null)
          .where("m.is_from_me", "=", false)
          .where("m.content_redacted_at", "is", null)
          .executeTakeFirst();
        if (!allowed)
          throw new GeneratedImageError("IMAGE_TRIGGER_NOT_AUTHORIZED");
        const old = await trx
          .selectFrom("generated_image_artifacts")
          .selectAll()
          .where("run_id", "=", owner.runId)
          .where("sha256", "=", image.sha256)
          .where("filename", "=", image.filename)
          .where("file_type", "=", image.fileType)
          .where("state", "=", "ready")
          .where(sql<boolean>`expires_at > now()`)
          .executeTakeFirst();
        if (old) return old as unknown as ImageArtifact;
        let occupied = 0;
        for (const name of await readdir(this.root)) {
          const info = await lstat(join(this.root, name));
          if (info.isFile()) occupied += info.size;
        }
        if (occupied + bytes.length > this.maximumBytes)
          throw new GeneratedImageError("IMAGE_STORAGE_FULL");
        const fd = await open(this.file(key + ".partial"), "wx", 0o600);
        try {
          await fd.writeFile(bytes);
          await fd.sync();
        } finally {
          await fd.close();
        }
        signal.throwIfAborted();
        await rename(this.file(key + ".partial"), this.file(key));
        written = true;
        const dir = await open(this.root, "r");
        try {
          await dir.sync();
        } finally {
          await dir.close();
        }
        const inserted = await trx
          .insertInto("generated_image_artifacts")
          .values({
            id: randomUUID(),
            execution_id: owner.executionId,
            node_id: owner.nodeId,
            run_id: owner.runId,
            plugin_id: owner.pluginId,
            server: owner.server,
            provider_chat_id: owner.chatId,
            storage_key: key,
            sha256: image.sha256,
            size: image.size,
            width: image.width,
            height: image.height,
            state: "ready",
            expires_at: sql`now() + ${this.retentionDays} * interval '1 day'`,
            filename: image.filename,
            mime_type: image.mimeType,
            file_type: image.fileType,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        signal.throwIfAborted();
        return inserted as unknown as ImageArtifact;
      });
    } finally {
      await rm(this.file(key + ".partial"), { force: true });
      // A COMMIT response can be lost: leave the final file for the orphan reconciler.
      if (!written) await rm(this.file(key), { force: true });
    }
  }

  async read(id: string, executionId: string) {
    const row = (await this.db
      .selectFrom("generated_image_artifacts as a")
      .selectAll("a")
      .where("a.id", "=", id)
      .where("a.execution_id", "=", executionId)
      .where("a.state", "in", ["ready", "bound"])
      .where(sql<boolean>`a.expires_at > now()`)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("workflow_executions as e")
              .innerJoin("messages as m", "m.id", "e.source_message_id")
              .select(sql`1`.as("one"))
              .whereRef("e.id", "=", "a.execution_id")
              .where("m.content_redacted_at", "is not", null),
          ),
        ),
      )
      .executeTakeFirst()) as unknown as ImageArtifact | undefined;
    if (!row) throw new GeneratedImageError("GENERATED_IMAGE_UNAVAILABLE");
    const fd = await open(
      this.file(row.storage_key),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await fd.stat();
      if (!info.isFile() || info.size !== row.size)
        throw new GeneratedImageError("GENERATED_IMAGE_UNAVAILABLE");
      const data = Buffer.alloc(row.size + 1);
      let count = 0;
      while (count < data.length) {
        const part = await fd.read(data, count, data.length - count, null);
        if (!part.bytesRead) break;
        count += part.bytesRead;
      }
      const bytes = data.subarray(0, count);
      if (
        count !== row.size ||
        createHash("sha256").update(bytes).digest("hex") !== row.sha256
      )
        throw new GeneratedImageError("IMAGE_HASH_MISMATCH");
      return { row, bytes };
    } finally {
      await fd.close();
    }
  }

  async discard(runId: string, keep?: string) {
    let query = this.db
      .updateTable("generated_image_artifacts")
      .set({ state: "deleting" })
      .where("run_id", "=", runId)
      .where("state", "=", "ready");
    if (keep !== undefined) {
      query = query.where("id", "<>", keep);
    }
    await query.execute();
    await this.removeDeleted();
  }

  private async removeDeleted() {
    const rows = await this.db
      .selectFrom("generated_image_artifacts")
      .select(["id", "storage_key"])
      .where("state", "=", "deleting")
      .limit(100)
      .execute();
    for (const row of rows) {
      await rm(this.file(row.storage_key), { force: true });
      await this.db
        .updateTable("generated_image_artifacts")
        .set({ state: "deleted", deleted_at: sql`now()` })
        .where("id", "=", row.id)
        .where("state", "=", "deleting")
        .execute();
    }
  }

  async cleanup() {
    await this.db
      .updateTable("generated_image_artifacts as a")
      .set({ state: "deleting" })
      .where("a.state", "=", "ready")
      .where((eb) =>
        eb.or([
          sql<boolean>`a.expires_at <= now()`,
          eb.and([
            sql<boolean>`a.created_at < now() - interval '1 hour'`,
            eb.not(
              eb.exists(
                eb
                  .selectFrom("workflow_executions as e")
                  .select(sql`1`.as("one"))
                  .whereRef("e.id", "=", "a.execution_id")
                  .where("e.status", "in", ["running", "created", "retrying"]),
              ),
            ),
          ]),
        ]),
      )
      .execute();
    // Lock each expired artifact while retiring its deliveries to exclude a concurrent send claim.
    await this.db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom("generated_image_artifacts as a")
        .select("a.id")
        .where("a.state", "=", "bound")
        .where((eb) =>
          eb.or([
            sql<boolean>`a.expires_at <= now()`,
            eb.exists(
              eb
                .selectFrom("workflow_executions as e")
                .innerJoin("messages as m", "m.id", "e.source_message_id")
                .select(sql`1`.as("one"))
                .whereRef("e.id", "=", "a.execution_id")
                .where("m.content_redacted_at", "is not", null),
            ),
          ]),
        )
        .forUpdate()
        .skipLocked()
        .execute();
      for (const row of rows) {
        const active = await trx
          .selectFrom("outbound_deliveries as d")
          .innerJoin("outbound_reply_plans as p", (join) =>
            join.on((eb) =>
              eb.or([
                eb("d.id", "=", eb.ref("p.image_delivery_id")),
                eb("d.id", "=", eb.ref("p.text_delivery_id")),
              ]),
            ),
          )
          .select("d.id")
          .where("p.artifact_id", "=", row.id)
          .where("d.status", "=", "sending")
          .where(sql<boolean>`d.send_lease_until > now()`)
          .executeTakeFirst();
        if (active) continue;
        await sql`UPDATE outbound_deliveries SET closed_at=COALESCE(closed_at,now()),retryable=false,error_code=CASE WHEN status IN ('pending','failed') THEN 'GENERATED_IMAGE_EXPIRED' ELSE error_code END,status=CASE WHEN status='pending' THEN 'failed' WHEN status='sending' THEN 'unknown' ELSE status END,updated_at=now() WHERE id IN (SELECT image_delivery_id FROM outbound_reply_plans WHERE artifact_id=${row.id} UNION SELECT text_delivery_id FROM outbound_reply_plans WHERE artifact_id=${row.id}) AND status<>'confirmed'`.execute(
          trx,
        );
        await trx
          .updateTable("generated_image_artifacts")
          .set({ state: "deleting" })
          .where("id", "=", row.id)
          .execute();
      }
    });
    await this.removeDeleted();
    for (const name of await readdir(this.root)) {
      if (!/^[a-f0-9-]{36}\.(?:png|file)(?:\.partial)?$/.test(name)) continue;
      const info = await lstat(this.file(name));
      if (!info.isFile() || Date.now() - info.mtimeMs < 3600_000) continue;
      const exists = await this.db
        .selectFrom("generated_image_artifacts")
        .select("id")
        .where("storage_key", "=", name)
        .where("state", "<>", "deleted")
        .executeTakeFirst();
      if (!exists) await rm(this.file(name), { force: true });
    }
  }

  ref(row: ImageArtifact): GeneratedImageRef {
    return { id: row.id, sha256: row.sha256, executionId: row.execution_id };
  }

  async list(executionId: string) {
    const rows = await this.db
      .selectFrom("generated_image_artifacts as a")
      .leftJoin("outbound_deliveries as d", "d.generated_image_id", "a.id")
      .select([
        "a.id",
        "a.filename",
        "a.mime_type as mimeType",
        "a.file_type as fileType",
        "a.width",
        "a.height",
        "a.size",
        "a.sha256",
        "a.state",
        "a.expires_at as expiresAt",
        "a.created_at as createdAt",
        "d.status as deliveryStatus",
        "d.error_code as errorCode",
        "d.error_summary as errorSummary",
        "d.id as deliveryId",
        "d.retryable",
        "d.closed_at as closedAt",
      ])
      .where("a.execution_id", "=", executionId)
      .orderBy("a.created_at")
      .execute();
    return rows as Record<string, unknown>[];
  }
}
