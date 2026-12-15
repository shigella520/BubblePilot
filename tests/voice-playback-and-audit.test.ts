import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApplication } from "../app/application.js";
import type { AppConfig } from "../app/config.js";
import {
  AttachmentError,
  type AttachmentDownloader,
} from "../modules/attachments/index.js";
import type { MessageAttachment } from "../modules/ingestion/message-envelope.js";
import {
  AsrError,
  type AsrProviderService,
  audioFormatMimeType,
  loadMessageAudioForPlayback,
  toPolishedVoiceTranscriptView,
  type PolishedVoiceTranscriptView,
} from "../modules/speech/index.js";
import type { WorkflowExecutionRecord } from "../modules/workflow/workflow-repository.js";
import {
  buildVoiceEntries,
  isAudioAttachment,
  transcriptionNodeSummary,
  transcriptionOriginLabel,
  transcriptionStatusLabel,
} from "../apps/web/src/utils/voice-message.js";
import { InMemoryArchiveRepository } from "./support/in-memory-archive-repository.js";

const webhookSecret = "fictional-webhook-secret-32-chars-long";
const apiAccessToken = "fictional-api-access-token-32-chars-long";
const monitoredChatId = "iMessage;-;fictional-voice-chat";

const config: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 8080,
  databaseUrl: "postgresql://unused.example.test/bubblepilot",
  databaseQueryTimeoutMs: 30_000,
  apiAccessToken,
  settingsEncryptionKey: "fictional-settings-encryption-key-32-chars",
  loginPasswordHash: "scrypt$16384$8$1$fictional-salt$fictional-key",
  sensitiveOperationPasswordHash:
    "scrypt$16384$8$1$fictional-salt$fictional-key",
  adminSessionTtlSeconds: 43_200,
  sensitiveOperationTtlSeconds: 300,
  sessionCookieSecure: "auto",
  blueBubblesWebhookSecret: webhookSecret,
  blueBubblesServerUrl: "https://bluebubbles.example.test",
  blueBubblesAccessToken: "fictional-bluebubbles-token",
  blueBubblesSendMethod: "private-api",
  blueBubblesRequestTimeoutMs: 30_000,
  blueBubblesReconcileMode: "off",
  monitoredChatIds: new Set([monitoredChatId]),
  messageRetentionDays: 90,
  webhookBodyLimitBytes: 1_048_576,
  rateLimitWindowSeconds: 60,
  adminRateLimitMax: 600,
  webhookRateLimitMax: 300,
  workflowMaxConcurrency: 4,
  workflowQueueCapacity: 64,
  workflowQueueWaitMs: 30_000,
  staleRetrySeconds: 300,
  logLevel: "silent",
};

const sampleMp3Bytes = Buffer.from([
  0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90,
  0x64, 0x00, 0x00,
]);
const sampleCafBytes = Buffer.from([
  0x63, 0x61, 0x66, 0x66, 0x00, 0x01, 0x00, 0x00, 0x64, 0x65, 0x73, 0x63,
]);
const voiceAttachment: MessageAttachment = {
  providerAttachmentId: "fictional-voice-att-1",
  mimeType: "audio/x-caf",
  fileName: "Audio Message.caf",
  sizeBytes: 128,
};

function responseFromBytes(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "content-type": "application/octet-stream" },
  });
}

describe("voice transcript projection and playback loader", () => {
  it("exposes polishedText only for succeeded polished transcripts", () => {
    const polished = toPolishedVoiceTranscriptView({
      providerMessageId: "fictional-msg-1",
      attachmentIndex: 0,
      providerAttachmentId: "fictional-att-1",
      status: "succeeded",
      text: "明天九点提醒我开会。",
      textKind: "polished",
      provider: "dashscope",
      model: "qwen-audio-3.1-asr-flash",
      errorCode: null,
      completedAt: "2026-12-15T10:00:00.000Z",
    });
    expect(polished).toEqual({
      attachmentIndex: 0,
      status: "succeeded",
      polishedText: "明天九点提醒我开会。",
      textKind: "polished",
      provider: "dashscope",
      model: "qwen-audio-3.1-asr-flash",
      errorCode: null,
      completedAt: "2026-12-15T10:00:00.000Z",
    });

    const raw = toPolishedVoiceTranscriptView({
      providerMessageId: "fictional-msg-1",
      attachmentIndex: 0,
      providerAttachmentId: "fictional-att-1",
      status: "succeeded",
      text: "明天，嗯，九点提醒我开会",
      textKind: "raw",
      provider: "dashscope",
      model: "qwen3-asr-flash",
      errorCode: null,
      completedAt: "2026-12-15T10:00:00.000Z",
    });
    expect(raw.polishedText).toBeNull();
    expect(raw.textKind).toBe("raw");

    const noSpeech = toPolishedVoiceTranscriptView({
      providerMessageId: "fictional-msg-1",
      attachmentIndex: 0,
      providerAttachmentId: "fictional-att-1",
      status: "no-speech",
      text: null,
      textKind: null,
      provider: "dashscope",
      model: "qwen-audio-3.1-asr-flash",
      errorCode: null,
      completedAt: "2026-12-15T10:00:00.000Z",
    });
    expect(noSpeech.polishedText).toBeNull();
    expect(noSpeech.status).toBe("no-speech");
  });

  it("maps sniffed audio formats to HTTP MIME types", () => {
    expect(audioFormatMimeType("mp3")).toBe("audio/mpeg");
    expect(audioFormatMimeType("m4a")).toBe("audio/mp4");
    expect(audioFormatMimeType("caf")).toBe("audio/x-caf");
    expect(audioFormatMimeType("wav")).toBe("audio/wav");
  });

  it("prefers compatible rendition (original=false) and falls back to original=true", async () => {
    const calls: boolean[] = [];
    const compatibleDownloader: AttachmentDownloader = {
      download: vi.fn<AttachmentDownloader["download"]>(
        (_id, _signal, options) => {
          calls.push(options?.original !== false);
          return Promise.resolve(responseFromBytes(sampleMp3Bytes));
        },
      ),
    };
    const compatible = await loadMessageAudioForPlayback(
      compatibleDownloader,
      voiceAttachment,
      new AbortController().signal,
    );
    expect(calls).toEqual([false]);
    expect(compatible.format).toBe("mp3");
    expect(compatible.mimeType).toBe("audio/mpeg");

    const fallbackCalls: boolean[] = [];
    const fallbackDownloader: AttachmentDownloader = {
      download: vi.fn<AttachmentDownloader["download"]>(
        (_id, _signal, options) => {
          const isOriginal = options?.original !== false;
          fallbackCalls.push(isOriginal);
          if (!isOriginal) {
            return Promise.reject(
              new AttachmentError("ATTACHMENT_DOWNLOAD_FAILED"),
            );
          }
          return Promise.resolve(responseFromBytes(sampleCafBytes));
        },
      ),
    };
    const fallback = await loadMessageAudioForPlayback(
      fallbackDownloader,
      voiceAttachment,
      new AbortController().signal,
    );
    expect(fallbackCalls).toEqual([false, true]);
    expect(fallback.format).toBe("caf");
    expect(fallback.mimeType).toBe("audio/x-caf");
  });

  it("does not fall back when attachment is unavailable and rejects non-audio payloads", async () => {
    const unavailableDownload = vi.fn<AttachmentDownloader["download"]>(() =>
      Promise.reject(new AttachmentError("ATTACHMENT_UNAVAILABLE")),
    );
    const unavailableDownloader: AttachmentDownloader = {
      download: unavailableDownload,
    };
    await expect(
      loadMessageAudioForPlayback(
        unavailableDownloader,
        voiceAttachment,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "ASR_SOURCE_UNAVAILABLE" });
    expect(unavailableDownload).toHaveBeenCalledTimes(1);

    const bogusDownloader: AttachmentDownloader = {
      download: vi.fn<AttachmentDownloader["download"]>(() =>
        Promise.resolve(responseFromBytes(Buffer.from("not-an-audio-file"))),
      ),
    };
    await expect(
      loadMessageAudioForPlayback(
        bogusDownloader,
        voiceAttachment,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(AsrError);
  });
});

describe("voice playback and transcript HTTP routes", () => {
  let app: FastifyInstance | null = null;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it("serves polished transcripts on message search/detail/execution source and streams audio with Range support", async () => {
    const repository = new InMemoryArchiveRepository();
    const transcriptsByMessage = new Map<
      string,
      readonly PolishedVoiceTranscriptView[]
    >();
    const downloader: AttachmentDownloader = {
      download: vi.fn<AttachmentDownloader["download"]>(
        (_id, _signal, options) =>
          Promise.resolve(
            responseFromBytes(
              options?.original === false ? sampleMp3Bytes : sampleCafBytes,
            ),
          ),
      ),
    };

    const executionId = "00000000-0000-4000-8000-000000000e11";
    let storedExecution: WorkflowExecutionRecord | null = null;

    app = buildApplication(config, repository, {
      logger: false,
      speech: {
        providers: {} as AsrProviderService,
        transcripts: {
          listForMessageIds: (ids) => {
            const out = new Map<
              string,
              readonly PolishedVoiceTranscriptView[]
            >();
            for (const id of ids) {
              const items = transcriptsByMessage.get(id);
              if (items) out.set(id, items);
            }
            return Promise.resolve(out);
          },
        },
        audioDownloader: downloader,
      },
      workflow: {
        repository: {
          getExecution: (id: string) =>
            Promise.resolve(
              storedExecution && storedExecution.id === id
                ? storedExecution
                : null,
            ),
          listExecutionsForMessages: () => Promise.resolve([]),
          close: () => Promise.resolve(undefined),
        } as never,
        engine: {
          handleMessage: () =>
            Promise.resolve({
              activeTriggerCount: 0,
              matchedTriggerIds: [],
              executions: [],
            }),
          runtimeStatus: () => ({
            active: 0,
            queued: 0,
            maxConcurrency: 4,
            queueCapacity: 64,
          }),
        } as never,
      },
    });

    const ingest = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/bluebubbles",
      headers: { "x-bubblepilot-webhook-secret": webhookSecret },
      payload: {
        type: "new-message",
        data: {
          guid: "fictional-voice-msg-guid",
          text: "",
          isFromMe: false,
          dateCreated: Date.parse("2026-12-15T12:00:00.000Z"),
          handle: { address: "fictional-member@example.test" },
          chats: [
            { guid: monitoredChatId, displayName: "Fictional Voice Chat" },
          ],
          attachments: [
            {
              guid: "fictional-voice-att-guid",
              mimeType: "audio/x-caf",
              transferName: "Audio Message.caf",
              totalBytes: 128,
            },
            {
              guid: "fictional-photo-att-guid",
              mimeType: "image/jpeg",
              transferName: "photo.jpg",
              totalBytes: 2048,
            },
          ],
        },
      },
    });
    expect(ingest.statusCode).toBe(202);

    interface MessageListPayload {
      data: Array<{
        id: string;
        chatId: string;
        voiceTranscripts: PolishedVoiceTranscriptView[];
      }>;
    }
    interface SingleMessagePayload {
      data: {
        id: string;
        voiceTranscripts: PolishedVoiceTranscriptView[];
      };
    }
    interface ExecutionSourcePayload {
      data: {
        messageId: string;
        attachments: Array<{
          attachmentIndex: number;
          fileName: string | null;
          isAudio: boolean;
        }>;
        voiceTranscripts: PolishedVoiceTranscriptView[];
      };
    }

    const searchInitial = await app.inject({
      method: "GET",
      url: "/api/v1/messages/search",
      headers: { authorization: `Bearer ${apiAccessToken}` },
    });
    expect(searchInitial.statusCode).toBe(200);
    const archivedMessage = searchInitial.json<MessageListPayload>().data[0]!;

    transcriptsByMessage.set(archivedMessage.id, [
      toPolishedVoiceTranscriptView({
        providerMessageId: "fictional-voice-msg-guid",
        attachmentIndex: 0,
        providerAttachmentId: "fictional-voice-att-guid",
        status: "succeeded",
        text: "请帮我记一下周六上午九点出发。",
        textKind: "polished",
        provider: "dashscope",
        model: "qwen-audio-3.1-asr-flash",
        errorCode: null,
        completedAt: "2026-12-15T12:00:03.000Z",
      }),
    ]);

    storedExecution = {
      id: executionId,
      provider: "bluebubbles",
      externalEventId: "new-message:fictional-voice-msg-guid",
      sourceMessageId: archivedMessage.id,
      triggerId: "00000000-0000-4000-8000-000000000011",
      triggerName: "Fictional Voice Trigger",
      workflowId: "00000000-0000-4000-8000-000000000022",
      workflowName: "Fictional Bot",
      workflowVersion: 1,
      correlationId: "00000000-0000-4000-8000-000000000033",
      status: "succeeded",
      errorCode: null,
      errorSummary: null,
      retryable: false,
      recoveryAttempt: 0,
      nextRetryAt: null,
      retryOfExecutionId: null,
      startedAt: "2026-12-15T12:00:01.000Z",
      completedAt: "2026-12-15T12:00:04.000Z",
      createdAt: "2026-12-15T12:00:01.000Z",
      triggerEvent: null,
      targetChatId: archivedMessage.chatId,
      messageMatchSource: "voice",
      nodes: [],
      deliveries: [],
    } as unknown as WorkflowExecutionRecord;

    const searchWithTranscript = await app.inject({
      method: "GET",
      url: "/api/v1/messages/search",
      headers: { authorization: `Bearer ${apiAccessToken}` },
    });
    expect(searchWithTranscript.statusCode).toBe(200);
    expect(
      searchWithTranscript.json<MessageListPayload>().data[0]?.voiceTranscripts,
    ).toEqual([
      expect.objectContaining({
        attachmentIndex: 0,
        status: "succeeded",
        polishedText: "请帮我记一下周六上午九点出发。",
        textKind: "polished",
        model: "qwen-audio-3.1-asr-flash",
      }),
    ]);

    const chatMessages = await app.inject({
      method: "GET",
      url: `/api/v1/chats/${archivedMessage.chatId}/messages`,
      headers: { authorization: `Bearer ${apiAccessToken}` },
    });
    expect(chatMessages.statusCode).toBe(200);
    expect(
      chatMessages.json<MessageListPayload>().data[0]?.voiceTranscripts[0]
        ?.polishedText,
    ).toBe("请帮我记一下周六上午九点出发。");

    const singleMessage = await app.inject({
      method: "GET",
      url: `/api/v1/messages/${archivedMessage.id}`,
      headers: { authorization: `Bearer ${apiAccessToken}` },
    });
    expect(singleMessage.statusCode).toBe(200);
    expect(
      singleMessage.json<SingleMessagePayload>().data.voiceTranscripts[0]
        ?.polishedText,
    ).toBe("请帮我记一下周六上午九点出发。");

    const execSource = await app.inject({
      method: "GET",
      url: `/api/v1/executions/${executionId}/source-message`,
      headers: { authorization: `Bearer ${apiAccessToken}` },
    });
    expect(execSource.statusCode).toBe(200);
    expect(execSource.json<ExecutionSourcePayload>().data).toMatchObject({
      messageId: archivedMessage.id,
      attachments: [
        { attachmentIndex: 0, fileName: "Audio Message.caf", isAudio: true },
        { attachmentIndex: 1, fileName: "photo.jpg", isAudio: false },
      ],
      voiceTranscripts: [
        {
          attachmentIndex: 0,
          status: "succeeded",
          polishedText: "请帮我记一下周六上午九点出发。",
          textKind: "polished",
        },
      ],
    });

    const unauthAudio = await app.inject({
      method: "GET",
      url: `/api/v1/messages/${archivedMessage.id}/audio?attachmentIndex=0`,
    });
    expect(unauthAudio.statusCode).toBe(401);

    const fullAudio = await app.inject({
      method: "GET",
      url: `/api/v1/messages/${archivedMessage.id}/audio?attachmentIndex=0`,
      headers: { authorization: `Bearer ${apiAccessToken}` },
    });
    expect(fullAudio.statusCode).toBe(200);
    expect(fullAudio.headers["content-type"]).toBe("audio/mpeg");
    expect(fullAudio.headers["accept-ranges"]).toBe("bytes");
    expect(fullAudio.headers["cache-control"]).toBe("private, no-store");
    expect(fullAudio.headers["x-content-type-options"]).toBe("nosniff");
    expect(fullAudio.rawPayload).toEqual(sampleMp3Bytes);

    const partialAudio = await app.inject({
      method: "GET",
      url: `/api/v1/messages/${archivedMessage.id}/audio?attachmentIndex=0`,
      headers: {
        authorization: `Bearer ${apiAccessToken}`,
        range: "bytes=0-3",
      },
    });
    expect(partialAudio.statusCode).toBe(206);
    expect(partialAudio.headers["content-range"]).toBe(
      `bytes 0-3/${sampleMp3Bytes.byteLength}`,
    );
    expect(partialAudio.rawPayload).toEqual(sampleMp3Bytes.subarray(0, 4));

    const badRange = await app.inject({
      method: "GET",
      url: `/api/v1/messages/${archivedMessage.id}/audio?attachmentIndex=0`,
      headers: {
        authorization: `Bearer ${apiAccessToken}`,
        range: "bytes=999-1024",
      },
    });
    expect(badRange.statusCode).toBe(416);

    const nonAudioIndex = await app.inject({
      method: "GET",
      url: `/api/v1/messages/${archivedMessage.id}/audio?attachmentIndex=1`,
      headers: { authorization: `Bearer ${apiAccessToken}` },
    });
    expect(nonAudioIndex.statusCode).toBe(404);
  });
});

describe("web voice message presentation helpers", () => {
  it("pairs audio attachments with transcripts and summarizes transcribe-audio node traces", () => {
    expect(
      isAudioAttachment({
        fileName: "Audio Message.caf",
        mimeType: "application/octet-stream",
        sizeBytes: 100,
      }),
    ).toBe(true);
    expect(
      isAudioAttachment({
        fileName: "photo.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 100,
      }),
    ).toBe(false);

    const entries = buildVoiceEntries(
      [
        { fileName: "voice.caf", mimeType: "audio/x-caf", sizeBytes: 1200 },
        { fileName: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 2400 },
      ],
      [
        {
          attachmentIndex: 0,
          status: "succeeded",
          polishedText: "周六上午九点出发。",
          textKind: "polished",
          provider: "dashscope",
          model: "qwen-audio-3.1-asr-flash",
          errorCode: null,
          completedAt: "2026-12-15T12:00:03.000Z",
        },
      ],
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      attachmentIndex: 0,
      playable: true,
      transcript: { polishedText: "周六上午九点出发。" },
    });

    const nodeSummary = transcriptionNodeSummary({
      transcription: {
        status: "succeeded",
        attachmentIndex: 0,
        textKind: "polished",
        characters: 9,
        origin: "provider",
        provider: "dashscope",
        model: "qwen-audio-3.1-asr-flash",
        audioFormat: "caf",
        audioBytes: 1200,
      },
    });
    expect(nodeSummary).toMatchObject({
      status: "succeeded",
      characters: 9,
      textKind: "polished",
      audioFormat: "caf",
    });
    expect(transcriptionStatusLabel("succeeded")).toBe("识别成功");
    expect(transcriptionOriginLabel("reused")).toBe("复用已存结果");
  });
});
