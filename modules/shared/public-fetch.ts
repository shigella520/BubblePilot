import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

import {
  isPublicResourceAddressAllowed,
  type PublicResourceFetchPolicy,
} from "./public-network-policy.js";

export {
  isPublicResourceAddressAllowed,
  type PublicResourceFetchPolicy,
} from "./public-network-policy.js";

export const MAX_PUBLIC_RESOURCE_BYTES = 1_048_576;
const maxRedirects = 3;

export class OpenGraphFetchError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus: number | null = null,
  ) {
    super(message);
  }
}

export function validatePublicUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = base === undefined ? new URL(value) : new URL(value, base);
  } catch {
    throw new OpenGraphFetchError(
      "LINK_PREVIEW_OG_INVALID_URL",
      "Invalid URL.",
    );
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    (url.port.length > 0 && !["80", "443"].includes(url.port))
  ) {
    throw new OpenGraphFetchError(
      "LINK_PREVIEW_OG_BLOCKED_URL",
      "The URL is not allowed.",
    );
  }
  return url;
}

async function resolvePublicAddress(
  hostname: string,
  policy: PublicResourceFetchPolicy,
): Promise<{ address: string; family: 4 | 6 }> {
  const normalizedHostname =
    hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1)
      : hostname;
  const literalFamily = isIP(normalizedHostname);
  let addresses: readonly { address: string; family: number }[];
  try {
    addresses =
      literalFamily === 0
        ? await lookup(normalizedHostname, { all: true, verbatim: true })
        : [{ address: normalizedHostname, family: literalFamily }];
  } catch {
    throw new OpenGraphFetchError(
      "LINK_PREVIEW_OG_DNS_FAILED",
      "The hostname could not be resolved.",
    );
  }
  if (
    addresses.length === 0 ||
    addresses.some(
      (item) =>
        (item.family !== 4 && item.family !== 6) ||
        !isPublicResourceAddressAllowed(
          normalizedHostname,
          item.address,
          item.family,
          policy,
        ),
    )
  ) {
    throw new OpenGraphFetchError(
      "LINK_PREVIEW_OG_BLOCKED_ADDRESS",
      "The hostname resolves to a blocked address.",
    );
  }
  const selected = addresses[0];
  if (
    selected === undefined ||
    (selected.family !== 4 && selected.family !== 6)
  )
    throw new OpenGraphFetchError(
      "LINK_PREVIEW_OG_DNS_FAILED",
      "The hostname could not be resolved.",
    );
  return { address: selected.address, family: selected.family };
}

export interface PublicResource {
  url: URL;
  body: Buffer;
  status: number;
  headers: IncomingHttpHeaders;
}

export function createPinnedLookup(
  address: string,
  family: 4 | 6,
): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}

async function requestBuffer(
  url: URL,
  timeoutMs: number,
  maximumBytes = MAX_PUBLIC_RESOURCE_BYTES,
  accept = "text/html,application/xhtml+xml;q=0.9",
  policy: PublicResourceFetchPolicy = {},
): Promise<{
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}> {
  const selected = await resolvePublicAddress(url.hostname, policy);
  const pinnedLookup = createPinnedLookup(selected.address, selected.family);
  return new Promise((resolve, reject) => {
    let settled = false;
    const succeed = (value: {
      status: number;
      headers: IncomingHttpHeaders;
      body: Buffer;
    }) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        method: "GET",
        lookup: pinnedLookup,
        headers: {
          accept,
          "user-agent": "BubblePilot-LinkPreview/1.0",
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buffer.length;
          if (bytes > maximumBytes) {
            response.destroy(
              new OpenGraphFetchError(
                "LINK_PREVIEW_OG_RESPONSE_TOO_LARGE",
                "The HTML response exceeds its size limit.",
                response.statusCode ?? null,
              ),
            );
            return;
          }
          chunks.push(buffer);
        });
        response.on("end", () =>
          succeed({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", fail);
      },
    );
    request.setTimeout(timeoutMs, () =>
      request.destroy(
        new OpenGraphFetchError(
          "LINK_PREVIEW_OG_TIMEOUT",
          "The Open Graph request timed out.",
        ),
      ),
    );
    request.on("error", fail);
    request.end();
  });
}

export async function fetchPublicResource(
  initialUrl: string,
  timeoutMs: number,
  maximumBytes = MAX_PUBLIC_RESOURCE_BYTES,
  accept = "*/*",
  policy: PublicResourceFetchPolicy = {},
): Promise<PublicResource> {
  let url = validatePublicUrl(initialUrl);
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const response = await requestBuffer(
      url,
      timeoutMs,
      maximumBytes,
      accept,
      policy,
    );
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      if (location === undefined || redirect === maxRedirects)
        throw new OpenGraphFetchError(
          "LINK_PREVIEW_OG_REDIRECT_FAILED",
          "The redirect chain is invalid.",
          response.status,
        );
      url = validatePublicUrl(location, url);
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw new OpenGraphFetchError(
        `LINK_PREVIEW_OG_HTTP_${response.status}`,
        "The page returned an unsuccessful response.",
        response.status,
      );
    return {
      url,
      body: response.body,
      status: response.status,
      headers: response.headers,
    };
  }
  throw new OpenGraphFetchError(
    "LINK_PREVIEW_OG_REDIRECT_FAILED",
    "The redirect chain is too long.",
  );
}
