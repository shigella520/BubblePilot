import sharp from "sharp";
import type { ImageInputDiagnostic } from "./ai-types.js";
import { executionPolicy } from "./execution-policy.js";

export const imageInputProcessingVersion =
  "bluebubbles-compatible-exif-v2" as const;

export class ImageInputError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function imageMime(body: Buffer): string | null {
  if (
    body.length >= 3 &&
    body[0] === 0xff &&
    body[1] === 0xd8 &&
    body[2] === 0xff
  )
    return "image/jpeg";
  if (
    body.length >= 8 &&
    body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (
    body.length >= 6 &&
    ["GIF87a", "GIF89a"].includes(body.subarray(0, 6).toString("ascii"))
  )
    return "image/gif";
  if (
    body.length >= 12 &&
    body.subarray(0, 4).toString("ascii") === "RIFF" &&
    body.subarray(8, 12).toString("ascii") === "WEBP"
  )
    return "image/webp";
  return null;
}

function downsampleTargetDimensions(
  width: number,
  height: number,
  orientation: number | undefined,
): {
  needsResize: boolean;
  orientedWidth: number;
  orientedHeight: number;
  targetWidth: number;
  targetHeight: number;
} {
  const swapped = orientation !== undefined && orientation >= 5;
  const orientedWidth = swapped ? height : width;
  const orientedHeight = swapped ? width : height;
  const pixels = orientedWidth * orientedHeight;
  const maxEdge = Math.max(orientedWidth, orientedHeight);
  const needsResize =
    pixels > executionPolicy.image.maxWorkingPixels ||
    maxEdge > executionPolicy.image.maxWorkingEdge;
  if (!needsResize) {
    return {
      needsResize: false,
      orientedWidth,
      orientedHeight,
      targetWidth: orientedWidth,
      targetHeight: orientedHeight,
    };
  }
  const scale = Math.min(
    1,
    Math.sqrt(executionPolicy.image.downsampleTargetPixels / pixels),
    executionPolicy.image.downsampleMaxEdge / maxEdge,
  );
  return {
    needsResize: true,
    orientedWidth,
    orientedHeight,
    targetWidth: Math.max(1, Math.round(orientedWidth * scale)),
    targetHeight: Math.max(1, Math.round(orientedHeight * scale)),
  };
}

/**
 * Normalize EXIF-tagged or oversized (>16MP / >8192px) images.
 * Untagged normal-sized images (including animations) stay byte-identical.
 */
export async function normalizeImageInput(
  body: Buffer,
  maximumBytes: number,
  version: ImageInputDiagnostic["processingVersion"] = imageInputProcessingVersion,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (body.length > maximumBytes)
    throw new ImageInputError("AI_IMAGE_TOO_LARGE");
  const mimeType = imageMime(body);
  if (!mimeType) throw new ImageInputError("AI_IMAGE_INVALID_CONTENT");
  const image = sharp(body, {
    limitInputPixels: executionPolicy.image.maxInputPixels,
    animated: false,
  });
  let metadata;
  try {
    metadata = await image.metadata();
  } catch {
    throw new ImageInputError("AI_IMAGE_INVALID_CONTENT");
  }
  signal?.throwIfAborted();
  const width = metadata.width ?? 0;
  const height = metadata.pageHeight ?? metadata.height ?? 0;
  const plan =
    width > 0 && height > 0
      ? downsampleTargetDimensions(width, height, metadata.orientation)
      : null;
  const needsResize = plan?.needsResize === true;
  if (
    version === "bluebubbles-compatible-original-false" ||
    (metadata.orientation === undefined && !needsResize)
  )
    return {
      body,
      mimeType,
      width: metadata.width ?? null,
      height: metadata.height ?? null,
    };
  // Do not silently flatten a tagged or oversized animation into its first frame.
  if ((metadata.pages ?? 1) > 1)
    throw new ImageInputError(
      metadata.orientation !== undefined
        ? "AI_IMAGE_ORIENTATION_UNSUPPORTED"
        : "AI_IMAGE_INVALID_CONTENT",
    );
  let normalized;
  try {
    // autoOrient handles all eight EXIF orientations, including mirrored axes.
    // Sharp's default output strips metadata, so no stale direction can be applied twice.
    image.autoOrient();
    if (needsResize && plan) {
      image.resize({
        width: plan.targetWidth,
        height: plan.targetHeight,
        fit: "inside",
        withoutEnlargement: true,
      });
    }
    if (mimeType === "image/jpeg")
      image.jpeg(
        needsResize
          ? { quality: 90 }
          : { quality: 95, chromaSubsampling: "4:4:4" },
      );
    else if (mimeType === "image/webp")
      image.webp(needsResize ? { quality: 90 } : { lossless: true });
    else if (mimeType === "image/png" && needsResize)
      image.png({ compressionLevel: 9 });
    normalized = await image.toBuffer({ resolveWithObject: true });
  } catch {
    throw new ImageInputError(
      needsResize ? "AI_IMAGE_INVALID_CONTENT" : "AI_IMAGE_ORIENTATION_FAILED",
    );
  }
  signal?.throwIfAborted();
  if (normalized.data.length > maximumBytes)
    throw new ImageInputError("AI_IMAGE_TOO_LARGE");
  return {
    body: normalized.data,
    mimeType,
    width: normalized.info.width,
    height: normalized.info.height,
  };
}

export interface GeneratorImageDownsampleResult {
  body: Buffer;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
}

/**
 * Checks a staged chat photo destined for the standalone image generator.
 * - Rejects images exceeding maxInputPixels (~80MP) before upload.
 * - Stream-downsamples oversized static photos (>16MP or >8192px edge) into a
 *   clean working-resolution image (<=4MP / <=4096px edge) so the generator
 *   and upstream image-edit API receive a crisp, bounded input.
 * - Returns null when the file is already within working dimensions or cannot
 *   be inspected locally (preserving downstream validation behavior).
 */
export async function normalizeGeneratorImageFile(
  file: string,
  extension: string,
  maximumBytes: number,
  signal?: AbortSignal,
): Promise<GeneratorImageDownsampleResult | null> {
  signal?.throwIfAborted();
  let metadata;
  try {
    metadata = await sharp(file, {
      limitInputPixels: false,
      animated: true,
    }).metadata();
  } catch {
    return null;
  }
  signal?.throwIfAborted();
  const width = metadata.width ?? 0;
  const height = metadata.pageHeight ?? metadata.height ?? 0;
  if (!width || !height) return null;
  if (width * height > executionPolicy.image.maxInputPixels)
    throw new ImageInputError("AI_IMAGE_PIXELS_EXCEEDED");
  if ((metadata.pages ?? 1) > 1) return null;
  const plan = downsampleTargetDimensions(width, height, metadata.orientation);
  if (!plan.needsResize) return null;

  const pipeline = sharp(file, {
    limitInputPixels: executionPolicy.image.maxInputPixels,
    animated: false,
  })
    .autoOrient()
    .resize({
      width: plan.targetWidth,
      height: plan.targetHeight,
      fit: "inside",
      withoutEnlargement: true,
    });
  if (extension === "jpg" || extension === "jpeg")
    pipeline.jpeg({ quality: 90 });
  else if (extension === "webp") pipeline.webp({ quality: 90 });
  else if (extension === "png") pipeline.png({ compressionLevel: 9 });
  else return null;

  let normalized;
  try {
    normalized = await pipeline.toBuffer({ resolveWithObject: true });
  } catch {
    throw new ImageInputError("AI_IMAGE_INVALID_CONTENT");
  }
  signal?.throwIfAborted();
  if (normalized.data.length > maximumBytes)
    throw new ImageInputError("AI_IMAGE_TOO_LARGE");
  return {
    body: normalized.data,
    width: normalized.info.width,
    height: normalized.info.height,
    originalWidth: plan.orientedWidth,
    originalHeight: plan.orientedHeight,
  };
}
