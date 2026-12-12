import type { Stats } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { gitWorkspaceBytes } from "../modules/plugins/plugin-storage.js";

const file = (size: number) =>
  ({ isDirectory: () => false, size }) as unknown as Stats;
const dir = { isDirectory: () => true, size: 0 } as unknown as Stats;
const error = (code: string) => Object.assign(new Error(code), { code });

/** In-memory tree; `vanished` entries are listed but gone on lstat/readdir. */
function fakeFs(
  tree: Record<string, number | null>,
  vanished: ReadonlySet<string> = new Set(),
  failing: Readonly<Record<string, string>> = {},
) {
  const lstat = vi.fn((path: string) => {
    if (failing[path]) return Promise.reject(error(failing[path]));
    if (vanished.has(path)) return Promise.reject(error("ENOENT"));
    const size = tree[path];
    if (size === undefined) return Promise.reject(error("ENOENT"));
    return Promise.resolve(size === null ? dir : file(size));
  });
  const readdir = vi.fn((path: string) => {
    if (vanished.has(path)) return Promise.reject(error("ENOENT"));
    const prefix = `${path}/`;
    return Promise.resolve([
      ...new Set(
        [...Object.keys(tree), ...vanished]
          .filter((p) => p.startsWith(prefix))
          .map((p) => p.slice(prefix.length).split("/")[0]!),
      ),
    ]);
  });
  return { lstat, readdir } as unknown as Parameters<
    typeof gitWorkspaceBytes
  >[2];
}

describe("git workspace size monitor", () => {
  const root = "/ws";

  it("ignores git temp files removed between readdir and lstat", async () => {
    const fs = fakeFs(
      {
        [root]: null,
        [join(root, ".git")]: null,
        [join(root, ".git/HEAD")]: 20,
      },
      new Set([join(root, ".git/index.lock"), join(root, ".git/objects")]),
    );
    await expect(gitWorkspaceBytes(root, 1_000, fs)).resolves.toBe(20);
  });

  it("treats a workspace that is already gone as empty", async () => {
    await expect(
      gitWorkspaceBytes(root, 1_000, fakeFs({}, new Set([root]))),
    ).resolves.toBe(0);
  });

  it("still fails on real errors so the caller stops git", async () => {
    const fs = fakeFs({ [root]: null, [join(root, "a")]: 5 }, new Set(), {
      [join(root, "a")]: "EACCES",
    });
    await expect(gitWorkspaceBytes(root, 1_000, fs)).rejects.toMatchObject({
      code: "EACCES",
    });
  });

  it("stops walking once the limit is exceeded", async () => {
    const fs = fakeFs({
      [root]: null,
      [join(root, "a")]: 600,
      [join(root, "b")]: 600,
      [join(root, "c")]: 600,
    });
    const total = await gitWorkspaceBytes(root, 1_000, fs);
    expect(total).toBeGreaterThan(1_000);
    expect(total).toBeLessThan(1_800);
  });
});
