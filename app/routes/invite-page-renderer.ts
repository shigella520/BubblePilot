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
  readonly vcardFilename: string;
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
  const face = botAvatarDataUrl
    ? `<img class="avatar-img" src="${escapeHtml(botAvatarDataUrl)}" alt="${escapeHtml(botDisplayName)}" />`
    : `<img class="brand-icon" src="/invite/brand-icon.png" alt="${escapeHtml(botDisplayName)}" />`;
  return `<div class="portrait">
    <svg class="sparkles" viewBox="0 0 210 100" aria-hidden="true" fill="currentColor">
      <path d="M33 15Q34 26 44 27Q34 28 33 39Q32 28 22 27Q32 26 33 15M170 7Q171 15 178 16Q171 17 170 25Q169 17 162 16Q169 15 170 7"/>
      <circle cx="16" cy="60" r="3" opacity=".45"/><circle cx="191" cy="40" r="4" opacity=".6"/>
    </svg>
    ${face}
  </div>`;
}

function icon(path: string, size = 18): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
}

interface DemoExample {
  readonly label: string;
  readonly iconPath: string;
  readonly userHtml: string;
  readonly botHtml: string;
}

const examples: readonly DemoExample[] = [
  {
    label: "懂你",
    iconPath:
      "M12 3c1.6 3.5 3.5 5.4 7 7-3.5 1.6-5.4 3.5-7 7-1.6-3.5-3.5-5.4-7-7 3.5-1.6 5.4-3.5 7-7Z",
    userHtml: "周末带朋友喝咖啡，上次我夸好喝那家叫啥？",
    botHtml:
      "是湖边的「山间书屋」☕<br>记得你不喝冰的，他们家热澳白和肉桂卷你上次赞过，周六下午人少。",
  },
  {
    label: "读链",
    iconPath:
      "M10 13a5 5 0 0 0 7.1 0l2.8-2.8a5 5 0 0 0-7.1-7.1L11.2 4.7M14 11a5 5 0 0 0-7.1 0L4.1 13.8a5 5 0 0 0 7.1 7.1l1.6-1.6",
    userHtml: `<span class="demo-link"><span class="demo-link-icon">${icon("M6 3h9l4 4v14H5V3h1M9 11h6m-6 5h4", 15)}</span><span class="demo-link-meta"><strong>杭州三天两夜小众避坑攻略</strong><small>mp.weixin · 游记长文</small></span></span><span>帮我看值不值得去？</span>`,
    botHtml:
      "重点帮你提炼好了：<br>• 必去：龙井村清晨徒步、茅家埠<br>• 避坑：河坊街偏贵，灵隐寺需提前约",
  },
  {
    label: "创作",
    iconPath:
      "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Zm3 10 3.5-4 2.5 3 2-2.5 3 3.5M9.5 9.5h.01",
    userHtml: `<span class="demo-voice"><span class="demo-play" aria-hidden="true"></span><span class="demo-wave" aria-hidden="true"><i style="height:6px"></i><i style="height:12px"></i><i style="height:16px"></i><i style="height:9px"></i><i style="height:14px"></i><i style="height:17px"></i><i style="height:10px"></i><i style="height:15px"></i><i style="height:8px"></i><i style="height:12px"></i><i style="height:6px"></i></span><span class="demo-dur">0:06</span></span><span class="demo-sub">“帮我画张暖光咖啡馆手账配图”</span>`,
    botHtml: `<span class="demo-art"><svg class="demo-thumb" viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="cafe" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ffd59e"/><stop offset=".55" stop-color="#d98952"/><stop offset="1" stop-color="#5d3625"/></linearGradient></defs><rect width="48" height="48" rx="10" fill="url(#cafe)"/><circle cx="24" cy="14" r="7" fill="#fff3d6" opacity=".88"/><path d="M15 28h14v5a5 5 0 0 1-5 5h-4a5 5 0 0 1-5-5v-5Zm14 1h2a3 3 0 0 1 0 6h-2" fill="none" stroke="#fff7e8" stroke-width="2.2" stroke-linecap="round"/><path d="M19 24q1-3 0-5m5 5q1-3 0-5" fill="none" stroke="#fff7e8" stroke-width="1.6" stroke-linecap="round" opacity=".8"/></svg><span class="demo-art-meta"><strong>暖光手账配图.jpg</strong><small>已生成 · 1024×1024</small></span></span><span>画好啦！暖黄台灯配手冲咖啡，想换风格或改比例直接说。</span>`,
  },
  {
    label: "提醒",
    iconPath: "M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8M10 21h4",
    userHtml: "明早八点出门前提醒我带伞和充电宝",
    botHtml: `<span class="demo-chip">${icon("M12 6v6l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", 14)}<span>明天 08:00 · 定时提醒已登记</span></span><span>记好了！明早 8 点准时发消息叫你，顺便帮你看一眼实时降雨。</span>`,
  },
];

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
  --bg: #f2f6fd; --wash: #d6e9ff; --card: #fff; --top: #edf6ff;
  --text: #141c2c; --muted: #59677e; --blue: #0864d4; --bubble: #0871df;
  --field: #f4f6fa; --line: #dce4ef; --reply: #ebedf2;
  --warn: #8b440b; --warn-bg: #fff4e1; --ok: #096442; --ok-bg: #e7f9ef;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #080d16; --wash: #102a49; --card: #151b26; --top: #1a304c;
    --text: #f6f8fe; --muted: #aab8ce; --blue: #75bbff; --bubble: #096dd9;
    --field: #202835; --line: #343f50; --reply: #2d3645;
    --warn: #ffd598; --warn-bg: #45311e; --ok: #86efac; --ok-bg: #103d2d;
  }
}
* { box-sizing: border-box; margin: 0; padding: 0; }
[hidden] { display: none !important; }
body {
  min-height: 100vh; min-height: 100dvh;
  display: flex;
  padding: max(18px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  background: radial-gradient(ellipse at 50% 0, var(--wash), transparent 74%), var(--bg);
  color: var(--text);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  -webkit-font-smoothing: antialiased;
}
button, input { font: inherit; color: inherit; background: none; border: 0; }
button, summary, a { cursor: pointer; touch-action: manipulation; }
a { text-decoration: none; color: inherit; }
:focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; }
.shell { width: min(100%, 432px); margin: auto; min-width: 0; overflow-wrap: anywhere; }
.hero-card {
  background: linear-gradient(var(--top), transparent 174px), var(--card);
  border: 1px solid var(--card);
  padding: 25px clamp(16px, 5.5vw, 30px) 12px;
  border-radius: 32px;
  box-shadow: 0 20px 56px #10346512, 0 2px 6px #10346506;
}
.hero-head { text-align: center; }
.portrait { position: relative; margin: 0 auto 12px; width: 104px; height: 96px; display: grid; place-items: center; }
.sparkles { position: absolute; width: 210px; top: -4px; left: -53px; color: #59aaff; pointer-events: none; }
.brand-icon, .avatar-img { position: relative; width: 92px; height: 92px; object-fit: contain; filter: drop-shadow(0 10px 14px #1469dc2e); }
.avatar-img { width: 88px; height: 88px; border: 3px solid var(--card); border-radius: 50%; object-fit: cover; }
@media (prefers-reduced-motion: no-preference) {
  .brand-icon, .avatar-img { animation: arrive .42s ease-out; }
  @keyframes arrive { from { opacity: 0; transform: translateY(6px) scale(.92); } }
}
h1 { font-size: clamp(21px,6vw,26px); line-height: 1.3; letter-spacing: -.025em; }
.tagline { margin-top: 6px; color: var(--muted); font-size: 14px; }
.examples {
  margin: 22px auto 0; display: grid; grid-template-columns: repeat(4,1fr);
  padding: 3px; background: var(--field); border-radius: 13px;
}
.examples button, .secondary-btn, summary, .primary-btn, .copy-chip {
  display: flex; align-items: center; justify-content: center; gap: 5px;
  font-size: 14px; font-weight: 550; color: var(--muted); min-height: 44px;
}
.examples button { min-height: 36px; border-radius: 10px; font-size: 13.5px; }
.examples [aria-pressed="true"] { color: var(--blue); background: var(--card); box-shadow: 0 1px 4px #142b5026; }
.demo-chat { display: grid; gap: 10px; align-content: center; min-height: 172px; padding: 16px 5px 18px; }
.bubble { max-width: 92%; position: relative; padding: 9px 14px; border-radius: 20px; line-height: 1.48; font-size: 14.5px; display: grid; gap: 7px; }
.user { justify-self: end; background: var(--bubble); color: white; }
.bot { justify-self: start; background: var(--reply); }
.bubble::after {
  content: ""; position: absolute; bottom: 0; right: -5px; width: 16px; height: 15px;
  background: inherit; clip-path: path("M0 0H10Q10 11 16 15Q4 14 0 7Z");
}
.bot::after { right: auto; left: -5px; transform: scaleX(-1); }
.demo-link {
  display: flex; align-items: center; gap: 9px; padding: 7px 10px;
  border-radius: 12px; background: rgba(255, 255, 255, .17);
}
.demo-link-icon {
  width: 28px; height: 28px; border-radius: 8px; flex-shrink: 0;
  display: grid; place-items: center; background: rgba(255, 255, 255, .22);
}
.demo-link-meta, .demo-art-meta { display: grid; gap: 1px; min-width: 0; text-align: left; }
.demo-link-meta strong, .demo-art-meta strong { font-size: 13px; font-weight: 600; line-height: 1.3; }
.demo-link-meta small { font-size: 11.5px; opacity: .82; line-height: 1.25; }
.demo-voice { display: flex; align-items: center; gap: 8px; }
.demo-play {
  width: 22px; height: 22px; border-radius: 50%; flex-shrink: 0;
  background: rgba(255, 255, 255, .24); position: relative;
}
.demo-play::after {
  content: ""; position: absolute; left: 9px; top: 6px;
  border: 5px solid transparent; border-left: 7px solid #fff; border-right: 0;
}
.demo-wave { display: flex; align-items: center; gap: 3px; height: 18px; }
.demo-wave i { display: block; width: 2.5px; border-radius: 2px; background: rgba(255, 255, 255, .92); }
.demo-dur { font-size: 12px; font-variant-numeric: tabular-nums; opacity: .88; margin-left: 2px; }
.demo-sub { font-size: 13px; opacity: .9; }
.demo-art {
  display: flex; align-items: center; gap: 10px; padding: 6px 10px 6px 6px;
  border-radius: 13px; background: var(--card); border: 1px solid var(--line);
}
.demo-thumb { width: 42px; height: 42px; flex-shrink: 0; border-radius: 9px; display: block; }
.demo-art-meta small { font-size: 11.5px; color: var(--muted); line-height: 1.25; }
.demo-chip {
  display: inline-flex; align-items: center; gap: 5px; width: fit-content;
  padding: 3px 9px; border-radius: 999px; font-size: 12px; font-weight: 600;
  color: var(--ok); background: var(--ok-bg);
}
.form-section { border-top: 1px solid var(--line); padding-top: 19px; }
.field-label { display: block; font-weight: 600; margin-bottom: 8px; }
.name-field { position: relative; }
.name-field svg { position: absolute; left: 15px; top: 16px; color: var(--muted); pointer-events: none; }
.name-input {
  width: 100%; height: 50px; padding: 0 14px 0 42px; font-size: 16px; border-radius: 15px;
  border: 1px solid var(--line); background: var(--field);
}
.name-input::placeholder { color: var(--muted); opacity: .85; }
.primary-btn {
  width: 100%; min-height: 52px; margin-top: 13px; border-radius: 16px;
  background: linear-gradient(#117af0, #0562db); color: white; font-size: 16px;
  box-shadow: 0 5px 12px #0262dc26; gap: 9px;
}
.primary-btn:hover { filter: brightness(.94); }
.primary-btn:disabled { opacity: .65; cursor: wait; }
.hint, .brand-footer, .expiry { text-align: center; color: var(--muted); font-size: 12px; }
.hint { margin: 11px 0 14px; }
.banner { display: none; border-radius: 12px; padding: 10px 12px; margin-bottom: 12px; font-size: 14px; }
.banner.show { display: block; margin-top: 12px; }
.warn { color: var(--warn); background: var(--warn-bg); }
.ok { color: var(--ok); background: var(--ok-bg); }
.fallback-box { display: none; background: var(--field); padding: 12px; border-radius: 16px; font-size: 13px; margin-bottom: 12px; }
.fallback-box.show { display: block; }
.fallback-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.fallback-code { user-select: all; font-size: 14px; }
.copy-chip, .secondary-btn { color: var(--blue); flex-shrink: 0; }
.utilities { display: grid; grid-template-columns: 1fr 1fr; align-items: start; border-top: 1px solid var(--line); padding-top: 6px; }
.utilities a { grid-column: 1; grid-row: 1; z-index: 1; }
details { grid-column: 1/-1; grid-row: 1; }
summary { list-style: none; margin-left: 50%; }
summary::-webkit-details-marker { display: none; }
details p { font-size: 14px; color: var(--muted); white-space: pre-wrap; padding: 8px 4px; }
.expiry { margin-top: 18px; }
.brand-footer { margin-top: 5px; }
.brand-footer a:hover { text-decoration: underline; }
.unavailable { padding-block: 42px; }
.unavailable .tagline { max-width: 25em; margin: 12px auto 0; }
@media (max-width: 360px), (max-height: 720px) {
  .hero-card { padding: 16px 14px 8px; border-radius: 24px; }
  .portrait { transform: scale(.78); margin: -8px auto 0; }
  .examples { margin-top: 14px; }
  .examples button { gap: 3px; font-size: 12.5px; }
  .demo-chat { min-height: 156px; padding-block: 12px; }
  .bubble { font-size: 13.5px; }
  .form-section { padding-top: 12px; }
}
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
  <link rel="icon" type="image/png" href="/invite/brand-icon.png" />
  <link rel="apple-touch-icon" href="/invite/brand-icon.png" />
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
        ${renderAvatarMarkup(input.botDisplayName, input.botAvatarDataUrl)}
        <h1>你好，我是${escapeHtml(input.botDisplayName)}</h1>
        <p class="tagline">${escapeHtml(input.botTagline)}</p>
      </div>

      <section id="demo" aria-label="iMessage 对话示例">
        <div class="examples" role="group" aria-label="切换对话示例">
          ${examples.map((item, i) => `<button type="button" aria-pressed="${i === 0}" aria-controls="example-${i}">${icon(item.iconPath, 16)}${item.label}</button>`).join("")}
        </div>
        ${examples
          .map(
            (
              item,
              i,
            ) => `<div class="demo-chat" id="example-${i}"${i ? " hidden" : ""}>
          <div class="bubble user">${item.userHtml}</div>
          <div class="bubble bot">${item.botHtml}</div>
        </div>`,
          )
          .join("")}
      </section>

      <div id="env-banner" class="banner warn" role="status"></div>
      <form id="invite-form" class="form-section" novalidate>
        <label class="field-label" for="invitee-name">怎么称呼你？</label>
        <div class="name-field">
          ${icon("M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0")}
          <input
            id="invitee-name"
            class="name-input"
            type="text"
            name="name"
            maxlength="40"
            autocomplete="nickname"
            placeholder="输入你的昵称"
            value="${initialName}"
            required
          />
        </div>

        <button id="launch-btn" class="primary-btn" type="submit">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C6 2 1 6 1 11c0 3 2 6 5 7q0 2-3 4 5 0 7-2C17 21 23 17 23 11c0-5-5-9-11-9Z"/></svg>
          <span id="launch-label">在 iMessage 中开始对话</span>
        </button>
        <p class="hint" id="hint">打开「信息」后，发送预填消息即可激活</p>

        <div id="status-banner" class="banner" role="alert"></div>

        <div id="fallback-box" class="fallback-box">
          <div>
            复制账号和口令，在「信息」里手动发送。
          </div>
          <div class="fallback-row">
            <span id="fb-address" class="fallback-code"></span>
            <button type="button" class="copy-chip" data-copy="fb-address">复制账号</button>
          </div>
          <div class="fallback-row">
            <span id="fb-message" class="fallback-code"></span>
            <button type="button" class="copy-chip" data-copy="fb-message">复制口令</button>
          </div>
          <a id="fb-retry-sms" class="secondary-btn" href="#">重新打开 iMessage</a>
        </div>

        <div class="utilities">
          <a class="secondary-btn" href="${escapeHtml(vcardEndpoint)}" download="${escapeHtml(input.vcardFilename)}">
            ${icon("M15 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM3 21a8 7 0 0 1 13-5m4-3v8m-4-4h8")}保存联系人
          </a>
          <details>
            <summary>${icon("M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM9 12l2 2 4-5")}隐私说明</summary>
            <p>${escapeHtml(input.privacyNotice)}</p>
          </details>
        </div>
      </form>
    </section>
    <p class="expiry">单人一次性邀请 · <time datetime="${escapeHtml(input.expiresAtIso)}"></time> 前有效</p>
    ${renderFooterMarkup(input.brandFooterText, input.brandFooterUrl)}
  </main>

  <script>
    (function () {
      var ua = navigator.userAgent || "";
      var isWeChat = /MicroMessenger|wxwork/i.test(ua);
      var isApple = /iPhone|iPad|iPod|Macintosh/i.test(ua);
      var expiry = document.querySelector("time");
      expiry.textContent = new Date(expiry.dateTime).toLocaleString("zh-CN", {
        month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false
      });
      var examples = document.querySelectorAll(".examples button");
      examples.forEach(function (button) {
        button.addEventListener("click", function () {
          examples.forEach(function (option) {
            option.setAttribute("aria-pressed", String(option === button));
            document.getElementById(option.getAttribute("aria-controls")).hidden = option !== button;
          });
        });
      });
      var manual = isWeChat || !isApple;
      var envBanner = document.getElementById("env-banner");
      var label = document.getElementById("launch-label");
      var hint = document.getElementById("hint");
      if (manual) {
        envBanner.textContent = isWeChat
          ? "微信内请点右上角「…」用 Safari 打开，或在下方获取激活口令。"
          : "请在 iPhone、iPad 或 Mac 上打开此链接，或复制口令到 Apple 设备。";
        envBanner.classList.add("show");
        label.textContent = "获取激活口令";
        hint.textContent = "在 iMessage 中发送口令即可激活";
      }
      var defaultLabel = label.textContent;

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
        var prev = el.textContent;
        var timer;
        el.addEventListener("click", async function () {
          var target = document.getElementById(el.getAttribute("data-copy"));
          try {
            await navigator.clipboard.writeText(target.textContent);
            clearTimeout(timer);
            el.textContent = "已复制";
            timer = setTimeout(function () { el.textContent = prev; }, 1600);
          } catch {
            var range = document.createRange();
            range.selectNodeContents(target);
            var selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            showStatus("请手动复制选中的内容。", false);
          }
        });
      });

      input.addEventListener("input", function () {
        fallbackBox.classList.remove("show");
        statusBanner.classList.remove("show");
        document.getElementById("demo").hidden = btn.hidden = hint.hidden = false;
        envBanner.hidden = false;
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
        input.readOnly = true;
        label.textContent = "正在准备邀请…";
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
            document.getElementById("demo").hidden = btn.hidden = hint.hidden = envBanner.hidden = true;
            fbRetry.hidden = manual;
            showStatus("称呼已登记为「" + d.inviteeName + "」。请在「信息」中发送口令完成激活。", true);
            if (!manual) {
              window.location.href = d.smsUrl;
            }
          })
          .catch(function () {
            showStatus("网络异常，请稍后重试。", false);
          })
          .finally(function () {
            btn.disabled = false;
            input.readOnly = false;
            label.textContent = defaultLabel;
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
  <link rel="icon" type="image/png" href="/invite/brand-icon.png" />
  <link rel="apple-touch-icon" href="/invite/brand-icon.png" />
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main class="shell">
    <section class="hero-card unavailable">
      <div class="hero-head">
        ${renderAvatarMarkup(input.botDisplayName, input.botAvatarDataUrl)}
        <h1>该邀请链接已失效</h1>
        <p class="tagline">邀请已使用、过期或被撤销。请联系邀请人，获取新的链接或二维码。</p>
      </div>
    </section>
    ${renderFooterMarkup(input.brandFooterText, input.brandFooterUrl)}
  </main>
</body>
</html>`;
}
