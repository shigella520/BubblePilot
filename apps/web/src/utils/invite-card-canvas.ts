export interface InviteCardRenderInput {
  readonly qrSrc: string;
  readonly iconSrc: string;
  readonly isCustomAvatar: boolean;
  readonly roleName: string;
  readonly tagline: string;
  readonly expiresText: string;
  readonly brandFooterText: string;
}

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image load failed"));
    img.src = src;
  });
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function drawSparkle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  alpha: number,
) {
  ctx.save();
  ctx.fillStyle = `rgba(62, 152, 255, ${alpha})`;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.quadraticCurveTo(cx + r * 0.16, cy - r * 0.16, cx + r, cy);
  ctx.quadraticCurveTo(cx + r * 0.16, cy + r * 0.16, cx, cy + r);
  ctx.quadraticCurveTo(cx - r * 0.16, cy + r * 0.16, cx - r, cy);
  ctx.quadraticCurveTo(cx - r * 0.16, cy - r * 0.16, cx, cy - r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.trim().replaceAll(/\s+/gu, " ");
  if (!clean) return [];
  const chars = [...clean];
  const lines: string[] = [];
  let current = "";
  for (const ch of chars) {
    const next = current + ch;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
    } else if (lines.length + 1 >= maxLines) {
      let trimmed = current;
      while (
        trimmed.length > 0 &&
        ctx.measureText(`${trimmed}…`).width > maxWidth
      ) {
        trimmed = trimmed.slice(0, -1);
      }
      lines.push(`${trimmed}…`);
      return lines;
    } else {
      lines.push(current);
      current = ch;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function fitSingleLineFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxSize: number,
  minSize: number,
  weight: number,
): number {
  for (let size = maxSize; size >= minSize; size -= 2) {
    ctx.font = `${weight} ${size}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) return size;
  }
  return minSize;
}

async function renderInviteCardCanvas(
  input: InviteCardRenderInput,
): Promise<HTMLCanvasElement> {
  const width = 960;
  const height = 1280;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context is unavailable.");
  }

  const [qrImage, iconImage] = await Promise.all([
    loadImage(input.qrSrc),
    loadImage(input.iconSrc).catch(() => null),
  ]);

  // 1. Soft Apple cool-blue outer backdrop
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#eef5ff");
  bg.addColorStop(0.55, "#e4f0ff");
  bg.addColorStop(1, "#f4f8ff");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Subtle top ambient radial highlight
  const glow = ctx.createRadialGradient(
    width / 2,
    180,
    40,
    width / 2,
    180,
    560,
  );
  glow.addColorStop(0, "rgba(76, 162, 255, 0.22)");
  glow.addColorStop(1, "rgba(76, 162, 255, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // 2. Elevated white rounded invitation card
  const cardX = 56;
  const cardY = 56;
  const cardW = width - cardX * 2;
  const cardH = height - cardY * 2;
  const cardR = 52;

  ctx.save();
  ctx.shadowColor = "rgba(16, 52, 101, 0.14)";
  ctx.shadowBlur = 46;
  ctx.shadowOffsetY = 18;
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, cardR);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();

  // Inner top cool-blue gradient wash clipped inside card
  ctx.save();
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, cardR);
  ctx.clip();
  const topWash = ctx.createLinearGradient(0, cardY, 0, cardY + 380);
  topWash.addColorStop(0, "#eaf4ff");
  topWash.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = topWash;
  ctx.fillRect(cardX, cardY, cardW, 380);
  ctx.restore();

  // Hairline card border
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, cardR);
  ctx.strokeStyle = "rgba(20, 44, 80, 0.08)";
  ctx.lineWidth = 2;
  ctx.stroke();

  const centerX = width / 2;

  // 3. Brand icon or custom avatar + subtle sparkles
  drawSparkle(ctx, centerX - 118, 178, 14, 0.72);
  drawSparkle(ctx, centerX + 124, 152, 10, 0.6);
  ctx.save();
  ctx.fillStyle = "rgba(89, 170, 255, 0.42)";
  ctx.beginPath();
  ctx.arc(centerX - 146, 224, 4.5, 0, Math.PI * 2);
  ctx.arc(centerX + 148, 214, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const iconCenterY = 188;
  if (iconImage) {
    if (input.isCustomAvatar) {
      const size = 112;
      ctx.save();
      ctx.shadowColor = "rgba(20, 105, 220, 0.22)";
      ctx.shadowBlur = 22;
      ctx.shadowOffsetY = 10;
      ctx.beginPath();
      ctx.arc(centerX, iconCenterY, size / 2 + 4, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(centerX, iconCenterY, size / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(
        iconImage,
        centerX - size / 2,
        iconCenterY - size / 2,
        size,
        size,
      );
      ctx.restore();
    } else {
      const size = 128;
      ctx.save();
      ctx.shadowColor = "rgba(20, 105, 220, 0.22)";
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 12;
      ctx.drawImage(
        iconImage,
        centerX - size / 2,
        iconCenterY - size / 2,
        size,
        size,
      );
      ctx.restore();
    }
  }

  // 4. Kicker, title, tagline
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  ctx.font = `600 24px ${FONT_STACK}`;
  ctx.fillStyle = "#0864d4";
  ctx.fillText("iMessage · 单人专属邀请", centerX, 286);

  const heading = `你好，我是${input.roleName.trim() || "助理"}`;
  const headingSize = fitSingleLineFontSize(
    ctx,
    heading,
    cardW - 112,
    46,
    30,
    700,
  );
  ctx.font = `700 ${headingSize}px ${FONT_STACK}`;
  ctx.fillStyle = "#141c2c";
  const headingLines = wrapTextLines(ctx, heading, cardW - 112, 1);
  ctx.fillText(headingLines[0] ?? heading, centerX, 346);

  ctx.font = `400 25px ${FONT_STACK}`;
  ctx.fillStyle = "#59677e";
  const taglineLines = wrapTextLines(ctx, input.tagline, cardW - 136, 2);
  const [firstTagline, secondTagline] = taglineLines;
  if (firstTagline && !secondTagline) {
    ctx.fillText(firstTagline, centerX, 404);
  } else if (firstTagline && secondTagline) {
    ctx.fillText(firstTagline, centerX, 396);
    ctx.fillText(secondTagline, centerX, 430);
  }

  // 5. Elevated QR code container
  const qrFrameSize = 480;
  const qrFrameX = centerX - qrFrameSize / 2;
  const qrFrameY = 472;
  const qrFrameR = 40;

  ctx.save();
  ctx.shadowColor = "rgba(16, 52, 101, 0.1)";
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  roundedRectPath(ctx, qrFrameX, qrFrameY, qrFrameSize, qrFrameSize, qrFrameR);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();

  roundedRectPath(ctx, qrFrameX, qrFrameY, qrFrameSize, qrFrameSize, qrFrameR);
  ctx.strokeStyle = "#dce4ef";
  ctx.lineWidth = 2;
  ctx.stroke();

  const qrDrawSize = 412;
  const qrDrawX = centerX - qrDrawSize / 2;
  const qrDrawY = qrFrameY + (qrFrameSize - qrDrawSize) / 2;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qrImage, qrDrawX, qrDrawY, qrDrawSize, qrDrawSize);
  ctx.restore();

  // 6. Scan instruction, expiry pill, and brand footer
  ctx.font = `600 26px ${FONT_STACK}`;
  ctx.fillStyle = "#141c2c";
  ctx.fillText("使用 iPhone 相机扫码，在「信息」中开始对话", centerX, 1020);

  const metaText = `${input.expiresText} · 仅限一人激活`;
  ctx.font = `500 22px ${FONT_STACK}`;
  const pillTextWidth = ctx.measureText(metaText).width;
  const pillW = Math.min(cardW - 96, pillTextWidth + 56);
  const pillH = 48;
  const pillX = centerX - pillW / 2;
  const pillY = 1064;
  roundedRectPath(ctx, pillX, pillY, pillW, pillH, 24);
  ctx.fillStyle = "#f2f6fd";
  ctx.fill();
  ctx.fillStyle = "#59677e";
  ctx.fillText(metaText, centerX, pillY + pillH / 2 + 1);

  if (input.brandFooterText.trim()) {
    ctx.font = `500 20px ${FONT_STACK}`;
    ctx.fillStyle = "#8a97ab";
    ctx.fillText(input.brandFooterText.trim(), centerX, 1158);
  }

  return canvas;
}

export async function renderInviteCardPng(
  input: InviteCardRenderInput,
): Promise<string> {
  const canvas = await renderInviteCardCanvas(input);
  return canvas.toDataURL("image/png");
}

export async function renderInviteCardBlob(
  input: InviteCardRenderInput,
): Promise<Blob> {
  const canvas = await renderInviteCardCanvas(input);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Canvas PNG blob export failed."));
    }, "image/png");
  });
}
