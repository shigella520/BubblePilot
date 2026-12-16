export const toolErrors = new Set([
  "upstream_unavailable",
  "upstream_timeout",
  "upstream_auth_failed",
  "invalid_time_range",
  "entity_not_allowed",
  "entity_not_found",
  "too_many_entities",
  "statistics_unavailable",
]);

export class ToolError extends Error {
  constructor(code: string) {
    super(code);
    this.name = "ToolError";
  }
}
