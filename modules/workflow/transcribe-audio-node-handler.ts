import {
  AsrError,
  isAudioCandidate,
  type MessageVoiceTranscript,
  type TranscriptionOutcome,
  type TranscriptionService,
} from "../speech/index.js";
import type { ContextVoiceTranscript } from "../archive/index.js";
import {
  BaseNodeHandler,
  type NodeExecutionContext,
  type NodeHandlerResult,
  type NodeRetryPolicy,
} from "./node-handler-base.js";
import type { WorkflowNode } from "./workflow-definition.js";
import { WorkflowExecutionError } from "./workflow-errors.js";

type TranscribeNode = Extract<WorkflowNode, { type: "transcribe-audio" }>;

export interface StoredTranscriptReader {
  listForProviderMessageIds(
    providerMessageIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly MessageVoiceTranscript[]>>;
}

/**
 * Workflow face of the application transcription service: parses the event,
 * exposes outputs and branches and writes a text-free trace. It never
 * downloads attachments or handles vendor JSON itself.
 */
export class TranscribeAudioNodeHandler extends BaseNodeHandler {
  readonly type = "transcribe-audio" as const;

  constructor(
    private readonly transcription: TranscriptionService,
    private readonly stored: StoredTranscriptReader,
  ) {
    super();
  }

  override retryPolicy(): NodeRetryPolicy {
    // One bounded retry for transient errors; the adapter never retries.
    return { maxAttempts: 2, initialDelayMs: 1_000 };
  }

  override failureTarget(node: WorkflowNode): string | null {
    this.assertType(node, this.type);
    return node.onFailure ?? null;
  }

  async execute(
    node: WorkflowNode,
    context: NodeExecutionContext,
  ): Promise<NodeHandlerResult> {
    this.assertType(node, this.type);
    const message = context.envelope.message;
    if (message === null) return passThrough(node, "background-event");
    const audio = message.attachments
      .map((attachment, index) => ({ attachment, index }))
      .filter(({ attachment }) => isAudioCandidate(attachment));
    if (audio.length === 0) return passThrough(node, "no-audio");
    if (audio.length > 1)
      return branch(node, "unsupported", node.onUnsupported, {
        reason: "multiple-audio-attachments",
        audioAttachmentCount: audio.length,
      });
    const [{ attachment, index }] = audio as [(typeof audio)[number]];

    // Replays reuse stored non-failed transcripts without adding a billable
    // request; missing or failed transcripts fall through so manual retries can
    // recover failed ASR executions.
    if (context.envelope.metadata.isReplay) {
      const stored = (
        await this.stored.listForProviderMessageIds([message.providerMessageId])
      )
        .get(message.providerMessageId)
        ?.find(
          (t) => t.providerAttachmentId === attachment.providerAttachmentId,
        );
      if (stored && stored.status !== "failed") {
        return this.finish(node, context, index, {
          status: stored.status,
          text: stored.text,
          textKind: stored.textKind,
          summary: {
            origin: "reused",
            provider: stored.provider,
            model: stored.model,
          },
        });
      }
    }

    let outcome: TranscriptionOutcome;
    const startedAt = Date.now();
    try {
      if (!node.config.asrProviderId) throw new AsrError("ASR_NOT_CONFIGURED");
      outcome = await this.transcription.transcribe({
        asrProviderId: node.config.asrProviderId,
        provider: context.envelope.provider,
        providerChatId: context.envelope.chat.providerChatId,
        providerMessageId: message.providerMessageId,
        attachment,
        attachmentIndex: index,
        signal: AbortSignal.timeout(180_000),
      });
    } catch (error) {
      const asr =
        error instanceof AsrError
          ? error
          : new AsrError("ASR_RESPONSE_INVALID", { cause: error });
      throw new WorkflowExecutionError(
        asr.code,
        asr.message,
        asr.retryable,
        false,
        { cause: error },
        {
          transcription: {
            status: "failed",
            errorCode: asr.code,
            retryable: asr.retryable,
            attachmentIndex: index,
            durationMs: Date.now() - startedAt,
          },
        },
      );
    }
    return this.finish(node, context, index, {
      status: outcome.status,
      text: outcome.status === "succeeded" ? outcome.text : null,
      textKind: outcome.status === "succeeded" ? outcome.textKind : null,
      summary: {
        origin: outcome.origin,
        provider: outcome.provider,
        model: outcome.model,
        requestId: outcome.requestId,
        usage: outcome.status === "succeeded" ? outcome.usage : null,
        audioFormat: outcome.audioFormat,
        audioBytes: outcome.audioBytes,
        attemptCount: outcome.attemptCount,
        durationMs: Date.now() - startedAt,
      },
    });
  }

  private finish(
    node: TranscribeNode,
    context: NodeExecutionContext,
    attachmentIndex: number,
    result: {
      status: "succeeded" | "no-speech";
      text: string | null;
      textKind: "polished" | "raw" | null;
      summary: Record<string, unknown>;
    },
  ): NodeHandlerResult {
    const transcript: ContextVoiceTranscript = {
      attachmentIndex,
      status: result.status,
      text: result.text,
      textKind: result.textKind,
    };
    // Exactly one current-message projection; repeated runs replace it.
    context.voiceTranscripts = [transcript];
    const summary = {
      transcription: {
        status: result.status,
        attachmentIndex,
        textKind: result.textKind,
        characters: result.text?.length ?? 0,
        ...result.summary,
      },
    };
    if (result.status === "no-speech")
      return branch(node, "no-speech", node.onNoSpeech, summary.transcription);
    return {
      status: "succeeded",
      nextNodeId: node.onSuccess,
      outputSummary: summary,
      outputs: { text: result.text ?? "", status: "succeeded" },
    };
  }
}

function passThrough(node: TranscribeNode, reason: string): NodeHandlerResult {
  return {
    status: "succeeded",
    nextNodeId: node.onSuccess,
    outputSummary: { transcription: { status: "not-applicable", reason } },
    outputs: { text: "", status: "not-applicable" },
  };
}

function branch(
  node: TranscribeNode,
  status: "no-speech" | "unsupported",
  target: string | undefined,
  details: Record<string, unknown>,
): NodeHandlerResult {
  const outputSummary = { transcription: { ...details, status } };
  const outputs = { text: "", status };
  return target === undefined
    ? {
        status: "skipped",
        nextNodeId: null,
        completionStatus: "skipped",
        outputSummary,
        outputs,
      }
    : { status: "succeeded", nextNodeId: target, outputSummary, outputs };
}
