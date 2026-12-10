export function normalizeWebSearchPolicy(value: unknown): "disabled" | "auto" {
  return value === "auto" ? "auto" : "disabled";
}
