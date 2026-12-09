import { loadBuffer } from "cheerio";

import type { LinkPreviewItem } from "../../ingestion/link-preview.js";
import {
  fetchPublicResource,
  MAX_PUBLIC_RESOURCE_BYTES,
  OpenGraphFetchError,
  validatePublicUrl,
  type PublicResource,
  type PublicResourceFetchPolicy,
} from "../../shared/public-fetch.js";

export {
  createPinnedLookup,
  fetchPublicResource,
  isPublicResourceAddressAllowed,
  OpenGraphFetchError,
  type PublicResource,
  type PublicResourceFetchPolicy,
} from "../../shared/public-fetch.js";

function clean(value: string | undefined, limit: number): string | null {
  const result = (value ?? "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, limit);
  return result.length === 0 ? null : result;
}

async function fetchHtml(
  initialUrl: string,
  timeoutMs: number,
  policy: PublicResourceFetchPolicy,
): Promise<PublicResource> {
  const response = await fetchPublicResource(
    initialUrl,
    timeoutMs,
    MAX_PUBLIC_RESOURCE_BYTES,
    "text/html,application/xhtml+xml;q=0.9",
    policy,
  );
  const contentType = response.headers["content-type"] ?? "";
  if (!/^text\/html\b|^application\/xhtml\+xml\b/iu.test(contentType))
    throw new OpenGraphFetchError(
      "LINK_PREVIEW_OG_INVALID_CONTENT_TYPE",
      "The URL did not return HTML.",
      response.status,
    );
  return response;
}

function meta(
  $: ReturnType<typeof loadBuffer>,
  property: string,
  name = property,
): string | undefined {
  return (
    $(`meta[property="${property}"]`).first().attr("content") ??
    $(`meta[name="${name}"]`).first().attr("content")
  );
}

export class OpenGraphClient {
  constructor(
    private readonly trustedHosts: () => Promise<readonly string[]> = () =>
      Promise.resolve([]),
  ) {}
  async fetch(url: string, timeoutMs: number): Promise<LinkPreviewItem | null> {
    const response = await fetchHtml(url, timeoutMs, {
      trustedProxyHosts: await this.trustedHosts(),
    });
    const $ = loadBuffer(response.body);
    const title = clean(
      meta($, "og:title", "twitter:title") ?? $("title").first().text(),
      500,
    );
    const summary = clean(
      meta($, "og:description", "twitter:description") ??
        $("meta[name=description]").first().attr("content"),
      2_000,
    );
    const siteName = clean(meta($, "og:site_name"), 200);
    const imageValue = clean(meta($, "og:image", "twitter:image"), 2_048);
    let imageUrl: string | null = null;
    if (imageValue !== null) {
      try {
        imageUrl = validatePublicUrl(imageValue, response.url).toString();
      } catch {
        imageUrl = null;
      }
    }
    if (
      title === null &&
      summary === null &&
      siteName === null &&
      imageUrl === null
    )
      return null;
    return {
      source: "open-graph",
      url: response.url.toString(),
      originalUrl: validatePublicUrl(url).toString(),
      title,
      summary,
      siteName,
      imageAvailable: imageUrl !== null,
      imageUrl,
      imageSource: imageUrl === null ? null : "open-graph",
      iconAvailable:
        $("link[rel~='icon'],link[rel='apple-touch-icon']").length > 0,
    };
  }
}
