import { describe, expect, it, vi } from "vitest";

import {
  renderInviteLandingHtml,
  renderInviteUnavailableHtml,
} from "../app/routes/invite-page-renderer.js";
import { encodeQrMatrix, renderQrSvg } from "../apps/web/src/utils/qr-svg.js";
import {
  buildPrefillMessage,
  buildSmsLaunchUrl,
  extractActivationCodeFromMessage,
  generateActivationCode,
  generatePageToken,
  inviteSettingsUpdateSchema,
  renderInviteVCard,
  renderWelcomeMessage,
} from "../modules/invites/index.js";
import { IngestionService } from "../modules/ingestion/ingestion-service.js";
import { BlueBubblesWebhookAdapter } from "../modules/integrations/bluebubbles/webhook-adapter.js";
import type { ArchiveRepository } from "../modules/archive/archive-repository.js";

describe("invite types and helpers", () => {
  it("generates unambiguous Crockford activation codes and extracts them from direct messages", () => {
    const code = generateActivationCode();
    expect(code).toMatch(/^BP-[0-9A-HJKMNP-TV-Z]{8}$/u);
    expect(generatePageToken().length).toBeGreaterThanOrEqual(32);

    expect(
      extractActivationCodeFromMessage(`你好 兰博，我是老张 #${code}`),
    ).toBe(code);
    expect(
      extractActivationCodeFromMessage(`hello #${code.toLowerCase()}!`),
    ).toBe(code);
    expect(extractActivationCodeFromMessage("普通消息没有邀请码")).toBeNull();
    expect(extractActivationCodeFromMessage("#BP-1234567")).toBeNull();
    expect(extractActivationCodeFromMessage("#BP-123456789")).toBeNull();
    expect(extractActivationCodeFromMessage("#BP-ILOU1234")).toBeNull();
  });

  it("builds iOS/macOS sms URLs and renders welcome templates cleanly", () => {
    const prefill = buildPrefillMessage("老张", "兰博", "BP-7K4M9Q2X");
    expect(prefill).toBe("你好 兰博，我是老张 #BP-7K4M9Q2X");
    const sms = buildSmsLaunchUrl("assistant@example.test", prefill);
    expect(sms).toBe(
      `sms:${encodeURIComponent("assistant@example.test")}&body=${encodeURIComponent(prefill)}`,
    );

    expect(
      renderWelcomeMessage("你好 {{name}}，我是 {{botName}}！", {
        name: "老张",
        botName: "兰博",
      }),
    ).toBe("你好 老张，我是 兰博！");
    expect(
      renderWelcomeMessage("你好 {{name}}", { name: null, botName: "兰博" }),
    ).toBe("你好 朋友");
  });

  it("rejects unsafe URLs, oversized avatars, and control characters in invite settings", () => {
    const base = {
      enabled: true,
      publicBaseUrl: "https://bp.example.test",
      botImessageAddress: "assistant@example.test",
      botDisplayName: "兰博",
      botTagline: "你的私人 iMessage AI 助理",
      botAvatarDataUrl: null,
      privacyNotice: "仅自托管存储",
      welcomeMessageTemplate: "你好 {{name}}",
      brandFooterText: "Powered by BubblePilot",
      brandFooterUrl: "https://example.test",
      defaultExpiryHours: 72,
      expectedVersion: 1,
    };
    expect(inviteSettingsUpdateSchema.safeParse(base).success).toBe(true);
    expect(
      inviteSettingsUpdateSchema.safeParse({
        ...base,
        publicBaseUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      inviteSettingsUpdateSchema.safeParse({
        ...base,
        botAvatarDataUrl: "data:image/svg+xml;base64,PHN2Zz4=",
      }).success,
    ).toBe(false);
    expect(
      inviteSettingsUpdateSchema.safeParse({
        ...base,
        botDisplayName: "兰博\u0000",
      }).success,
    ).toBe(false);
  });
});

describe("invite public renderer and vCard", () => {
  it("renders standalone landing HTML with OG tags and strict XSS escaping", () => {
    const html = renderInviteLandingHtml({
      pageToken: "abcDEF1234567890_token",
      botDisplayName: "兰博<script>alert(1)</script>",
      botTagline: "你的私人助理 & 伙伴",
      botAvatarDataUrl: null,
      privacyNotice: "数据保存在自托管实例",
      brandFooterText: "Built by Fictional Dev",
      brandFooterUrl: "https://example.test/bp",
      ogImageUrl: "https://bp.example.test/invite/og-cover.png",
      initialInviteeName: '老"张',
      expiresAtIso: "2026-12-31T00:00:00.000Z",
    });

    expect(html).toContain(
      'property="og:image" content="https://bp.example.test/invite/og-cover.png"',
    );
    expect(html).toContain("兰博&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("MicroMessenger");
    expect(html).toContain("/invite/abcDEF1234567890_token/contact.vcf");
    expect(html).toContain(
      "/api/v1/public/invites/abcDEF1234567890_token/claim",
    );
    expect(html).toContain('value="老&quot;张"');

    const unavailable = renderInviteUnavailableHtml({
      botDisplayName: "兰博",
      botAvatarDataUrl: null,
      brandFooterText: "Powered by BubblePilot",
      brandFooterUrl: null,
    });
    expect(unavailable).toContain("该邀请链接已失效");
  });

  it("renders valid RFC 6350 vCard for email and phone addresses", () => {
    const emailCard = renderInviteVCard({
      displayName: "兰博;助理",
      imessageAddress: "bot@example.test",
      note: "第一行\n第二行",
      avatarDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(emailCard).toContain("BEGIN:VCARD\r\nVERSION:3.0\r\n");
    expect(emailCard).toContain("FN:兰博\\;助理\r\n");
    expect(emailCard).toContain("EMAIL;TYPE=INTERNET:bot@example.test\r\n");
    expect(emailCard).toContain("NOTE:第一行\\n第二行\r\n");
    expect(emailCard).toContain("PHOTO;ENCODING=b;TYPE=PNG:iVBORw0KGgo=\r\n");

    const phoneCard = renderInviteVCard({
      displayName: "兰博",
      imessageAddress: "+8613800138000",
      note: "",
      avatarDataUrl: null,
    });
    expect(phoneCard).toContain("TEL;TYPE=CELL:+8613800138000\r\n");
  });
});

describe("QR code generator", () => {
  it("encodes invite URLs into valid square QR matrices and SVG", () => {
    const url =
      "https://bp.example.test/invite/abcdefghijklmnopqrstuvwxyz123456";
    const matrix = encodeQrMatrix(url);
    expect(matrix.length).toBeGreaterThanOrEqual(29);
    expect(matrix.every((row) => row.length === matrix.length)).toBe(true);
    // Top-left finder pattern 7x7 outer border must be dark
    for (let i = 0; i < 7; i++) {
      expect(matrix[0]![i]).toBe(1);
      expect(matrix[6]![i]).toBe(1);
      expect(matrix[i]![0]).toBe(1);
      expect(matrix[i]![6]).toBe(1);
    }
    const svg = renderQrSvg(url);
    expect(svg).toContain("<svg ");
    expect(svg).toContain("<path d=");
  });
});

describe("IngestionService invite activation hook", () => {
  function makeWebhookPayload(options: {
    chatGuid: string;
    isGroup: boolean;
    text: string;
    isFromMe?: boolean;
  }) {
    return {
      type: "new-message",
      data: {
        guid: "msg-invite-test-001",
        text: options.text,
        isFromMe: options.isFromMe ?? false,
        dateCreated: Date.now(),
        handle: { address: "fictional-user@example.test" },
        chats: [
          {
            guid: options.chatGuid,
            displayName: options.isGroup ? "Fictional Group" : "",
            style: options.isGroup ? 43 : 45,
          },
        ],
      },
    };
  }

  it("activates direct unmonitored chat via code and suppresses AI workflow on the handshake message", async () => {
    const ingestMessage = vi.fn().mockResolvedValue({
      status: "archived",
      eventId: "evt-1",
      messageId: "msg-uuid-1",
      correlationId: "corr-1",
      automationOutcome: "evaluation-pending",
    });
    const repository = {
      getChatMonitoringState: vi.fn().mockResolvedValue(false),
      ingestMessage,
    } as unknown as ArchiveRepository;

    const inviteHook = {
      hasPendingActivationMessage: vi.fn().mockResolvedValue(true),
      activateFromDirectMessage: vi.fn().mockResolvedValue({
        activated: true,
        inviteId: "inv-1",
      }),
    };

    const service = new IngestionService(
      new BlueBubblesWebhookAdapter(),
      repository,
      new Set(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      inviteHook,
    );

    const outcome = await service.ingest(
      makeWebhookPayload({
        chatGuid: "iMessage;-;fictional-user@example.test",
        isGroup: false,
        text: "你好 兰博，我是老张 #BP-7K4M9Q2X",
      }),
      "corr-1",
    );

    expect(ingestMessage).toHaveBeenCalledWith(expect.anything(), true);
    expect(inviteHook.activateFromDirectMessage).toHaveBeenCalledTimes(1);
    expect(outcome.inviteActivated).toBe(true);
    expect(outcome.automationEnvelope).toBeNull();
  });

  it("ignores activation codes sent inside group chats", async () => {
    const repository = {
      getChatMonitoringState: vi.fn().mockResolvedValue(false),
      ingestMessage: vi.fn().mockResolvedValue({
        status: "ignored-unmonitored",
        eventId: "evt-2",
        messageId: null,
        correlationId: "corr-2",
        automationOutcome: "ignored-unmonitored",
      }),
    } as unknown as ArchiveRepository;

    const inviteHook = {
      hasPendingActivationMessage: vi.fn().mockResolvedValue(true),
      activateFromDirectMessage: vi.fn(),
    };

    const service = new IngestionService(
      new BlueBubblesWebhookAdapter(),
      repository,
      new Set(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      inviteHook,
    );

    const outcome = await service.ingest(
      makeWebhookPayload({
        chatGuid: "iMessage;+;chat1234567890",
        isGroup: true,
        text: "转发一下 #BP-7K4M9Q2X",
      }),
      "corr-2",
    );

    expect(inviteHook.hasPendingActivationMessage).not.toHaveBeenCalled();
    expect(inviteHook.activateFromDirectMessage).not.toHaveBeenCalled();
    expect(outcome.inviteActivated).toBeUndefined();
  });
});
