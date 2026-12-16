/**
 * Shared separator definitions for meme keyword queries and name-segment
 * matching. Supports whitespace plus common punctuation separators so queries
 * like "行.虚构猫", "虚构猫-行", or "行、虚构猫" split into literal keywords.
 */
export const memeQuerySeparatorPattern = /[\s.。,，、/\\|·:：;；—–_-]+/u;

/** PostgreSQL ARE equivalent used with `regexp_split_to_array`. */
export const memeNameSegmentSeparatorSql =
  "[[:space:].。,，、/\\\\|·:：;；—–_-]+";

export const memeSearchMaxKeywords = 20;

export function tokenizeMemeQuery(query: string): string[] {
  return [
    ...new Set(
      query
        .toLowerCase()
        .trim()
        .split(memeQuerySeparatorPattern)
        .filter(Boolean),
    ),
  ].slice(0, memeSearchMaxKeywords);
}
