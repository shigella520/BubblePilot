import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

import type { AsrUsage } from "./asr-types.js";

export type TranscriptStatus =
  "processing" | "succeeded" | "no-speech" | "failed";

/** Prompt- and API-facing projection of one stored transcript. */
export interface MessageVoiceTranscript {
  providerMessageId: string;
  attachmentIndex: number;
  providerAttachmentId: string;
  status: Exclude<TranscriptStatus, "processing">;
  text: string | null;
  textKind: "polished" | "raw" | null;
  provider: string;
  model: string;
  errorCode: string | null;
  completedAt: string | null;
}

/**
 * Admin UI projection of one stored transcript. Only exposes polished ASR text
 * and omits external attachment identifiers.
 */
export interface PolishedVoiceTranscriptView {
  attachmentIndex: number;
  status: Exclude<TranscriptStatus, "processing">;
  polishedText: string | null;
  textKind: "polished" | "raw" | null;
  provider: string;
  model: string;
  errorCode: string | null;
  completedAt: string | null;
}

export function toPolishedVoiceTranscriptView(
  transcript: MessageVoiceTranscript,
): PolishedVoiceTranscriptView {
  return {
    attachmentIndex: transcript.attachmentIndex,
    status: transcript.status,
    polishedText:
      transcript.status === "succeeded" && transcript.textKind === "polished"
        ? transcript.text
        : null,
    textKind: transcript.textKind,
    provider: transcript.provider,
    model: transcript.model,
    errorCode: transcript.errorCode,
    completedAt: transcript.completedAt,
  };
}

export interface TranscriptSource {
  messageId: string;
}

export type TranscriptClaim =
  | { status: "claimed"; id: string; leaseToken: string; attemptCount: number }
  | {
      status: "existing";
      row: StoredTranscript;
    }
  | { status: "busy" };

export interface StoredTranscript {
  id: string;
  status: TranscriptStatus;
  text: string | null;
  textKind: "polished" | "raw" | null;
  provider: string;
  model: string;
  requestId: string | null;
  usage: AsrUsage | null;
  errorCode: string | null;
  attemptCount: number;
  audioFormat: string | null;
  audioBytes: number | null;
}

interface Row {
  id: string;
  status: TranscriptStatus;
  text: string | null;
  text_kind: "polished" | "raw" | null;
  provider: string;
  model: string;
  request_id: string | null;
  usage: AsrUsage | null;
  error_code: string | null;
  attempt_count: number;
  audio_format: string | null;
  audio_bytes: number | null;
}

const columns =
  "id,status,text,text_kind,provider,model,request_id,usage,error_code,attempt_count,audio_format,audio_bytes";

function stored(row: Row): StoredTranscript {
  return {
    id: row.id,
    status: row.status,
    text: row.text,
    textKind: row.text_kind,
    provider: row.provider,
    model: row.model,
    requestId: row.request_id,
    usage: row.usage,
    errorCode: row.error_code,
    attemptCount: row.attempt_count,
    audioFormat: row.audio_format,
    audioBytes: row.audio_bytes,
  };
}

/** Readable = same visibility rules the archive uses for model context. */
const readableMessage = `c.enabled AND c.deleted_at IS NULL AND m.content_redacted_at IS NULL
  AND m.revision_state='active'`;

export class TranscriptRepository {
  constructor(readonly pool: Pool) {}

  /** Resolves the archived message only if it is readable and still holds the attachment. */
  async findSource(input: {
    provider: string;
    providerChatId: string;
    providerMessageId: string;
    providerAttachmentId: string;
  }): Promise<TranscriptSource | null> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT m.id FROM messages m JOIN chats c ON c.id=m.chat_id
       WHERE m.provider=$1 AND c.provider_chat_id=$2 AND m.provider_message_id=$3
       AND ${readableMessage}
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.attachments) a
                   WHERE a->>'providerAttachmentId'=$4)`,
      [
        input.provider,
        input.providerChatId,
        input.providerMessageId,
        input.providerAttachmentId,
      ],
    );
    const id = result.rows[0]?.id;
    return id === undefined ? null : { messageId: id };
  }

  /**
   * One processing owner per (message, attachment, configuration). Failed rows
   * and expired leases can be taken over; finished results are returned as-is.
   */
  async claim(input: {
    messageId: string;
    providerAttachmentId: string;
    attachmentIndex: number;
    fingerprint: string;
    asrProviderId: string;
    provider: string;
    model: string;
    leaseMs: number;
  }): Promise<TranscriptClaim> {
    const token = randomUUID();
    const claimed = await this.pool.query<{
      id: string;
      attempt_count: number;
    }>(
      `INSERT INTO message_audio_transcripts
         (id,message_id,provider_attachment_id,attachment_index,config_fingerprint,status,
          provider,model,attempt_count,lease_token,lease_expires_at,asr_provider_id)
       VALUES ($1,$2,$3,$4,$5,'processing',$6,$7,1,$8,now()+($9::int*interval '1 millisecond'),$10)
       ON CONFLICT (message_id,provider_attachment_id,config_fingerprint) DO UPDATE SET
         status='processing',text=NULL,text_kind=NULL,error_code=NULL,request_id=NULL,usage=NULL,
         attempt_count=LEAST(message_audio_transcripts.attempt_count+1,100),
         lease_token=EXCLUDED.lease_token,lease_expires_at=EXCLUDED.lease_expires_at,
         completed_at=NULL,updated_at=now()
       WHERE message_audio_transcripts.status='failed'
          OR (message_audio_transcripts.status='processing'
              AND message_audio_transcripts.lease_expires_at<now())
       RETURNING id,attempt_count`,
      [
        randomUUID(),
        input.messageId,
        input.providerAttachmentId,
        input.attachmentIndex,
        input.fingerprint,
        input.provider,
        input.model,
        token,
        input.leaseMs,
        input.asrProviderId,
      ],
    );
    const row = claimed.rows[0];
    if (row)
      return {
        status: "claimed",
        id: row.id,
        leaseToken: token,
        attemptCount: row.attempt_count,
      };
    const existing = await this.pool.query<Row>(
      `SELECT ${columns} FROM message_audio_transcripts
       WHERE message_id=$1 AND provider_attachment_id=$2 AND config_fingerprint=$3`,
      [input.messageId, input.providerAttachmentId, input.fingerprint],
    );
    const found = existing.rows[0];
    if (!found) return { status: "busy" };
    return found.status === "processing"
      ? { status: "busy" }
      : { status: "existing", row: stored(found) };
  }

  async complete(input: {
    id: string;
    leaseToken: string;
    status: "succeeded" | "no-speech";
    text: string | null;
    textKind: "polished" | "raw" | null;
    audioContentHash: string;
    audioFormat: string;
    audioBytes: number;
    requestId: string | null;
    usage: AsrUsage | null;
    durationMs: number;
  }): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE message_audio_transcripts SET status=$3,text=$4,text_kind=$5,
         audio_content_hash=$6,audio_format=$7,audio_bytes=$8,request_id=$9,usage=$10::jsonb,
         duration_ms=$11,error_code=NULL,lease_token=NULL,lease_expires_at=NULL,
         completed_at=now(),updated_at=now()
       WHERE id=$1 AND lease_token=$2 AND status='processing'`,
      [
        input.id,
        input.leaseToken,
        input.status,
        input.text,
        input.textKind,
        input.audioContentHash,
        input.audioFormat,
        input.audioBytes,
        input.requestId,
        input.usage === null ? null : JSON.stringify(input.usage),
        input.durationMs,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async fail(input: {
    id: string;
    leaseToken: string;
    errorCode: string;
    durationMs: number;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE message_audio_transcripts SET status='failed',error_code=$3,duration_ms=$4,
         lease_token=NULL,lease_expires_at=NULL,completed_at=now(),updated_at=now()
       WHERE id=$1 AND lease_token=$2 AND status='processing'`,
      [input.id, input.leaseToken, input.errorCode, input.durationMs],
    );
  }

  /**
   * Finished transcripts for readable messages, newest configuration result per
   * attachment. Never triggers recognition; reading history is free.
   */
  async listForProviderMessageIds(
    providerMessageIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly MessageVoiceTranscript[]>> {
    const map = new Map<string, MessageVoiceTranscript[]>();
    if (providerMessageIds.length === 0) return map;
    const result = await this.pool.query<{
      provider_message_id: string;
      attachment_index: number;
      provider_attachment_id: string;
      status: Exclude<TranscriptStatus, "processing">;
      text: string | null;
      text_kind: "polished" | "raw" | null;
      provider: string;
      model: string;
      error_code: string | null;
      completed_at: Date | null;
    }>(
      `SELECT DISTINCT ON (t.message_id,t.provider_attachment_id)
         m.provider_message_id,t.attachment_index,t.provider_attachment_id,t.status,t.text,
         t.text_kind,t.provider,t.model,t.error_code,t.completed_at
       FROM message_audio_transcripts t
       JOIN messages m ON m.id=t.message_id JOIN chats c ON c.id=m.chat_id
       WHERE m.provider_message_id=ANY($1::text[]) AND t.status<>'processing' AND ${readableMessage}
       ORDER BY t.message_id,t.provider_attachment_id,
         (t.status IN ('succeeded','no-speech')) DESC,t.completed_at DESC NULLS LAST`,
      [[...new Set(providerMessageIds)]],
    );
    for (const row of result.rows) {
      const list = map.get(row.provider_message_id) ?? [];
      list.push({
        providerMessageId: row.provider_message_id,
        attachmentIndex: row.attachment_index,
        providerAttachmentId: row.provider_attachment_id,
        status: row.status,
        text: row.text,
        textKind: row.text_kind,
        provider: row.provider,
        model: row.model,
        errorCode: row.error_code,
        completedAt: row.completed_at?.toISOString() ?? null,
      });
      map.set(row.provider_message_id, list);
    }
    for (const list of map.values())
      list.sort((a, b) => a.attachmentIndex - b.attachmentIndex);
    return map;
  }

  /**
   * Finished transcripts keyed by internal archive message UUID. Prefers
   * succeeded polished rows when multiple ASR configurations exist for the
   * same attachment. Never triggers recognition.
   */
  async listForMessageIds(
    messageIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly PolishedVoiceTranscriptView[]>> {
    const map = new Map<string, PolishedVoiceTranscriptView[]>();
    if (messageIds.length === 0) return map;
    const result = await this.pool.query<{
      message_id: string;
      provider_message_id: string;
      attachment_index: number;
      provider_attachment_id: string;
      status: Exclude<TranscriptStatus, "processing">;
      text: string | null;
      text_kind: "polished" | "raw" | null;
      provider: string;
      model: string;
      error_code: string | null;
      completed_at: Date | null;
    }>(
      `SELECT DISTINCT ON (t.message_id,t.provider_attachment_id)
         t.message_id,m.provider_message_id,t.attachment_index,t.provider_attachment_id,
         t.status,t.text,t.text_kind,t.provider,t.model,t.error_code,t.completed_at
       FROM message_audio_transcripts t
       JOIN messages m ON m.id=t.message_id JOIN chats c ON c.id=m.chat_id
       WHERE t.message_id=ANY($1::uuid[]) AND t.status<>'processing' AND ${readableMessage}
       ORDER BY t.message_id,t.provider_attachment_id,
         (t.status='succeeded' AND t.text_kind='polished') DESC,
         (t.status IN ('succeeded','no-speech')) DESC,
         t.completed_at DESC NULLS LAST`,
      [[...new Set(messageIds)]],
    );
    for (const row of result.rows) {
      const list = map.get(row.message_id) ?? [];
      list.push(
        toPolishedVoiceTranscriptView({
          providerMessageId: row.provider_message_id,
          attachmentIndex: row.attachment_index,
          providerAttachmentId: row.provider_attachment_id,
          status: row.status,
          text: row.text,
          textKind: row.text_kind,
          provider: row.provider,
          model: row.model,
          errorCode: row.error_code,
          completedAt: row.completed_at?.toISOString() ?? null,
        }),
      );
      map.set(row.message_id, list);
    }
    for (const list of map.values())
      list.sort((a, b) => a.attachmentIndex - b.attachmentIndex);
    return map;
  }
}
