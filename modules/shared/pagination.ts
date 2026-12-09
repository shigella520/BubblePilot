import { z } from "zod";

import { ApplicationError } from "./errors.js";

const cursorSchema = z.object({
  timestamp: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});

const chatMonitoringCursorSchema = cursorSchema.extend({
  enabled: z.boolean(),
});

export interface PageCursor {
  timestamp: Date;
  id: string;
}

export interface ChatMonitoringCursor extends PageCursor {
  enabled: boolean;
}

export function encodeCursor(
  cursor: { timestamp: string; id: string } | undefined,
): string | null {
  if (cursor === undefined) {
    return null;
  }

  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function encodeChatMonitoringCursor(
  cursor: { enabled: boolean; timestamp: string; id: string } | undefined,
): string | null {
  if (cursor === undefined) {
    return null;
  }

  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeCursor(value: string | undefined): PageCursor | null {
  if (value === undefined) {
    return null;
  }

  try {
    const parsed = cursorSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
    return { timestamp: new Date(parsed.timestamp), id: parsed.id };
  } catch (error) {
    throw new ApplicationError(
      "INVALID_CURSOR",
      "The pagination cursor is invalid.",
      400,
      {
        cause: error,
      },
    );
  }
}

export function decodeChatMonitoringCursor(
  value: string | undefined,
): ChatMonitoringCursor | null {
  if (value === undefined) {
    return null;
  }

  try {
    const parsed = chatMonitoringCursorSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
    return {
      enabled: parsed.enabled,
      timestamp: new Date(parsed.timestamp),
      id: parsed.id,
    };
  } catch (error) {
    throw new ApplicationError(
      "INVALID_CURSOR",
      "The pagination cursor is invalid.",
      400,
      {
        cause: error,
      },
    );
  }
}

export function cursorPage<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (item: T) => { timestamp: string; id: string },
): { data: readonly T[]; page: { nextCursor: string | null } } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return {
    data: items,
    page: {
      nextCursor:
        hasMore && last !== undefined ? encodeCursor(cursorOf(last)) : null,
    },
  };
}
