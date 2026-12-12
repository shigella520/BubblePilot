import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";

import { hashJson } from "../shared/canonical-json.js";
import type { SettingsCipher } from "../shared/settings-cipher.js";
import { AsrError, type AsrErrorCode, type AsrProvider } from "./asr-types.js";
import {
  DashScopeAsrProvider,
  dashScopeDefaultModel,
  dashScopeEndpointUrl,
  dashScopeRequestFormats,
  type DashScopeRequestFormat,
} from "./dashscope-asr-provider.js";

/** Bumped whenever request mapping or audio preparation changes the result. */
export const asrProcessingVersion = "asr-processing-v1";
export const asrProtocols = ["dashscope"] as const;
export type AsrProtocol = (typeof asrProtocols)[number];
export const asrProviderDefaults = {
  protocol: "dashscope" as AsrProtocol,
  endpoint: "https://dashscope.aliyuncs.com",
  model: dashScopeDefaultModel,
  requestFormat: "auto" as DashScopeRequestFormat,
  polish: true,
  requestTimeoutMs: 30_000,
  maxAudioBytes: 10_485_760,
};

/** Admin-facing view. Never contains the API key. */
export interface AsrProviderView {
  id: string;
  name: string;
  protocol: AsrProtocol;
  endpoint: string;
  model: string;
  requestFormat: DashScopeRequestFormat;
  apiKeyConfigured: boolean;
  polish: boolean;
  requestTimeoutMs: number;
  maxAudioBytes: number;
  vocabulary: readonly string[];
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AsrProviderRuntime extends Omit<
  AsrProviderView,
  "apiKeyConfigured" | "createdAt" | "updatedAt"
> {
  apiKey: string;
}

export interface AsrConnectionTestResult {
  status: "connected" | "failed";
  durationMs: number;
  code: AsrErrorCode | null;
  message: string;
}

const endpointSchema = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine(
    (value) => {
      try {
        dashScopeEndpointUrl(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: "The endpoint must be an https URL without credentials." },
  )
  .transform((value) => new URL(value).origin);

const providerFields = {
  name: z.string().trim().min(1).max(100),
  protocol: z.enum(asrProtocols),
  endpoint: endpointSchema,
  model: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._:/-]+$/u, "Model names use letters, digits and ._:/-"),
  requestFormat: z.enum(dashScopeRequestFormats).default("auto"),
  polish: z.boolean(),
  requestTimeoutMs: z.number().int().min(5_000).max(120_000),
  maxAudioBytes: z.number().int().min(65_536).max(20_971_520),
  vocabulary: z.array(z.string().trim().min(1).max(30)).max(50).default([]),
  enabled: z.boolean(),
};

export const asrProviderCreateSchema = z
  .object({ ...providerFields, apiKey: z.string().trim().min(1).max(4_096) })
  .strict();
export const asrProviderUpdateSchema = z
  .object({
    ...providerFields,
    apiKey: z.string().trim().min(1).max(4_096).optional(),
    expectedVersion: z.number().int().positive(),
  })
  .strict();
export type AsrProviderCreate = z.input<typeof asrProviderCreateSchema>;
export type AsrProviderUpdate = z.input<typeof asrProviderUpdateSchema>;

interface Row {
  id: string;
  name: string;
  protocol: AsrProtocol;
  endpoint: string;
  model: string;
  request_format: DashScopeRequestFormat;
  encrypted_api_key: string;
  polish: boolean;
  request_timeout_ms: number;
  max_audio_bytes: number;
  vocabulary: unknown;
  enabled: boolean;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const columns =
  "id,name,protocol,endpoint,model,request_format,encrypted_api_key,polish,request_timeout_ms,max_audio_bytes,vocabulary,enabled,version,created_at,updated_at";

function view(row: Row): AsrProviderView {
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    endpoint: row.endpoint,
    model: row.model,
    requestFormat: row.request_format,
    apiKeyConfigured: row.encrypted_api_key.length > 0,
    polish: row.polish,
    requestTimeoutMs: row.request_timeout_ms,
    maxAudioBytes: row.max_audio_bytes,
    vocabulary: Array.isArray(row.vocabulary)
      ? row.vocabulary.filter((t): t is string => typeof t === "string")
      : [],
    enabled: row.enabled,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export type AsrProviderMutation =
  | { status: "ok"; value: AsrProviderView }
  | { status: "not-found" }
  | { status: "conflict" }
  | { status: "duplicate-name" }
  | { status: "in-use" };

function uniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

/**
 * Administrator-defined speech recognition services, managed like AI
 * providers. Endpoint, model and options are data; `protocol` picks the
 * application adapter. Keys are encrypted at rest and never returned.
 */
export class AsrProviderService {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: SettingsCipher,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {}

  async list(): Promise<AsrProviderView[]> {
    const result = await this.pool.query<Row>(
      `SELECT ${columns} FROM asr_providers WHERE deleted_at IS NULL ORDER BY LOWER(name),id`,
    );
    return result.rows.map(view);
  }

  private async row(id: string): Promise<Row | null> {
    const result = await this.pool.query<Row>(
      `SELECT ${columns} FROM asr_providers WHERE id=$1 AND deleted_at IS NULL`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  async create(input: AsrProviderCreate): Promise<AsrProviderMutation> {
    const parsed = asrProviderCreateSchema.parse(input);
    try {
      const result = await this.pool.query<Row>(
        `INSERT INTO asr_providers (id,name,protocol,endpoint,model,encrypted_api_key,polish,
           request_timeout_ms,max_audio_bytes,vocabulary,enabled,request_format)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) RETURNING ${columns}`,
        [
          randomUUID(),
          parsed.name,
          parsed.protocol,
          parsed.endpoint,
          parsed.model,
          this.cipher.encrypt(parsed.apiKey),
          parsed.polish,
          parsed.requestTimeoutMs,
          parsed.maxAudioBytes,
          JSON.stringify([...new Set(parsed.vocabulary)]),
          parsed.enabled,
          parsed.requestFormat,
        ],
      );
      return { status: "ok", value: view(result.rows[0]!) };
    } catch (error) {
      if (uniqueViolation(error)) return { status: "duplicate-name" };
      throw error;
    }
  }

  async update(
    id: string,
    input: AsrProviderUpdate,
  ): Promise<AsrProviderMutation> {
    const parsed = asrProviderUpdateSchema.parse(input);
    try {
      const result = await this.pool.query<Row>(
        `UPDATE asr_providers SET name=$2,protocol=$3,endpoint=$4,model=$5,
           encrypted_api_key=COALESCE($6,encrypted_api_key),polish=$7,request_timeout_ms=$8,
           max_audio_bytes=$9,vocabulary=$10::jsonb,enabled=$11,request_format=$13,
           version=version+1,updated_at=now()
         WHERE id=$1 AND deleted_at IS NULL AND version=$12 RETURNING ${columns}`,
        [
          id,
          parsed.name,
          parsed.protocol,
          parsed.endpoint,
          parsed.model,
          parsed.apiKey === undefined
            ? null
            : this.cipher.encrypt(parsed.apiKey),
          parsed.polish,
          parsed.requestTimeoutMs,
          parsed.maxAudioBytes,
          JSON.stringify([...new Set(parsed.vocabulary)]),
          parsed.enabled,
          parsed.expectedVersion,
          parsed.requestFormat,
        ],
      );
      const row = result.rows[0];
      if (row) return { status: "ok", value: view(row) };
      return (await this.row(id)) === null
        ? { status: "not-found" }
        : { status: "conflict" };
    } catch (error) {
      if (uniqueViolation(error)) return { status: "duplicate-name" };
      throw error;
    }
  }

  /** Soft delete; refused while any live or draft workflow still selects it. */
  async remove(id: string): Promise<{ status: "ok" | "not-found" | "in-use" }> {
    const used = await this.pool.query(
      `SELECT 1 FROM workflows WHERE deleted_at IS NULL
         AND (jsonb_path_exists(definition,'$.nodes[*].config.asrProviderId ? (@ == $id)',jsonb_build_object('id',$1::text))
           OR (draft_definition IS NOT NULL AND jsonb_path_exists(draft_definition,'$.nodes[*].config.asrProviderId ? (@ == $id)',jsonb_build_object('id',$1::text))))
       LIMIT 1`,
      [id],
    );
    if ((used.rowCount ?? 0) > 0) return { status: "in-use" };
    const result = await this.pool.query(
      "UPDATE asr_providers SET deleted_at=now(),enabled=false,updated_at=now() WHERE id=$1 AND deleted_at IS NULL",
      [id],
    );
    return { status: (result.rowCount ?? 0) > 0 ? "ok" : "not-found" };
  }

  /** Decrypted runtime settings, or null when missing or deleted. */
  async resolve(id: string): Promise<AsrProviderRuntime | null> {
    const row = await this.row(id);
    if (row === null) return null;
    const { apiKeyConfigured, createdAt, updatedAt, ...rest } = view(row);
    void apiKeyConfigured;
    void createdAt;
    void updatedAt;
    return { ...rest, apiKey: this.cipher.decrypt(row.encrypted_api_key) };
  }

  async usable(id: string): Promise<boolean> {
    const row = await this.row(id);
    return row !== null && row.enabled && row.encrypted_api_key.length > 0;
  }

  adapter(settings: AsrProviderRuntime): AsrProvider {
    switch (settings.protocol) {
      case "dashscope":
        return new DashScopeAsrProvider({
          endpoint: settings.endpoint,
          model: settings.model,
          requestFormat: settings.requestFormat,
          apiKey: settings.apiKey,
          timeoutMs: settings.requestTimeoutMs,
          fetch: this.fetchImplementation,
        });
    }
  }

  /** Everything that can change a stored result for the same audio. */
  fingerprint(settings: AsrProviderRuntime): string {
    return hashJson({
      processingVersion: asrProcessingVersion,
      providerId: settings.id,
      protocol: settings.protocol,
      endpoint: settings.endpoint,
      model: settings.model,
      requestFormat: settings.requestFormat,
      polish: settings.polish,
      vocabulary: [...settings.vocabulary].sort(),
    });
  }

  /**
   * Sends one second of silence. "No speech" is the expected answer and proves
   * that the key, endpoint region and model are accepted.
   */
  async test(id: string): Promise<AsrConnectionTestResult | null> {
    const settings = await this.resolve(id);
    if (settings === null) return null;
    const startedAt = Date.now();
    try {
      const result = await this.adapter(settings).transcribe({
        audio: { bytes: silentProbeWav(), format: "wav", contentHash: "probe" },
        polish: settings.polish,
        signal: AbortSignal.timeout(settings.requestTimeoutMs + 1_000),
      });
      return {
        status: "connected",
        durationMs: Date.now() - startedAt,
        code: null,
        message:
          result.status === "no-speech"
            ? "语音识别服务连接成功（静音探针返回无语音）。"
            : "语音识别服务连接成功。",
      };
    } catch (error) {
      const asr =
        error instanceof AsrError
          ? error
          : new AsrError("ASR_CONNECTION_FAILED", { cause: error });
      return {
        status: "failed",
        durationMs: Date.now() - startedAt,
        code: asr.code,
        message: asr.message,
      };
    }
  }
}

/** One second of 16 kHz mono PCM silence: proves key, endpoint and model without user audio. */
export function silentProbeWav(): Uint8Array {
  const samples = 16_000;
  const data = samples * 2;
  const buffer = Buffer.alloc(44 + data);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + data, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16_000, 24);
  buffer.writeUInt32LE(32_000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(data, 40);
  return new Uint8Array(buffer);
}
