import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  normalizeGeneratorImageFile,
  normalizeImageInput,
} from "../modules/ai/image-input-processing.js";
import { exifImage, tileValues } from "./support/exif-image.js";

describe("EXIF image input normalization", () => {
  it.each([
    [1, [20, 60, 100, 140, 180, 220]],
    [2, [100, 60, 20, 220, 180, 140]],
    [3, [220, 180, 140, 100, 60, 20]],
    [4, [140, 180, 220, 20, 60, 100]],
    [5, [20, 140, 60, 180, 100, 220]],
    [6, [140, 20, 180, 60, 220, 100]],
    [7, [220, 100, 180, 60, 140, 20]],
    [8, [100, 220, 60, 180, 20, 140]],
  ] as const)(
    "bakes orientation %i into pixels and removes the tag",
    async (orientation, expected) => {
      const input = await exifImage(orientation);
      const output = await normalizeImageInput(input, 100_000);
      expect(await tileValues(output.body)).toEqual(expected);
      expect([output.width, output.height]).toEqual(
        orientation >= 5 ? [40, 60] : [60, 40],
      );
      const metadata = await sharp(output.body).metadata();
      expect(metadata.orientation).toBeUndefined();
      expect(metadata.exif).toBeUndefined();
      expect((await normalizeImageInput(output.body, 100_000)).body).toEqual(
        output.body,
      );
    },
  );

  it.each(["jpeg", "webp"] as const)(
    "preserves %s format and corrects a half-turn",
    async (format) => {
      const output = await normalizeImageInput(
        await exifImage(3, format),
        100_000,
      );
      expect(output.mimeType).toBe(`image/${format}`);
      expect((await sharp(output.body).metadata()).orientation).toBeUndefined();
      const pixels = await tileValues(output.body);
      for (const [i, value] of [220, 180, 140, 100, 60, 20].entries())
        expect(Math.abs(pixels[i]! - value)).toBeLessThanOrEqual(3);
    },
  );

  it("keeps an untagged animation and legacy diagnostics byte-for-byte", async () => {
    const gif = await sharp(
      Buffer.concat([Buffer.alloc(12, 20), Buffer.alloc(12, 220)]),
      {
        raw: { width: 2, height: 4, channels: 3, pageHeight: 2 },
      },
    )
      .gif({ delay: [100, 100] })
      .toBuffer();
    expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(2);
    expect((await normalizeImageInput(gif, 100_000)).body).toEqual(gif);
    const old = await exifImage(6);
    expect(
      (
        await normalizeImageInput(
          old,
          100_000,
          "bluebubbles-compatible-original-false",
        )
      ).body,
    ).toEqual(old);
  });

  it("rejects invalid content, input/output oversize and cancellation", async () => {
    await expect(
      normalizeImageInput(Buffer.from("not an image"), 1000),
    ).rejects.toMatchObject({ code: "AI_IMAGE_INVALID_CONTENT" });
    const input = await exifImage(3);
    await expect(
      normalizeImageInput(input, input.length - 1),
    ).rejects.toMatchObject({ code: "AI_IMAGE_TOO_LARGE" });
    // Low-quality compressed noise expands when normalized to legible JPEG.
    const noise = Buffer.from(
      Array.from({ length: 90_000 }, (_, i) => (i * 71 + (i >> 4) * 31) % 256),
    );
    const jpeg = await sharp(noise, {
      raw: { width: 200, height: 150, channels: 3 },
    })
      .jpeg({ quality: 10 })
      .withMetadata({ orientation: 3 })
      .toBuffer();
    expect(
      (await normalizeImageInput(jpeg, 1_000_000)).body.length,
    ).toBeGreaterThan(jpeg.length);
    await expect(normalizeImageInput(jpeg, jpeg.length)).rejects.toMatchObject({
      code: "AI_IMAGE_TOO_LARGE",
    });
    await expect(
      normalizeImageInput(input, 100_000, undefined, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("downsamples oversized 48.9MP camera photos cleanly while keeping tall screenshots intact", async () => {
    // 8568x5712 (~48.94MP) solid-color JPEG compresses to a small fixture while
    // exercising the exact pixel-limit and shrink-on-load path.
    const hugeJpeg = await sharp({
      create: {
        width: 8568,
        height: 5712,
        channels: 3,
        background: { r: 60, g: 120, b: 180 },
      },
    })
      .jpeg({ quality: 80 })
      .toBuffer();

    const normalized = await normalizeImageInput(hugeJpeg, 10 * 1024 * 1024);
    expect(normalized.mimeType).toBe("image/jpeg");
    expect(normalized.width).toBeLessThanOrEqual(2500);
    expect(normalized.height).toBeLessThanOrEqual(1700);
    expect(
      (normalized.width ?? 0) * (normalized.height ?? 0),
    ).toBeLessThanOrEqual(4_100_000);

    const dir = await mkdtemp(join(tmpdir(), "bp-img-downsample-"));
    try {
      const file = join(dir, "huge.jpeg");
      await writeFile(file, hugeJpeg);
      const gen = await normalizeGeneratorImageFile(
        file,
        "jpeg",
        10 * 1024 * 1024,
      );
      expect(gen).not.toBeNull();
      expect(gen!.originalWidth).toBe(8568);
      expect(gen!.originalHeight).toBe(5712);
      expect(gen!.width).toBeLessThanOrEqual(2500);
      expect(gen!.height).toBeLessThanOrEqual(1700);
      const genMeta = await sharp(gen!.body).metadata();
      expect(genMeta.format).toBe("jpeg");
      expect(genMeta.width).toBe(gen!.width);
      expect(genMeta.height).toBe(gen!.height);

      // Tall screenshot within working pixel/edge limits (1100x8038 = 8.84MP) stays untouched.
      const tallPng = await sharp({
        create: {
          width: 1100,
          height: 8038,
          channels: 3,
          background: { r: 240, g: 240, b: 240 },
        },
      })
        .png({ compressionLevel: 9 })
        .toBuffer();
      const tallNorm = await normalizeImageInput(tallPng, 10 * 1024 * 1024);
      expect(tallNorm.body).toEqual(tallPng);
      const tallFile = join(dir, "tall.png");
      await writeFile(tallFile, tallPng);
      expect(
        await normalizeGeneratorImageFile(tallFile, "png", 10 * 1024 * 1024),
      ).toBeNull();

      // Beyond the 80MP safety guard (10000x9000 = 90MP) is rejected before decoding.
      const extreme = await sharp({
        create: {
          width: 10000,
          height: 9000,
          channels: 3,
          background: { r: 0, g: 0, b: 0 },
        },
      })
        .jpeg({ quality: 20 })
        .toBuffer();
      await expect(
        normalizeImageInput(extreme, 10 * 1024 * 1024),
      ).rejects.toMatchObject({ code: "AI_IMAGE_INVALID_CONTENT" });
      const extremeFile = join(dir, "extreme.jpeg");
      await writeFile(extremeFile, extreme);
      await expect(
        normalizeGeneratorImageFile(extremeFile, "jpeg", 10 * 1024 * 1024),
      ).rejects.toMatchObject({ code: "AI_IMAGE_PIXELS_EXCEEDED" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
