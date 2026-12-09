import { randomUUID } from "node:crypto";

import { sql, type Kysely, type Selectable } from "kysely";
import type { Pool } from "pg";

import { createKysely, type Database } from "../shared/kysely.js";
import { createPostgresPool } from "../shared/postgres-pool.js";

import type { AuthRepository } from "./auth-repository.js";
import type {
  AdminSessionRecord,
  AuditEventInput,
  AuditEventView,
  SensitiveGrantRecord,
} from "./auth-types.js";

type SessionRow = Selectable<Database["admin_sessions"]>;
type GrantRow = Selectable<Database["sensitive_operation_grants"]>;
type AuditRow = Selectable<Database["audit_events"]>;

function sessionRecord(row: SessionRow): AdminSessionRecord {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    revokedAt: row.revoked_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

function grantRecord(row: GrantRow): SensitiveGrantRecord {
  return {
    sessionId: row.session_id,
    verifiedAt: row.verified_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  };
}

function auditRecord(row: AuditRow): AuditEventView {
  return {
    id: row.id,
    actorType: row.actor_type as AuditEventView["actorType"],
    actorSessionId: row.actor_session_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    outcome: row.outcome as AuditEventView["outcome"],
    correlationId: row.correlation_id,
    metadata: (row.metadata ?? {}) as NonNullable<AuditEventView["metadata"]>,
    occurredAt: row.occurred_at.toISOString(),
  };
}

export class PostgresAuthRepository implements AuthRepository {
  private readonly pool: Pool;
  private readonly db: Kysely<Database>;

  constructor(databaseUrl: string, queryTimeoutMs?: number) {
    this.pool = createPostgresPool(databaseUrl, 10, queryTimeoutMs);
    this.db = createKysely(this.pool);
  }

  async createSession(input: {
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<AdminSessionRecord> {
    const row = await this.db
      .insertInto("admin_sessions")
      .values({
        id: randomUUID(),
        token_hash: input.tokenHash,
        expires_at: input.expiresAt,
        last_seen_at: input.now,
        created_at: input.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return sessionRecord(row);
  }

  async findActiveSession(
    tokenHash: string,
    now: Date,
  ): Promise<AdminSessionRecord | null> {
    const row = await this.db
      .selectFrom("admin_sessions")
      .selectAll()
      .where("token_hash", "=", tokenHash)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", now)
      .executeTakeFirst();
    return row === undefined ? null : sessionRecord(row);
  }

  async findActiveSessionById(
    sessionId: string,
    now: Date,
  ): Promise<AdminSessionRecord | null> {
    const row = await this.db
      .selectFrom("admin_sessions")
      .selectAll()
      .where("id", "=", sessionId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", now)
      .executeTakeFirst();
    return row === undefined ? null : sessionRecord(row);
  }

  async touchSession(sessionId: string, now: Date): Promise<void> {
    await this.db
      .updateTable("admin_sessions")
      .set({ last_seen_at: now })
      .where("id", "=", sessionId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", now)
      .execute();
  }

  async revokeSession(sessionId: string, now: Date): Promise<void> {
    await this.db
      .updateTable("admin_sessions")
      .set({ revoked_at: sql`COALESCE(revoked_at, ${now})` })
      .where("id", "=", sessionId)
      .execute();
  }

  async saveSensitiveGrant(
    sessionId: string,
    verifiedAt: Date,
    expiresAt: Date,
  ): Promise<SensitiveGrantRecord> {
    const row = await this.db
      .insertInto("sensitive_operation_grants")
      .values({
        session_id: sessionId,
        verified_at: verifiedAt,
        expires_at: expiresAt,
      })
      .onConflict((oc) =>
        oc.column("session_id").doUpdateSet({
          verified_at: (eb) => eb.ref("excluded.verified_at"),
          expires_at: (eb) => eb.ref("excluded.expires_at"),
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    return grantRecord(row);
  }

  async findActiveSensitiveGrant(
    sessionId: string,
    now: Date,
  ): Promise<SensitiveGrantRecord | null> {
    const row = await this.db
      .selectFrom("sensitive_operation_grants as g")
      .innerJoin("admin_sessions as s", "s.id", "g.session_id")
      .select(["g.session_id", "g.verified_at", "g.expires_at"])
      .where("g.session_id", "=", sessionId)
      .where("g.expires_at", ">", now)
      .where("s.revoked_at", "is", null)
      .where("s.expires_at", ">", now)
      .executeTakeFirst();
    return row === undefined ? null : grantRecord(row);
  }

  async recordAudit(event: AuditEventInput): Promise<AuditEventView> {
    const row = await this.db
      .insertInto("audit_events")
      .values({
        id: randomUUID(),
        actor_type: event.actorType,
        actor_session_id: event.actorSessionId,
        action: event.action,
        target_type: event.targetType,
        target_id: event.targetId,
        outcome: event.outcome,
        correlation_id: event.correlationId,
        metadata: sql`${JSON.stringify(event.metadata ?? {})}::jsonb`,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return auditRecord(row);
  }

  async listAuditEvents(options: {
    limit: number;
    cursor: { timestamp: Date; id: string } | null;
  }): Promise<readonly AuditEventView[]> {
    let query = this.db
      .selectFrom("audit_events")
      .selectAll()
      .orderBy("occurred_at", "desc")
      .orderBy("id", "desc")
      .limit(options.limit);

    if (options.cursor !== null) {
      query = query.where(
        sql<boolean>`(occurred_at, id) < (${options.cursor.timestamp.toISOString()}::timestamptz, ${options.cursor.id}::uuid)`,
      );
    }

    const rows = await query.execute();
    return rows.map(auditRecord);
  }

  async isReady(): Promise<boolean> {
    try {
      const row = await this.db
        .selectFrom("schema_migrations")
        .select("name")
        .where("name", "=", "0004_web_admin.sql")
        .executeTakeFirst();
      return row !== undefined;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }
}
