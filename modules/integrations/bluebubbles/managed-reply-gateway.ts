import type {
  DeliveryResult,
  SendAttachmentCommand,
  ReplyGateway,
  SendReplyCommand,
} from "./reply-gateway.js";
import { BlueBubblesRestReplyGateway } from "./rest-reply-gateway.js";
import type { BlueBubblesSettingsService } from "./settings-service.js";
import type { DeliveryDiagnosticSink } from "./delivery-diagnostics.js";

export interface ManagedBlueBubblesReplyGatewayOptions {
  /** Post-send cooldown for apple-script sends within the same chat (ms). */
  appleScriptCooldownMs?: number;
  fetchImplementation?: typeof fetch;
}

const DEFAULT_APPLESCRIPT_COOLDOWN_MS = 300;

export class ManagedBlueBubblesReplyGateway implements ReplyGateway {
  private readonly chatQueues = new Map<string, Promise<void>>();
  private readonly appleScriptCooldownMs: number;
  private readonly fetchImplementation: typeof fetch | undefined;

  constructor(
    private readonly settings: Pick<BlueBubblesSettingsService, "resolve">,
    private readonly onDiagnostic?: DeliveryDiagnosticSink,
    options?: ManagedBlueBubblesReplyGatewayOptions,
  ) {
    this.appleScriptCooldownMs = Math.max(
      0,
      options?.appleScriptCooldownMs ?? DEFAULT_APPLESCRIPT_COOLDOWN_MS,
    );
    this.fetchImplementation = options?.fetchImplementation;
  }

  private async serializeForChat<T>(
    chatId: string,
    task: (markAppleScript: () => void) => Promise<T>,
  ): Promise<T> {
    const previous = this.chatQueues.get(chatId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.chatQueues.set(chatId, tail);

    await previous;
    let usedAppleScript = false;
    try {
      return await task(() => {
        usedAppleScript = true;
      });
    } finally {
      const finish = () => {
        release();
        if (this.chatQueues.get(chatId) === tail) {
          this.chatQueues.delete(chatId);
        }
      };
      if (usedAppleScript && this.appleScriptCooldownMs > 0) {
        const timer = setTimeout(finish, this.appleScriptCooldownMs);
        timer.unref();
      } else {
        finish();
      }
    }
  }

  async sendAttachment(
    command: SendAttachmentCommand,
  ): Promise<DeliveryResult> {
    return this.serializeForChat(command.providerChatId, async (mark) => {
      const current = await this.settings.resolve();
      mark();
      return new BlueBubblesRestReplyGateway({
        serverUrl: current.serverUrl,
        accessToken: current.accessToken,
        method: "apple-script",
        timeoutMs: current.requestTimeoutMs,
        ...(this.fetchImplementation
          ? { fetchImplementation: this.fetchImplementation }
          : {}),
        onDiagnostic: this.onDiagnostic,
      }).sendAttachment(command);
    });
  }

  async sendReply(command: SendReplyCommand): Promise<DeliveryResult> {
    return this.serializeForChat(command.providerChatId, async (mark) => {
      const current = await this.settings.resolve();
      if (current.sendMethod === "apple-script") mark();
      return new BlueBubblesRestReplyGateway({
        serverUrl: current.serverUrl,
        accessToken: current.accessToken,
        method: current.sendMethod,
        timeoutMs: current.requestTimeoutMs,
        ...(this.fetchImplementation
          ? { fetchImplementation: this.fetchImplementation }
          : {}),
        onDiagnostic: this.onDiagnostic,
      }).sendReply(command);
    });
  }
}
