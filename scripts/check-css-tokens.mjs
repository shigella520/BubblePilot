import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const tokensFile = "apps/web/src/styles/tokens.css";
const webSrcRoot = "apps/web/src";
const externalPrefixes = ["--vf-"];

const tokensSource = await readFile(tokensFile, "utf8");
const globalTokens = new Set(
  [...tokensSource.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/gu)].map((m) => m[1]),
);

/** @type {string[]} */
const failures = [];

/** @param {string} directory */
async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      await inspect(file);
      continue;
    }
    if (!file.endsWith(".css") && !file.endsWith(".vue")) continue;

    const source = await readFile(file, "utf8");
    const localTokens = new Set();

    // Match CSS custom property declarations inside stylesheets or inline Vue :style bindings
    for (const match of source.matchAll(
      /(?:['"](--[a-zA-Z0-9_-]+)['"]|(--[a-zA-Z0-9_-]+))\s*:/gu,
    )) {
      const name = match[1] ?? match[2];
      if (name) localTokens.add(name);
    }

    const styleBlocks = file.endsWith(".css")
      ? [{ content: source, offset: 0 }]
      : [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gu)].map((m) => ({
          content: m[1] ?? "",
          offset: (m.index ?? 0) + m[0].indexOf(m[1] ?? ""),
        }));

    for (const block of styleBlocks) {
      for (const match of block.content.matchAll(
        /var\(\s*(--[a-zA-Z0-9_-]+)/gu,
      )) {
        const name = match[1];
        if (!name) continue;
        if (externalPrefixes.some((prefix) => name.startsWith(prefix))) {
          continue;
        }
        if (globalTokens.has(name) || localTokens.has(name)) {
          continue;
        }
        const position = block.offset + (match.index ?? 0);
        const line = source.slice(0, position).split("\n").length;
        failures.push(
          `${file}:${line}: Undefined CSS custom property '${name}' (not declared in ${tokensFile} or locally).`,
        );
      }
    }
  }
}

await inspect(webSrcRoot);

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `CSS token invariant checked (${globalTokens.size} global tokens in ${tokensFile}).`,
  );
}
