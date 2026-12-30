import { describe, expect, it, vi } from "vitest";

import {
  renderInviteLandingHtml,
  renderInviteUnavailableHtml,
} from "../app/routes/invite-page-renderer.js";
import { encodeQrMatrix, renderQrSvg } from "../apps/web/src/utils/qr-svg.js";
import {
  buildPrefillMessage,
  buildSmsLaunchUrl,
  buildVCardFilenames,
  extractActivationCodeFromMessage,
  generateActivationCode,
  generatePageToken,
  inviteSettingsUpdateSchema,
  renderInviteVCard,
  renderWelcomeMessage,
  resolveInviteRoleName,
  resolveInviteVCardName,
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

    expect(resolveInviteRoleName("兰博", "BubblePilot 助理")).toBe("兰博");
    expect(resolveInviteRoleName("  ", "BubblePilot 助理")).toBe(
      "BubblePilot 助理",
    );
    expect(
      resolveInviteVCardName("自定义名片", "兰博", "BubblePilot 助理"),
    ).toBe("自定义名片");
    expect(resolveInviteVCardName(null, "兰博", "BubblePilot 助理")).toBe(
      "兰博",
    );
    expect(resolveInviteVCardName("", null, "BubblePilot 助理")).toBe(
      "BubblePilot 助理",
    );
    expect(buildVCardFilenames("兰博/助理:1")).toEqual({
      filename: "兰博助理1.vcf",
      asciiFilename: "1.vcf",
    });
    expect(buildVCardFilenames("兰博")).toEqual({
      filename: "兰博.vcf",
      asciiFilename: "bubblepilot-assistant.vcf",
    });
  });

  it("rejects unsafe URLs, oversized avatars, and control characters in invite settings", () => {
    const base = {
      enabled: true,
      publicBaseUrl: "https://bp.example.test",
      botImessageAddress: "assistant@example.test",
      botDisplayName: "兰博",
      vcardName: "兰博名片",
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
    const withCompoundEmoji = inviteSettingsUpdateSchema.safeParse({
      ...base,
      welcomeMessageTemplate: "你好 {{name}} 🙋‍♂️\r\n一起聊聊 👩‍💻",
    });
    expect(withCompoundEmoji.success).toBe(true);
    if (withCompoundEmoji.success) {
      expect(withCompoundEmoji.data.welcomeMessageTemplate).toBe(
        "你好 {{name}} 🙋‍♂️\n一起聊聊 👩‍💻",
      );
    }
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
      vcardFilename: "兰博.vcf",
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
    expect(html).toContain('src="/invite/brand-icon.png"');
    expect(html).toContain('href="/invite/brand-icon.png"');
    expect(html).toContain(
      "<h1>你好，我是兰博&lt;script&gt;alert(1)&lt;/script&gt;</h1>",
    );
    expect(html).toContain('download="兰博.vcf"');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html.match(/class="demo-chat"/g)).toHaveLength(4);
    expect(html).toContain("懂你");
    expect(html).toContain("读链");
    expect(html).toContain("创作");
    expect(html).toContain("提醒");
    expect(html).toContain('datetime="2026-12-31T00:00:00.000Z"');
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
  it("places both copies of level M format information around the finders", () => {
    // ISO/IEC 18004 format strings for mask patterns 0 through 7.
    const formats = [
      0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
    ];
    for (const length of [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]) {
      const matrix = encodeQrMatrix("a".repeat(length));
      const size = matrix.length;
      // Read MSB first, skipping timing patterns and the fixed dark module.
      const first = [
        ...matrix[8]!.slice(0, 6),
        matrix[8]![7],
        matrix[8]![8],
        matrix[7]![8],
        ...matrix
          .slice(0, 6)
          .reverse()
          .map((row) => row[8]),
      ];
      const second = [
        ...matrix
          .slice(-7)
          .reverse()
          .map((row) => row[8]),
        ...matrix[8]!.slice(-8),
      ];
      expect(formats).toContain(Number.parseInt(first.join(""), 2));
      expect(second).toEqual(first);
      expect(matrix[size - 8]![8]).toBe(1);
    }
  });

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
