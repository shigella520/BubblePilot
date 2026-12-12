import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PostgresArchiveRepository } from "../modules/archive/postgres-archive-repository.js";
import { BlueBubblesWebhookAdapter } from "../modules/integrations/bluebubbles/webhook-adapter.js";
import type { MessageEnvelope } from "../modules/ingestion/message-envelope.js";
import { SettingsCipher } from "../modules/shared/settings-cipher.js";
import {
  AsrProviderService,
  silentProbeWav,
} from "../modules/speech/asr-providers.js";
import { TranscriptRepository } from "../modules/speech/transcript-repository.js";
import { TranscriptionService } from "../modules/speech/transcription-service.js";
import { newMessageWebhook } from "./fixtures/bluebubbles.js";

const url = process.env.TEST_DATABASE_URL;

describe.runIf(!!url)("voice transcription persistence (PostgreSQL)", () => {
  let archive: PostgresArchiveRepository;
  let pool: Pool;
  let providers: AsrProviderService;
  let providerId: string;
  let transcripts: TranscriptRepository;
  const vendorCalls = vi.fn();
  let vendorText = "明天9点提醒我开会。";
  let vendorDelayMs = 0;

  const vendorFetch = (async () => {
    vendorCalls();
    if (vendorDelayMs) await new Promise((r) => setTimeout(r, vendorDelayMs));
    return new Response(
      JSON.stringify({
        request_id: `req-${randomUUID()}`,
        output: { text: vendorText },
        usage: { total_tokens: 70 },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const downloads = vi.fn();
  const downloader = {
    download: () => {
      downloads();
      return Promise.resolve(new Response(silentProbeWav()));
    },
  };
  let service: TranscriptionService;

  async function voiceMessage(): Promise<{
    envelope: MessageEnvelope;
    messageId: string;
  }> {
    const base = newMessageWebhook({
      messageGuid: `fictional-voice-${randomUUID()}`,
      chatGuid: `iMessage;+;fictional-voice-${randomUUID()}`,
      text: null,
    });
    const payload = {
      ...base,
      data: { ...base.data, attachments: [] as unknown[] },
    };
    payload.data.attachments = [
      {
        guid: `fictional-audio-${randomUUID()}`,
        mimeType: "audio/x-caf",
        transferName: "Audio Message.caf",
        totalBytes: 32_044,
      },
    ];
    const normalized = new BlueBubblesWebhookAdapter().normalize(
      payload,
      randomUUID(),
    );
    if (normalized.kind !== "message") throw new Error("Invalid fixture");
    const saved = await archive.ingestMessage(normalized.envelope, true);
    await pool.query(
      "UPDATE chats SET enabled=true FROM messages m WHERE m.chat_id=chats.id AND m.id=$1",
      [saved.messageId],
    );
    return { envelope: normalized.envelope, messageId: saved.messageId! };
  }

  const input = (envelope: MessageEnvelope) => ({
    asrProviderId: providerId,
    provider: envelope.provider,
    providerChatId: envelope.chat.providerChatId,
    providerMessageId: envelope.message.providerMessageId,
    attachment: envelope.message.attachments[0]!,
    attachmentIndex: 0,
    signal: new AbortController().signal,
  });

  beforeAll(async () => {
    archive = new PostgresArchiveRepository(url!);
    pool = new Pool({ connectionString: url });
    transcripts = new TranscriptRepository(pool);
    providers = new AsrProviderService(
      pool,
      new SettingsCipher("fictional-settings-key-for-tests-0001"),
      vendorFetch,
    );
    const created = await providers.create({
      name: `Fictional ASR ${randomUUID()}`,
      protocol: "dashscope",
      endpoint: "https://dashscope.example.test/some/path",
      model: "qwen-audio-3.1-asr-flash",
      apiKey: "sk-fictional-test-key",
      polish: true,
      requestTimeoutMs: 5_000,
      maxAudioBytes: 1_048_576,
      vocabulary: ["兰博", "兰博"],
      enabled: true,
    });
    if (created.status !== "ok") throw new Error("provider create failed");
    providerId = created.value.id;
    service = new TranscriptionService(providers, transcripts, downloader);
  });

  afterAll(async () => {
    await pool.query(
      "DELETE FROM message_audio_transcripts WHERE asr_provider_id IN (SELECT id FROM asr_providers WHERE name LIKE 'Fictional ASR %')",
    );
    await pool.query(
      "DELETE FROM asr_providers WHERE name LIKE 'Fictional ASR %'",
    );
    await pool.end();
    await archive.close?.();
  });

  it("stores user-entered settings with an encrypted key that is never returned", async () => {
    const row = await pool.query<{ encrypted_api_key: string }>(
      "SELECT encrypted_api_key FROM asr_providers WHERE id=$1",
      [providerId],
    );
    expect(row.rows[0]!.encrypted_api_key).not.toContain("sk-fictional");
    const listed = (await providers.list()).find((p) => p.id === providerId)!;
    expect(listed).toMatchObject({
      endpoint: "https://dashscope.example.test",
      model: "qwen-audio-3.1-asr-flash",
      apiKeyConfigured: true,
      vocabulary: ["兰博"],
    });
    expect(JSON.stringify(listed)).not.toContain("sk-fictional");
  });

  it("supports optimistic updates, keeps the key when omitted and rejects duplicate names", async () => {
    const before = (await providers.list()).find((p) => p.id === providerId)!;
    const updated = await providers.update(providerId, {
      name: before.name,
      protocol: "dashscope",
      endpoint: before.endpoint,
      model: "qwen-audio-3.1-asr-flash",
      polish: true,
      requestTimeoutMs: 6_000,
      maxAudioBytes: before.maxAudioBytes,
      vocabulary: ["兰博"],
      enabled: true,
      expectedVersion: before.version,
    });
    expect(updated).toMatchObject({
      status: "ok",
      value: { requestTimeoutMs: 6_000, apiKeyConfigured: true },
    });
    expect(
      await providers.update(providerId, {
        name: before.name,
        protocol: "dashscope",
        endpoint: before.endpoint,
        model: before.model,
        polish: before.polish,
        requestTimeoutMs: before.requestTimeoutMs,
        maxAudioBytes: before.maxAudioBytes,
        vocabulary: [...before.vocabulary],
        enabled: before.enabled,
        expectedVersion: before.version,
      }),
    ).toEqual({ status: "conflict" });
    expect(
      await providers.create({
        name: before.name.toUpperCase(),
        protocol: "dashscope",
        endpoint: before.endpoint,
        model: "any-compatible-model",
        apiKey: "sk-fictional-2",
        polish: false,
        requestTimeoutMs: 5_000,
        maxAudioBytes: 1_048_576,
        vocabulary: [],
        enabled: true,
      }),
    ).toEqual({ status: "duplicate-name" });
    expect((await providers.resolve(providerId))?.apiKey).toBe(
      "sk-fictional-test-key",
    );
  });

  it("refuses to delete a provider selected by a workflow", async () => {
    const created = await providers.create({
      name: `Fictional ASR ${randomUUID()}`,
      protocol: "dashscope",
      endpoint: "https://dashscope.example.test",
      model: "qwen3-asr-flash",
      apiKey: "sk-fictional-3",
      polish: false,
      requestTimeoutMs: 5_000,
      maxAudioBytes: 1_048_576,
      vocabulary: [],
      enabled: true,
    });
    if (created.status !== "ok") throw new Error("create failed");
    const id = created.value.id;
    const workflowId = randomUUID();
    await pool.query(
      `INSERT INTO workflows (id,name,status,definition) VALUES ($1,$2,'draft',$3::jsonb)`,
      [
        workflowId,
        `Fictional voice workflow ${workflowId}`,
        JSON.stringify({
          nodes: [
            {
              id: "t",
              type: "transcribe-audio",
              config: { asrProviderId: id },
            },
          ],
        }),
      ],
    );
    expect(await providers.remove(id)).toEqual({ status: "in-use" });
    await pool.query("DELETE FROM workflows WHERE id=$1", [workflowId]);
    expect(await providers.remove(id)).toEqual({ status: "ok" });
    expect(await providers.usable(id)).toBe(false);
    expect(await providers.resolve(id)).toBeNull();
  });
  it("transcribes once, then reuses the stored result for retries", async () => {
    const { envelope } = await voiceMessage();
    vendorCalls.mockClear();
    const first = await service.transcribe(input(envelope));
    expect(first).toMatchObject({
      status: "succeeded",
      origin: "provider",
      text: "明天9点提醒我开会。",
      textKind: "polished",
      audioFormat: "wav",
    });
    const second = await service.transcribe(input(envelope));
    expect(second).toMatchObject({ status: "succeeded", origin: "reused" });
    expect(vendorCalls).toHaveBeenCalledTimes(1);
    const history = await transcripts.listForProviderMessageIds([
      envelope.message.providerMessageId,
    ]);
    expect(history.get(envelope.message.providerMessageId)).toEqual([
      expect.objectContaining({
        status: "succeeded",
        text: "明天9点提醒我开会。",
        attachmentIndex: 0,
      }),
    ]);
  });

  it("lets only one concurrent execution call the vendor", async () => {
    const { envelope } = await voiceMessage();
    vendorCalls.mockClear();
    vendorDelayMs = 300;
    try {
      const results = await Promise.all([
        service.transcribe(input(envelope)),
        service.transcribe(input(envelope)),
        service.transcribe(input(envelope)),
      ]);
      expect(vendorCalls).toHaveBeenCalledTimes(1);
      expect(results.map((r) => r.origin).sort()).toEqual([
        "provider",
        "reused",
        "reused",
      ]);
    } finally {
      vendorDelayMs = 0;
    }
  });

  it("drops derived text when the message is edited, retracted or redacted", async () => {
    const { envelope, messageId } = await voiceMessage();
    await service.transcribe(input(envelope));
    await pool.query(
      "UPDATE messages SET revision_state='retracted' WHERE id=$1",
      [messageId],
    );
    const count = await pool.query<{ n: string }>(
      "SELECT count(*)::text n FROM message_audio_transcripts WHERE message_id=$1",
      [messageId],
    );
    expect(count.rows[0]!.n).toBe("0");
    await expect(service.transcribe(input(envelope))).rejects.toMatchObject({
      code: "ASR_SOURCE_UNAVAILABLE",
    });
  });

  it("refuses attachments that do not belong to the readable message", async () => {
    const { envelope } = await voiceMessage();
    downloads.mockClear();
    await expect(
      service.transcribe({
        ...input(envelope),
        attachment: {
          ...envelope.message.attachments[0]!,
          providerAttachmentId: "fictional-foreign-attachment",
        },
      }),
    ).rejects.toMatchObject({ code: "ASR_SOURCE_UNAVAILABLE" });
    expect(downloads).not.toHaveBeenCalled();
  });

  it("records failures and allows a later retry to take over", async () => {
    const { envelope, messageId } = await voiceMessage();
    vendorText = " ";
    await expect(service.transcribe(input(envelope))).rejects.toMatchObject({
      code: "ASR_RESPONSE_INVALID",
    });
    const failed = await pool.query<{ status: string; error_code: string }>(
      "SELECT status,error_code FROM message_audio_transcripts WHERE message_id=$1",
      [messageId],
    );
    expect(failed.rows[0]).toEqual({
      status: "failed",
      error_code: "ASR_RESPONSE_INVALID",
    });
    vendorText = "第二次成功";
    await expect(service.transcribe(input(envelope))).resolves.toMatchObject({
      status: "succeeded",
      text: "第二次成功",
      attemptCount: 2,
    });
    vendorText = "明天9点提醒我开会。";
  });

  it("enforces the byte limit before calling the vendor", async () => {
    const { envelope } = await voiceMessage();
    vendorCalls.mockClear();
    await expect(
      service.transcribe({
        ...input(envelope),
        attachment: { ...envelope.message.attachments[0]!, sizeBytes: 5e7 },
      }),
    ).rejects.toMatchObject({ code: "ASR_AUDIO_TOO_LARGE" });
    expect(vendorCalls).not.toHaveBeenCalled();
  });
});
