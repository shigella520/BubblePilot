import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  packageDirectories,
  parsePluginPackage,
} from "../modules/plugins/plugin-package.js";
import { unpackZip } from "../modules/plugins/plugin-storage.js";
import { pluginZip } from "./support/plugin-zip.js";

async function packageFiles() {
  const root = new URL("../plugins/moviepilot/plugin/", import.meta.url);
  const files: Record<string, string> = {};
  async function walk(path: string) {
    for (const item of await readdir(new URL(path, root), {
      withFileTypes: true,
    })) {
      const name = path + item.name;
      if (item.isDirectory()) await walk(name + "/");
      else files[name] = await readFile(new URL(name, root), "utf8");
    }
  }
  await walk("");
  return files;
}

describe("maintained MoviePilot thin MCP package", () => {
  it("imports its ZIP through the production parser with internal Streamable HTTP secret binding", async () => {
    const files = await packageFiles();
    const extracted = await unpackZip(pluginZip(files));
    expect(packageDirectories(extracted)).toEqual(["."]);
    const pkg = parsePluginPackage(extracted, ".");
    expect(pkg.name).toBe("bubblepilot-moviepilot");
    expect(pkg.servers).toEqual([
      {
        name: "moviepilot",
        url: "http://moviepilot-mcp:8080/mcp",
        headers: { Authorization: "${MP_MCP_TOKEN}" },
      },
    ]);
    expect(pkg.skills).toHaveLength(1);
    expect(pkg.skills[0]?.name).toBe("moviepilot");
    expect(pkg.hash).toBe(parsePluginPackage(files, ".").hash);
  });
});
