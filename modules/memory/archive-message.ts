import type {
  ReplyPreview,
  RevisionState,
} from "../archive/message-revision.js";
import type { MessageAttachment } from "../ingestion/message-envelope.js";
import type { MessageAuthor } from "../identity/bot-identity.js";
import {
  contentHash,
  type MemoryMessage,
  type MemoryMessageLinkPreview,
} from "./chunking.js";

/** Per-message caps for paginated `query_chat_messages` list projections. */
export const queryMessageMaxBodyCharacters = 400;
export const queryMessageMaxImageSummaryCharacters = 140;
export const queryMessageMaxMetadataCharacters = 120;
export const queryMessageMaxTotalCharacters = 600;
/** Per-call character cap for `query_chat_messages` pages. */
export const queryPageCharacters = 16_000;

export interface MessageRow {
  reply_to?: ReplyPreview | null;
  revision_state?: RevisionState;
  edited_at?: Date | string | null;
  provider_message_id?: string;
  id: string;
  message_index: string;
  sent_at: Date | string;
  sender_id: string | null;
  is_from_me: boolean;
  author?: MessageAuthor;
  body: string | null;
  attachments: unknown;
  link_previews: unknown;
  images: string | null;
}

function truncateHeadTail(
  value: string,
  maxCharacters: number,
): { text: string; truncated: boolean } {
  const chars = Array.from(value);
  if (chars.length <= maxCharacters) return { text: value, truncated: false };
  const ellipsis = "\n…\n";
  const budget = Math.max(1, maxCharacters - ellipsis.length);
  const head = Math.max(1, Math.floor(budget * 0.75));
  const tail = Math.max(0, budget - head);
  return {
    text:
      chars.slice(0, head).join("") +
      ellipsis +
      (tail > 0 ? chars.slice(-tail).join("") : ""),
    truncated: true,
  };
}

function summarizeLinkPreviews(previews: readonly MemoryMessageLinkPreview[]): {
  text: string;
  truncated: boolean;
} {
  if (!previews.length) return { text: "", truncated: false };
  let omittedSummary = false;
  const shown = previews.slice(0, 2).map((p) => {
    if (p.summary && p.summary.trim().length > 0) omittedSummary = true;
    const title = p.title?.trim();
    const url = p.url?.trim();
    if (title && url) return `${title} (${url})`;
    return title || url || "link";
  });
  const extra = previews.length > 2 ? ` 等${previews.length}条` : "";
  const raw = `[链接: ${shown.join("; ")}${extra}]`;
  const clipped = truncateHeadTail(raw, queryMessageMaxMetadataCharacters);
  return {
    text: clipped.text,
    truncated: clipped.truncated || omittedSummary || previews.length > 2,
  };
}

function formatLinkPreviewsFull(
  previews: readonly MemoryMessageLinkPreview[],
): string {
  if (!previews.length) return "";
  const formatted = previews.map((p) => {
    const title = p.title?.trim();
    const url = p.url?.trim();
    const summary = p.summary?.trim();
    const label = title && url ? `${title} (${url})` : title || url || "link";
    return summary ? `${label} — ${summary}` : label;
  });
  return `[链接: ${formatted.join("; ")}]`;
}

/**
 * Clean, untruncated model-facing message text derived from structured `parts`.
 * Excludes raw `row.attachments` JSON (already emitted structurally via
 * `Evidence.attachments`) and renders `link_previews` cleanly without raw JSON.
 * Canonical `MemoryMessage.text` and `hash` remain untouched for indexing.
 */
export function displayMessageText(message: MemoryMessage): string {
  if (!message.parts) return message.text;
  const sections: string[] = [];
  if (message.parts.body) sections.push(message.parts.body);
  if (message.parts.linkPreviews.length) {
    sections.push(formatLinkPreviewsFull(message.parts.linkPreviews));
  }
  if (message.parts.imageSummaries) {
    sections.push(message.parts.imageSummaries);
  }
  return sections.join("\n");
}

/**
 * Compact, bounded text projection for `query_chat_messages` pages.
 * Omits raw attachment JSON (structured `Evidence.attachments` already carries
 * file metadata) while preserving canonical `MemoryMessage.text` and `hash`
 * untouched for indexing and full-text retrieval via `read_chat_excerpt`.
 */
export function compactQueryMessageText(message: MemoryMessage): {
  text: string;
  truncated: boolean;
  fullLength: number;
} {
  const fullText = displayMessageText(message);
  const fullLength = fullText.length;
  if (!message.parts) {
    const clipped = truncateHeadTail(fullText, queryMessageMaxTotalCharacters);
    return { text: clipped.text, truncated: clipped.truncated, fullLength };
  }
  const extraSections: string[] = [];
  let truncated = false;
  if (message.parts.linkPreviews.length) {
    const links = summarizeLinkPreviews(message.parts.linkPreviews);
    if (links.text) extraSections.push(links.text);
    if (links.truncated) truncated = true;
  }
  if (message.parts.imageSummaries) {
    const img = truncateHeadTail(
      message.parts.imageSummaries,
      queryMessageMaxImageSummaryCharacters,
    );
    extraSections.push(img.text);
    if (img.truncated) truncated = true;
  }
  const sections: string[] = [];
  if (message.parts.body) {
    const extraLength = extraSections.reduce(
      (sum, section) => sum + Array.from(section).length + 1,
      0,
    );
    const bodyBudget = Math.min(
      queryMessageMaxBodyCharacters,
      Math.max(180, queryMessageMaxTotalCharacters - extraLength),
    );
    const body = truncateHeadTail(message.parts.body, bodyBudget);
    sections.push(body.text);
    if (body.truncated) truncated = true;
  }
  sections.push(...extraSections);
  const combined = sections.join("\n");
  if (Array.from(combined).length <= queryMessageMaxTotalCharacters) {
    return { text: combined, truncated, fullLength };
  }
  const final = truncateHeadTail(combined, queryMessageMaxTotalCharacters);
  return {
    text: final.text,
    truncated: truncated || final.truncated,
    fullLength,
  };
}

export function memoryMessage(row: MessageRow): MemoryMessage {
  const sentAt = new Date(row.sent_at);
  const attachments = Array.isArray(row.attachments)
    ? (row.attachments as MessageAttachment[])
    : [];
  const linkPreviews = Array.isArray(row.link_previews)
    ? (row.link_previews as MemoryMessageLinkPreview[])
    : [];
  const text = [
    row.body ?? "",
    JSON.stringify(row.attachments),
    JSON.stringify(row.link_previews),
    row.images ?? "",
  ]
    .filter((v) => v && v !== "[]")
    .join("\n");
  return {
    id: row.id,
    editedAt: row.edited_at ? new Date(row.edited_at).toISOString() : null,
    ...(row.reply_to ? { replyTo: row.reply_to } : {}),
    ...(row.revision_state ? { revisionState: row.revision_state } : {}),
    ...(row.provider_message_id
      ? { providerMessageId: row.provider_message_id }
      : {}),
    attachments,
    parts: {
      body: row.body ?? "",
      attachments,
      linkPreviews,
      imageSummaries: row.images ?? null,
    },
    index: Number(row.message_index),
    sentAt: sentAt.toISOString(),
    senderId: row.sender_id ?? (row.is_from_me ? "Bot" : "unknown"),
    role: "user",
    author:
      row.author ??
      (row.is_from_me
        ? { kind: "unknown-self" }
        : { kind: "participant", senderId: row.sender_id }),
    text,
    hash: contentHash(
      JSON.stringify([
        text,
        row.sender_id,
        row.is_from_me,
        // Attribution diagnostics do not change the unknown author identity.
        row.author?.kind === "unknown-self"
          ? { kind: "unknown-self" }
          : (row.author ?? null),
        sentAt,
      ]),
    ),
  };
}
export const messageColumns = `m.revision_state,m.edited_at,message_reply_preview(m.id,0,m.message_index) AS reply_to,m.id,m.provider_message_id,m.message_index,m.sent_at,m.sender_id,m.is_from_me,bot_message_author(m.id) AS author,m.body,m.attachments,m.link_previews,
 (SELECT string_agg(s.summary,E'\n' ORDER BY s.id) FROM message_image_summaries s WHERE s.message_id=m.id AND s.status='succeeded') images`;

/** Keep reply expansion inside the same run boundary as its source message. */
export function scopedMessageColumns(
  executionParameter: string,
  upperParameter: string,
) {
  return messageColumns.replace(
    "message_reply_preview(m.id,0,m.message_index)",
    `execution_reply_preview(m.id,${executionParameter},0,${upperParameter})`,
  );
}
