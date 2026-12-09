/** Longest declared workspace prefix wins; sandboxes own the plain /workspace/. */
export function routeWorkspacePath<T extends { workspacePrefix: string }>(
  path: string,
  targets: readonly T[],
): T | undefined {
  return [...targets]
    .filter((t) => path.startsWith(t.workspacePrefix))
    .sort((a, b) => b.workspacePrefix.length - a.workspacePrefix.length)[0];
}
