function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeHref(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

export interface InviteLandingRenderInput {
  readonly pageToken: string;
  readonly botDisplayName: string;
  readonly botTagline: string;
  readonly botAvatarDataUrl: string | null;
  readonly privacyNotice: string;
  readonly brandFooterText: string;
  readonly brandFooterUrl: string | null;
  readonly ogImageUrl: string;
  readonly initialInviteeName: string | null;
  readonly expiresAtIso: string;
}

export interface InviteUnavailableRenderInput {
  readonly botDisplayName: string;
  readonly botAvatarDataUrl: string | null;
  readonly brandFooterText: string;
  readonly brandFooterUrl: string | null;
}

function renderAvatarMarkup(
  botDisplayName: string,
  botAvatarDataUrl: string | null,
): string {
  if (botAvatarDataUrl) {
    return `<img class="avatar-img" src="${escapeHtml(botAvatarDataUrl)}" alt="${escapeHtml(botDisplayName)}" />`;
  }
  const initial = Array.from(botDisplayName.trim())[0] ?? "B";
  return `<span class="avatar-fallback" aria-hidden="true">${escapeHtml(initial.toUpperCase())}</span>`;
}

function renderFooterMarkup(text: string, url: string | null): string {
  const safeUrl = safeHref(url);
  if (safeUrl) {
    return `<footer class="brand-footer"><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a></footer>`;
  }
  return `<footer class="brand-footer"><span>${escapeHtml(text)}</span></footer>`;
}

const SHARED_STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f5f5f7;
  --card: rgba(255, 255, 255, 0.88);
  --card-border: rgba(17, 24, 39, 0.08);
  --text: #1d1d1f;
  --muted: #6e6e73;
  --subtle: #86868b;
  --blue: #007aff;
  --blue-hover: #0066d6;
  --bubble-user: #007aff;
  --bubble-bot: #e9e9eb;
  --bubble-bot-text: #1d1d1f;
  --input-bg: #ffffff;
  --input-border: rgba(17, 24, 39, 0.14);
  --warn-bg: #fff7ed;
  --warn-border: #fed7aa;
  --warn-text: #9a3412;
  --ok-bg: #f0fdf4;
  --ok-border: #bbf7d0;
  --ok-text: #166534;
  --shadow: 0 20px 50px rgba(0, 0, 0, 0.07);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #000000;
    --card: rgba(28, 28, 30, 0.88);
    --card-border: rgba(255, 255, 255, 0.12);
    --text: #f5f5f7;
    --muted: #a1a1a6;
    --subtle: #8e8e93;
    --blue: #0a84ff;
    --blue-hover: #409cff;
    --bubble-user: #0a84ff;
    --bubble-bot: #2c2c2e;
    --bubble-bot-text: #f5f5f7;
    --input-bg: #1c1c1e;
    --input-border: rgba(255, 255, 255, 0.18);
    --warn-bg: rgba(154, 52, 18, 0.22);
    --warn-border: rgba(251, 146, 60, 0.35);
    --warn-text: #fdba74;
    --ok-bg: rgba(22, 101, 52, 0.22);
    --ok-border: rgba(74, 222, 128, 0.35);
    --ok-text: #86efac;
    --shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  }
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  min-height: 100dvh;
  background: radial-gradient(circle at top center, rgba(0, 122, 255, 0.10), transparent 52%), var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
  -webkit-font-smoothing: antialiased;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: max(24px, env(safe-area-inset-top)) 16px max(28px, env(safe-area-inset-bottom));
}
.shell {
  width: 100%;
  max-width: 460px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.hero-card {
  background: var(--card);
  backdrop-filter: saturate(180%) blur(24px);
  -webkit-backdrop-filter: saturate(180%) blur(24px);
  border: 1px solid var(--card-border);
  border-radius: 28px;
  padding: 28px 22px 24px;
  box-shadow: var(--shadow);
}
.hero-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
}
.avatar-ring {
  width: 84px;
  height: 84px;
  border-radius: 999px;
  padding: 3px;
  background: linear-gradient(135deg, #0a84ff, #5e5ce6, #30b0c7);
  box-shadow: 0 10px 28px rgba(10, 132, 255, 0.25);
  animation: pulseGlow 4.2s ease-in-out infinite;
}
@keyframes pulseGlow {
  0%, 100% { transform: scale(1); box-shadow: 0 10px 28px rgba(10, 132, 255, 0.24); }
  50% { transform: scale(1.025); box-shadow: 0 14px 36px rgba(94, 92, 230, 0.34); }
}
.avatar-img, .avatar-fallback {
  width: 100%;
  height: 100%;
  border-radius: 999px;
  display: flex;
  align-items: center;
  justify-content: center;
  object-fit: cover;
  background: var(--card);
  font-size: 32px;
  font-weight: 700;
  color: var(--blue);
}
h1 {
  font-size: 25px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.25;
}
.tagline {
  font-size: 14.5px;
  color: var(--muted);
  line-height: 1.5;
  max-width: 340px;
}
.demo-chat {
  margin-top: 22px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 14px;
  border-radius: 20px;
  background: rgba(128, 128, 128, 0.06);
  border: 1px solid var(--card-border);
}
.demo-caption {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--subtle);
  text-align: center;
  margin-bottom: 2px;
}
.bubble {
  max-width: 88%;
  padding: 9px 13px;
  border-radius: 18px;
  font-size: 13.5px;
  line-height: 1.42;
}
.bubble.user {
  align-self: flex-end;
  background: var(--bubble-user);
  color: #ffffff;
  border-bottom-right-radius: 6px;
}
.bubble.bot {
  align-self: flex-start;
  background: var(--bubble-bot);
  color: var(--bubble-bot-text);
  border-bottom-left-radius: 6px;
}
.form-section {
  margin-top: 22px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
label.field-label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  margin-bottom: 6px;
}
input.name-input {
  width: 100%;
  height: 48px;
  border-radius: 14px;
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--text);
  padding: 0 14px;
  font-size: 16px;
  outline: none;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
input.name-input:focus {
  border-color: var(--blue);
  box-shadow: 0 0 0 4px rgba(0, 122, 255, 0.16);
}
.primary-btn {
  width: 100%;
  min-height: 50px;
  border: none;
  border-radius: 15px;
  background: var(--blue);
  color: #ffffff;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  transition: background 0.15s ease, transform 0.12s ease;
}
.primary-btn:hover { background: var(--blue-hover); }
.primary-btn:active { transform: scale(0.985); }
.primary-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.secondary-btn {
  width: 100%;
  min-height: 44px;
  border-radius: 14px;
  border: 1px solid var(--card-border);
  background: transparent;
  color: var(--blue);
  font-size: 14.5px;
  font-weight: 600;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.secondary-btn:hover { background: rgba(0, 122, 255, 0.06); }
.meta-pills {
  text-align: center;
  font-size: 12px;
  color: var(--subtle);
}
.banner {
  border-radius: 14px;
  padding: 12px 14px;
  font-size: 13px;
  line-height: 1.5;
  display: none;
}
.banner.show { display: block; }
.banner.warn {
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
  color: var(--warn-text);
}
.banner.ok {
  background: var(--ok-bg);
  border: 1px solid var(--ok-border);
  color: var(--ok-text);
}
.fallback-box {
  display: none;
  margin-top: 6px;
  padding: 14px;
  border-radius: 16px;
  border: 1px solid var(--card-border);
  background: rgba(128, 128, 128, 0.06);
  flex-direction: column;
  gap: 10px;
}
.fallback-box.show { display: flex; }
.fallback-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}
.fallback-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  word-break: break-all;
  color: var(--text);
}
.copy-chip {
  flex-shrink: 0;
  border: 1px solid var(--card-border);
  background: var(--card);
  color: var(--blue);
  border-radius: 999px;
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
details.privacy {
  margin-top: 6px;
  border-radius: 14px;
  padding: 11px 14px;
  background: rgba(128, 128, 128, 0.05);
  border: 1px solid var(--card-border);
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.55;
}
details.privacy summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--text);
  list-style: none;
}
details.privacy p { margin-top: 8px; white-space: pre-wrap; }
.brand-footer {
  text-align: center;
  font-size: 12px;
  color: var(--subtle);
  padding: 4px 0 8px;
}
.brand-footer a {
  color: var(--subtle);
  text-decoration: none;
}
.brand-footer a:hover { text-decoration: underline; }
`;

export function renderInviteLandingHtml(
  input: InviteLandingRenderInput,
): string {
  const title = `${input.botDisplayName} · 你的私人 iMessage AI 助理`;
  const tokenEncoded = encodeURIComponent(input.pageToken);
  const claimEndpoint = `/api/v1/public/invites/${tokenEncoded}/claim`;
  const vcardEndpoint = `/invite/${tokenEncoded}/contact.vcf`;
  const initialName = escapeHtml(input.initialInviteeName ?? "");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(title)}</title>
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(input.botTagline)}" />
  <meta property="og:image" content="${escapeHtml(input.ogImageUrl)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main class="shell">
    <section class="hero-card">
      <div class="hero-head">
        <div class="avatar-ring">
          ${renderAvatarMarkup(input.botDisplayName, input.botAvatarDataUrl)}
        </div>
        <h1>你好，我是 ${escapeHtml(input.botDisplayName)}</h1>
        <p class="tagline">${escapeHtml(input.botTagline)}</p>
      </div>

      <div class="demo-chat" aria-label="功能演示">
        <div class="demo-caption">iMessage 对话示例</div>
        <div class="bubble user">记一下，明天下午三点提醒我回电话。</div>
        <div class="bubble bot">已记好，明天 15:00 我会在信息里准时提醒你。</div>
        <div class="bubble user">帮我看看刚才发你的文章重点是什么？</div>
        <div class="bubble bot">核心有 3 点，已帮你整理成摘要并归档，随时可以回查。</div>
      </div>

      <div id="env-banner" class="banner warn" role="status"></div>

      <form id="invite-form" class="form-section" novalidate>
        <div>
          <label class="field-label" for="invitee-name">怎么称呼你？</label>
          <input
            id="invitee-name"
            class="name-input"
            type="text"
            name="name"
            maxlength="40"
            autocomplete="nickname"
            placeholder="例如：老张 / Alex"
            value="${initialName}"
            required
          />
        </div>

        <button id="launch-btn" class="primary-btn" type="submit">
          在 iMessage 中开始对话 ↗
        </button>

        <div id="status-banner" class="banner" role="alert"></div>

        <div id="fallback-box" class="fallback-box">
          <div style="font-size:12.5px;color:var(--muted);">
            如果未自动跳转「信息」App，可手动复制下方联系地址与激活口令发送给我：
          </div>
          <div class="fallback-row">
            <span id="fb-address" class="fallback-code"></span>
            <button type="button" class="copy-chip" data-copy="fb-address">复制账号</button>
          </div>
          <div class="fallback-row">
            <span id="fb-message" class="fallback-code"></span>
            <button type="button" class="copy-chip" data-copy="fb-message">复制口令</button>
          </div>
          <a id="fb-retry-sms" class="secondary-btn" href="#">重新唤起 iMessage</a>
        </div>

        <a class="secondary-btn" href="${escapeHtml(vcardEndpoint)}" download="bubblepilot-assistant.vcf">
          保存联系人名片（.vcf）
        </a>

        <p class="meta-pills">无需下载 · 无需注册 · 单人专属一次性邀请</p>

        <details class="privacy">
          <summary>隐私与使用说明 ▾</summary>
          <p>${escapeHtml(input.privacyNotice)}</p>
        </details>
      </form>
    </section>

    ${renderFooterMarkup(input.brandFooterText, input.brandFooterUrl)}
  </main>

  <script>
    (function () {
      var ua = navigator.userAgent || "";
      var isWeChat = /MicroMessenger|wxwork/i.test(ua);
      var isApple = /iPhone|iPad|iPod|Macintosh/i.test(ua);
      var envBanner = document.getElementById("env-banner");
      if (isWeChat) {
        envBanner.textContent = "检测到微信内置浏览器，微信会拦截拉起「信息」App。请点右上角「…」选择在 Safari 浏览器打开，或先填写称呼后复制激活口令手动发送。";
        envBanner.classList.add("show");
      } else if (!isApple) {
        envBanner.textContent = "本助理运行在 Apple iMessage 中，建议在 iPhone、iPad 或 Mac 上打开此链接以一键发起对话。";
        envBanner.classList.add("show");
      }

      var form = document.getElementById("invite-form");
      var input = document.getElementById("invitee-name");
      var btn = document.getElementById("launch-btn");
      var statusBanner = document.getElementById("status-banner");
      var fallbackBox = document.getElementById("fallback-box");
      var fbAddress = document.getElementById("fb-address");
      var fbMessage = document.getElementById("fb-message");
      var fbRetry = document.getElementById("fb-retry-sms");

      function showStatus(text, ok) {
        statusBanner.textContent = text;
        statusBanner.className = "banner show " + (ok ? "ok" : "warn");
      }

      document.querySelectorAll("[data-copy]").forEach(function (el) {
        el.addEventListener("click", function () {
          var target = document.getElementById(el.getAttribute("data-copy"));
          if (!target) return;
          var txt = target.textContent || "";
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(txt).then(function () {
              var prev = el.textContent;
              el.textContent = "已复制";
              setTimeout(function () { el.textContent = prev; }, 1600);
            });
          }
        });
      });

      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var name = (input.value || "").trim();
        if (!name) {
          showStatus("请先填写你的称呼，方便助理记住你。", false);
          input.focus();
          return;
        }
        btn.disabled = true;
        btn.textContent = "正在准备专属邀请口令…";
        fetch(${JSON.stringify(claimEndpoint)}, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: name })
        })
          .then(function (res) { return res.json().then(function (body) { return { ok: res.ok, body: body }; }); })
          .then(function (result) {
            if (!result.ok || !result.body || !result.body.data) {
              var msg = (result.body && result.body.error && result.body.error.message) || "邀请链接已失效或无法激活，请联系邀请人。";
              showStatus(msg, false);
              return;
            }
            var d = result.body.data;
            fbAddress.textContent = d.botImessageAddress;
            fbMessage.textContent = d.prefillText;
            fbRetry.setAttribute("href", d.smsUrl);
            fallbackBox.classList.add("show");
            showStatus("已登记称呼「" + d.inviteeName + "」。点击发送预填消息即可自动激活！", true);
            if (!isWeChat) {
              window.location.href = d.smsUrl;
            }
          })
          .catch(function () {
            showStatus("网络异常，请稍后重试。", false);
          })
          .finally(function () {
            btn.disabled = false;
            btn.textContent = "在 iMessage 中开始对话 ↗";
          });
      });
    })();
  </script>
</body>
</html>`;
}

export function renderInviteUnavailableHtml(
  input: InviteUnavailableRenderInput,
): string {
  const title = `${input.botDisplayName} · 邀请已失效`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(title)}</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main class="shell">
    <section class="hero-card">
      <div class="hero-head">
        <div class="avatar-ring">
          ${renderAvatarMarkup(input.botDisplayName, input.botAvatarDataUrl)}
        </div>
        <h1>该邀请链接已失效</h1>
        <p class="tagline">此单人专属邀请可能已被使用、过期或被撤销。请联系邀请你的人重新生成一枚新的激活二维码。</p>
      </div>
    </section>
    ${renderFooterMarkup(input.brandFooterText, input.brandFooterUrl)}
  </main>
</body>
</html>`;
}
