export function reasoningTextLabel(
  characters: number | null | undefined,
): string {
  if (characters == null) return "未提供或未统计";
  if (characters === 0) return "0 字符（空字段或历史未统计）";
  return `${characters} 字符`;
}
