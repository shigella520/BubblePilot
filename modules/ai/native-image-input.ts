import {
  ImageInputError,
  normalizeImageInput,
  imageInputProcessingVersion,
} from "./image-input-processing.js";
import type { WorkflowEvent } from "../workflow/index.js";
import type { ImageInputDiagnostic } from "./ai-types.js";
import { randomUUID } from "node:crypto";
import { ChatImageSession } from "./chat-image-session.js";
import type { ChatAttachmentSourceRepository } from "./chat-image-source.js";
import { sha256 } from "../shared/canonical-json.js";
import type { ContextMessage } from "../archive/index.js";
import type { BlueBubblesSettingsService } from "../integrations/index.js";
import type { TrustedHostsProvider } from "../shared/network-settings.js";
import {
  fetchPublicResource,
  OpenGraphFetchError,
} from "../shared/public-fetch.js";
import type { MessageAttachment } from "../ingestion/index.js";
import type { LinkPreviewItem } from "../ingestion/index.js";
import type { AiRepository } from "./ai-repository.js";
import type {
  AiImageContentPart,
  AiImageInputRecordInput,
} from "./ai-types.js";
import type { ImageInputSettingsService } from "./image-input-settings-service.js";
import type { ImageInputRuntimeSettings } from "./image-input-settings-types.js";
import {
  attachmentImageReference,
  isImageAttachment,
  linkPreviewImageReference,
} from "./image-reference.js";
import type { ImageSummarySource } from "./image-summary-types.js";

type ImageCandidate = {
  providerMessageId: string;
  reference: string;
} & (
  | {
      source: "attachment";
      attachment: MessageAttachment;
      label: string;
    }
  | {
      source: "link-preview";
      preview: LinkPreviewItem;
      label: string;
    }
);

export interface PreparedImageInputItem {
  providerMessageId: string;
  reference: string;
  part: AiImageContentPart;
}

export interface PreparedImageInput {
  settings?: ImageInputRuntimeSettings;
  parts: readonly AiImageContentPart[];
  items: readonly PreparedImageInputItem[];
  selectedCount: number;
  failedCount: number;
  skippedCount: number;
  totalBytes: number;
}

function hostName(value: string | null): string | null {
  if (value === null) return null;
  try {
    return new URL(value).hostname.slice(0, 255);
  } catch {
    return null;
  }
}

async function limitedResponseBody(
  response: Response,
  maximumBytes: number,
): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maximumBytes)
    throw new ImageInputError("AI_IMAGE_TOO_LARGE");
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    const value = item.value as Uint8Array;
    bytes += value.byteLength;
    if (bytes > maximumBytes) {
      await reader.cancel();
      throw new ImageInputError("AI_IMAGE_TOO_LARGE");
    }
    chunks.push(value);
  }
  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    bytes,
  );
}

function currentCandidates(
  envelope: WorkflowEvent,
  settings: ImageInputRuntimeSettings,
): ImageCandidate[] {
  const candidates: ImageCandidate[] = [];
  if (!envelope.message) return candidates;
  if (settings.includeAttachments) {
    let selected = 0;
    for (const [index, attachment] of envelope.message.attachments.entries()) {
      if (!isImageAttachment(attachment)) continue;
      if (selected >= settings.maxCurrentAttachments) break;
      selected += 1;
      candidates.push({
        providerMessageId: envelope.message.providerMessageId,
        reference: attachmentImageReference(
          envelope.message.providerMessageId,
          index,
        ),
        source: "attachment",
        attachment,
        label: `消息附件 ${index + 1}`,
      });
    }
  }
  const preview = envelope.message.linkPreview.items.find(
    (item) => item.imageUrl !== null,
  );
  if (settings.includeLinkPreviewImages && preview !== undefined)
    candidates.push({
      providerMessageId: envelope.message.providerMessageId,
      reference: linkPreviewImageReference(envelope.message.providerMessageId),
      source: "link-preview",
      preview,
      label: "链接卡片主图",
    });
  return candidates;
}

function historyCandidates(
  history: readonly ContextMessage[],
  settings: ImageInputRuntimeSettings,
): ImageCandidate[] {
  const result: ImageCandidate[] = [];
  for (let offset = history.length - 1; offset >= 0; offset -= 1) {
    const message = history[offset];
    if (message === undefined) continue;
    const preview = message.linkPreview.items.find(
      (item) => item.imageUrl !== null,
    );
    if (settings.includeLinkPreviewImages && preview !== undefined)
      result.push({
        providerMessageId: message.providerMessageId,
        reference: linkPreviewImageReference(message.providerMessageId),
        source: "link-preview",
        preview,
        label: "链接卡片主图",
      });
    if (settings.includeAttachments) {
      for (const [index, attachment] of message.attachments.entries()) {
        if (!isImageAttachment(attachment)) continue;
        result.push({
          providerMessageId: message.providerMessageId,
          reference: attachmentImageReference(message.providerMessageId, index),
          source: "attachment",
          attachment,
          label: `消息附件 ${index + 1}`,
        });
      }
    }
    if (result.length >= settings.maxHistoryImages) break;
  }
  return result.slice(0, settings.maxHistoryImages);
}

export class NativeImageInputService {
  constructor(
    private readonly settings: ImageInputSettingsService,
    private readonly blueBubbles: BlueBubblesSettingsService,
    private readonly repository?: Pick<AiRepository, "recordImageInput">,
    private readonly fetchImplementation: typeof fetch = fetch,
    readonly sources?: ChatAttachmentSourceRepository,
    private readonly trustedHosts: TrustedHostsProvider = () =>
      Promise.resolve([]),
  ) {}

  async loadForSummary(
    source: ImageSummarySource,
    options?: {
      settings: ImageInputRuntimeSettings;
      signal?: AbortSignal;
      processingVersion?: ImageInputDiagnostic["processingVersion"];
    },
  ): Promise<
    | {
        status: "succeeded";
        part: AiImageContentPart;
        contentHash: string;
        bytes: number;
        width: number | null;
        height: number | null;
      }
    | { status: "failed"; errorCode: string; retryable: boolean }
  > {
    const settings = options?.settings ?? (await this.settings.resolve());
    let body: Buffer;
    try {
      if (source.sourceType === "attachment") {
        const blueBubblesSettings = await this.blueBubbles.resolve();
        const controller = new AbortController();
        const timeout = setTimeout(
          () => controller.abort(),
          settings.fetchTimeoutMs,
        );
        try {
          const endpoint = new URL(
            `/api/v1/attachment/${encodeURIComponent(source.attachment.providerAttachmentId)}/download`,
            `${blueBubblesSettings.serverUrl}/`,
          );
          endpoint.searchParams.set(
            "password",
            blueBubblesSettings.accessToken,
          );
          endpoint.searchParams.set("original", "false");
          const response = await this.fetchImplementation(endpoint, {
            headers: { accept: "image/*" },
            signal: options?.signal
              ? AbortSignal.any([controller.signal, options.signal])
              : controller.signal,
          });
          if (!response.ok)
            throw new ImageInputError(
              `AI_IMAGE_BLUEBUBBLES_HTTP_${response.status}`,
            );
          body = await limitedResponseBody(response, settings.maxImageBytes);
        } finally {
          clearTimeout(timeout);
        }
      } else {
        if (source.preview.imageUrl === null)
          throw new ImageInputError("AI_IMAGE_URL_UNAVAILABLE");
        const resource = await fetchPublicResource(
          source.preview.imageUrl,
          settings.fetchTimeoutMs,
          settings.maxImageBytes,
          "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8",
          { trustedProxyHosts: await this.trustedHosts() },
        );
        body = resource.body;
      }
      const processed = await normalizeImageInput(
        body,
        settings.maxImageBytes,
        options?.processingVersion,
        options?.signal,
      );
      body = processed.body;
      const mimeType = processed.mimeType;
      return {
        bytes: body.length,
        width: processed.width,
        height: processed.height,
        status: "succeeded",
        part: {
          type: "image",
          dataUrl: `data:${mimeType};base64,${body.toString("base64")}`,
          detail: settings.detail,
          label:
            source.sourceType === "attachment"
              ? "待摘要的消息图片"
              : "待摘要的链接卡片主图",
        },
        contentHash: sha256(body.toString("base64")),
      };
    } catch (error) {
      const errorCode =
        error instanceof ImageInputError
          ? error.code
          : error instanceof OpenGraphFetchError
            ? error.code.replace("LINK_PREVIEW_OG_", "AI_IMAGE_")
            : error instanceof Error && error.name === "AbortError"
              ? "AI_IMAGE_FETCH_TIMEOUT"
              : "AI_IMAGE_FETCH_FAILED";
      const status = /_HTTP_(\d{3})$/u.exec(errorCode)?.[1];
      const httpStatus = status === undefined ? null : Number(status);
      return {
        status: "failed",
        errorCode,
        retryable:
          errorCode === "AI_IMAGE_FETCH_TIMEOUT" ||
          errorCode === "AI_IMAGE_FETCH_FAILED" ||
          errorCode.endsWith("DNS_FAILED") ||
          httpStatus === 408 ||
          httpStatus === 429 ||
          (httpStatus !== null && httpStatus >= 500),
      };
    }
  }

  async preview(diagnostic: ImageInputDiagnostic, sourceHash?: string) {
    if (
      !this.sources ||
      diagnostic.version !== 1 ||
      ![
        "bluebubbles-compatible-original-false",
        imageInputProcessingVersion,
      ].includes(diagnostic.processingVersion)
    )
      return null;
    const source = await this.sources.resolve(
      diagnostic.scope,
      diagnostic.providerMessageId,
      diagnostic.attachmentIndex,
      diagnostic.historical,
    );
    if (
      !source ||
      source.messageId !== diagnostic.messageId ||
      (sourceHash &&
        sha256(source.attachment.providerAttachmentId) !== sourceHash)
    )
      return null;
    const loaded = await this.loadForSummary(
      {
        sourceType: "attachment",
        sourceKey: source.attachment.providerAttachmentId,
        attachmentRef: diagnostic.imageRef,
        attachment: source.attachment,
      },
      {
        settings: await this.settings.resolve(),
        processingVersion: diagnostic.processingVersion,
      },
    );
    if (
      loaded.status !== "succeeded" ||
      loaded.contentHash !== diagnostic.contentHash
    )
      return null;
    const current = await this.sources.resolve(
      diagnostic.scope,
      diagnostic.providerMessageId,
      diagnostic.attachmentIndex,
      diagnostic.historical,
    );
    return current?.attachment.providerAttachmentId ===
      source.attachment.providerAttachmentId
      ? loaded
      : null;
  }

  createSession(input: {
    executionId: string;
    nodeId: string;
    envelope: WorkflowEvent;
    history: readonly ContextMessage[];
    prepared: PreparedImageInput;
  }): ChatImageSession | undefined {
    if (
      !this.sources ||
      !input.prepared.settings?.enabled ||
      !input.prepared.settings.includeAttachments
    )
      return undefined;
    return new ChatImageSession(input, this, this.sources, this.repository);
  }

  async prepare(input: {
    executionId: string;
    nodeId: string;
    envelope: WorkflowEvent;
    history: readonly ContextMessage[];
    includeHistory: boolean;
  }): Promise<PreparedImageInput> {
    const settings = await this.settings.resolve();
    if (!settings.enabled)
      return {
        parts: [],
        items: [],
        selectedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        totalBytes: 0,
      };
    const all = [
      ...currentCandidates(input.envelope, settings),
      ...(input.includeHistory
        ? historyCandidates(input.history, settings)
        : []),
    ];
    const selected = all.slice(0, settings.maxTotalImages);
    let skippedCount = all.length - selected.length;
    let failedCount = 0;
    let totalBytes = 0;
    const parts: AiImageContentPart[] = [];
    const items: PreparedImageInputItem[] = [];
    const needsAttachmentDownload = selected.some(
      (candidate) => candidate.source === "attachment",
    );
    const blueBubblesSettings = needsAttachmentDownload
      ? await this.blueBubbles.resolve()
      : null;

    for (const candidate of selected) {
      const startedAt = Date.now();
      const identity =
        candidate.source === "attachment"
          ? candidate.attachment.providerAttachmentId
          : (candidate.preview.imageUrl ?? candidate.preview.url);
      const imageHostName =
        candidate.source === "link-preview" &&
        candidate.preview.imageUrl !== null
          ? hostName(candidate.preview.imageUrl)
          : null;
      const imageInputId = randomUUID();
      let diagnostic: ImageInputDiagnostic | null = null;
      let body: Buffer | null = null;
      let actualMimeType: string | null = null;
      let errorCode: string | null = null;
      try {
        if (
          candidate.source === "attachment" &&
          this.sources &&
          !(await this.sources.resolve(
            {
              executionId: input.executionId,
              provider: input.envelope.provider,
              providerChatId: input.envelope.chat.providerChatId,
              triggerMessageId:
                input.envelope.message?.providerMessageId ?? null,
              ...(input.envelope.message === null
                ? { backgroundExecutionId: input.executionId }
                : {}),
            },
            candidate.providerMessageId,
            Number(candidate.reference.split(":").at(-1)) - 1,
            false,
          ))
        )
          throw new ImageInputError("AI_IMAGE_SOURCE_UNAVAILABLE");
        if (candidate.source === "attachment") {
          if (blueBubblesSettings === null)
            throw new ImageInputError("AI_IMAGE_BLUEBUBBLES_UNAVAILABLE");
          const controller = new AbortController();
          const timeout = setTimeout(
            () => controller.abort(),
            settings.fetchTimeoutMs,
          );
          try {
            const endpoint = new URL(
              `/api/v1/attachment/${encodeURIComponent(candidate.attachment.providerAttachmentId)}/download`,
              `${blueBubblesSettings.serverUrl}/`,
            );
            endpoint.searchParams.set(
              "password",
              blueBubblesSettings.accessToken,
            );
            endpoint.searchParams.set("original", "false");
            const response = await this.fetchImplementation(endpoint, {
              headers: { accept: "image/*" },
              signal: controller.signal,
            });
            if (!response.ok)
              throw new ImageInputError(
                `AI_IMAGE_BLUEBUBBLES_HTTP_${response.status}`,
              );
            body = await limitedResponseBody(response, settings.maxImageBytes);
          } finally {
            clearTimeout(timeout);
          }
        } else {
          if (candidate.preview.imageUrl === null)
            throw new ImageInputError("AI_IMAGE_URL_UNAVAILABLE");
          const resource = await fetchPublicResource(
            candidate.preview.imageUrl,
            settings.fetchTimeoutMs,
            settings.maxImageBytes,
            "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8",
            { trustedProxyHosts: await this.trustedHosts() },
          );
          body = resource.body;
        }
        const processed = await normalizeImageInput(
          body,
          settings.maxImageBytes,
        );
        body = processed.body;
        actualMimeType = processed.mimeType;
        if (totalBytes + body.length > settings.maxTotalBytes) {
          skippedCount += 1;
          errorCode = "AI_IMAGE_TOTAL_BYTES_EXCEEDED";
        } else {
          if (candidate.source === "attachment" && this.sources) {
            const attachmentIndex =
              Number(candidate.reference.split(":").at(-1)) - 1;
            const scope = {
              executionId: input.executionId,
              provider: input.envelope.provider,
              providerChatId: input.envelope.chat.providerChatId,
              triggerMessageId:
                input.envelope.message?.providerMessageId ?? null,
              ...(input.envelope.message === null
                ? { backgroundExecutionId: input.executionId }
                : {}),
            };
            const source = await this.sources.resolve(
              scope,
              candidate.providerMessageId,
              attachmentIndex,
              false,
            );
            if (
              !source ||
              source.attachment.providerAttachmentId !==
                candidate.attachment.providerAttachmentId
            )
              throw new ImageInputError("AI_IMAGE_SOURCE_UNAVAILABLE");
            diagnostic = {
              version: 1,
              imageRef: candidate.reference,
              messageId: source.messageId,
              providerMessageId: source.providerMessageId,
              attachmentIndex,
              scope,
              historical: false,
              trigger: "automatic",
              toolCallId: null,
              round: 1,
              contentHash: sha256(body.toString("base64")),
              width: processed.width,
              height: processed.height,
              processingVersion: imageInputProcessingVersion,
            };
          }
          totalBytes += body.length;
          const part: AiImageContentPart = {
            imageInput: {
              imageInputId,
              contentHash: sha256(body.toString("base64")),
            },
            type: "image",
            dataUrl: `data:${actualMimeType};base64,${body.toString("base64")}`,
            detail: settings.detail,
            label: candidate.label,
          };
          parts.push(part);
          items.push({
            providerMessageId: candidate.providerMessageId,
            reference: candidate.reference,
            part,
          });
        }
      } catch (error) {
        failedCount += 1;
        errorCode =
          error instanceof ImageInputError
            ? error.code
            : error instanceof OpenGraphFetchError
              ? error.code.replace("LINK_PREVIEW_OG_", "AI_IMAGE_")
              : error instanceof Error && error.name === "AbortError"
                ? "AI_IMAGE_FETCH_TIMEOUT"
                : "AI_IMAGE_FETCH_FAILED";
      }
      const record: AiImageInputRecordInput = {
        id: imageInputId,
        diagnostics: diagnostic,
        executionId: input.executionId,
        nodeId: input.nodeId,
        source: candidate.source,
        sourceHash: sha256(identity),
        hostName: imageHostName,
        status:
          errorCode === null
            ? "succeeded"
            : errorCode === "AI_IMAGE_TOTAL_BYTES_EXCEEDED"
              ? "skipped"
              : "failed",
        declaredMimeType:
          candidate.source === "attachment"
            ? candidate.attachment.mimeType
            : null,
        actualMimeType,
        bytes: body?.length ?? null,
        durationMs: Math.max(0, Date.now() - startedAt),
        detail: settings.detail,
        errorCode,
      };
      try {
        await this.repository?.recordImageInput(record);
      } catch {
        // Image diagnostics are best-effort and must never fail a workflow.
      }
    }

    return {
      settings,
      parts,
      items,
      selectedCount: parts.length,
      failedCount,
      skippedCount,
      totalBytes,
    };
  }
}
