import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const modulesRoot = "modules";
const baselinePath = "scripts/architecture-invariants-baseline.json";

const layer0 = new Set(["shared", "reliability"]);
const layer1 = new Set(["ai", "archive", "ingestion", "auth"]);
const layer2 = new Set([
  "capabilities",
  "memes",
  "memory",
  "plugins",
  "scheduled-tasks",
  "attachments",
  "generated-images",
  "export",
  "identity",
  "invites",
  "maintenance",
  "role-memory",
  "speech",
]);
const layer3 = new Set(["workflow", "integrations"]);

/** @param {string} moduleName */
function moduleLayer(moduleName) {
  if (layer0.has(moduleName)) return 0;
  if (layer1.has(moduleName)) return 1;
  if (layer2.has(moduleName)) return 2;
  if (layer3.has(moduleName)) return 3;
  return -1;
}

/**
 * Determine whether an import/export declaration carries a runtime dependency.
 * @param {ts.ImportDeclaration | ts.ExportDeclaration} node
 */
function isRuntimeImport(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return true; // side-effect import: import "./x.js"
    if (clause.isTypeOnly) return false;
    if (clause.name) return true;
    const bindings = clause.namedBindings;
    if (!bindings) return true;
    if (ts.isNamespaceImport(bindings)) return true;
    return bindings.elements.some((el) => !el.isTypeOnly);
  }
  if (node.isTypeOnly) return false;
  const clause = node.exportClause;
  if (!clause) return true; // export * from "./x.js"
  if (ts.isNamespaceExport(clause)) return true;
  return clause.elements.some((el) => !el.isTypeOnly);
}

/**
 * Resolve a relative `.js` / `.ts` module specifier to a repo-relative posix path.
 * @param {string} fromFile
 * @param {string} specifier
 */
function resolveTarget(fromFile, specifier) {
  const joined = path.posix.normalize(
    path.posix.join(path.posix.dirname(fromFile), specifier),
  );
  return joined.replace(/\.js$/u, ".ts");
}

/**
 * Collect all `.ts` files recursively under a directory.
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
async function collectTsFiles(directory) {
  /** @type {string[]} */
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTsFiles(full)));
    } else if (full.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files.sort();
}

/**
 * Tarjan's Strongly Connected Components algorithm on module directed graph.
 * Returns all SCCs with size > 1 (cyclic clusters) in deterministic sorted order.
 * @param {Map<string, Set<string>>} graph
 * @returns {string[][]}
 */
function findCyclicSccs(graph) {
  let index = 0;
  /** @type {Map<string, number>} */
  const indices = new Map();
  /** @type {Map<string, number>} */
  const lowlink = new Map();
  /** @type {string[]} */
  const stack = [];
  /** @type {Set<string>} */
  const onStack = new Set();
  /** @type {string[][]} */
  const cycles = [];

  /** @param {string} v */
  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(graph.get(v) ?? [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v) ?? 0, lowlink.get(w) ?? 0));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v) ?? 0, indices.get(w) ?? 0));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      /** @type {string[]} */
      const component = [];
      for (;;) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1) {
        cycles.push(component.sort());
      }
    }
  }

  for (const node of [...graph.keys()].sort()) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  return cycles.sort((a, b) => a.join(",").localeCompare(b.join(",")));
}

const files = await collectTsFiles(modulesRoot);
/** @type {Map<string, Set<string>>} */
const runtimeModuleGraph = new Map();
/** @type {Set<string>} */
const violations = new Set();

for (const file of files) {
  const parts = file.split("/");
  const srcModule = parts[1];
  if (!srcModule) continue;
  if (!runtimeModuleGraph.has(srcModule)) {
    runtimeModuleGraph.set(srcModule, new Set());
  }
  const srcLayer = moduleLayer(srcModule);
  if (srcLayer === -1) {
    violations.add(`INV-05|unclassified-module:${srcModule}`);
    continue;
  }

  const source = ts.createSourceFile(
    file,
    await readFile(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );

  /**
   * Check a single module dependency edge against INV-01/03/05 and add runtime
   * edges to the Tarjan SCC graph (INV-02).
   * @param {string} specifier
   * @param {boolean} runtime
   */
  function checkDependency(specifier, runtime) {
    if (!specifier.startsWith(".")) return;

    const target = resolveTarget(file, specifier);

    // INV-01: modules/* must never import app/* (runtime or type)
    if (target.startsWith("app/")) {
      violations.add(`INV-01|${file}->${target}`);
      return;
    }

    if (!target.startsWith("modules/")) return;
    const dstModule = target.split("/")[1];
    if (!dstModule || dstModule === srcModule) return;

    // INV-04: cross-module imports (runtime or type) must go through the target
    // module's public `index.ts` facade (Layer 0 `shared/*` utilities excluded).
    if (dstModule !== "shared" && target !== `modules/${dstModule}/index.ts`) {
      violations.add(`INV-04|deep-import|${file}->${target}`);
    }

    if (!runtime) return;

    runtimeModuleGraph.get(srcModule)?.add(dstModule);

    // INV-03: business modules must never runtime-import modules/integrations/*
    if (dstModule === "integrations" && srcModule !== "integrations") {
      violations.add(`INV-03|${file}->${target}`);
    }

    // INV-05: lower architectural layers must never runtime-import higher layers
    const dstLayer = moduleLayer(dstModule);
    if (dstLayer !== -1 && srcLayer < dstLayer) {
      violations.add(
        `INV-05|L${srcLayer}(${srcModule})->L${dstLayer}(${dstModule})|${file}->${target}`,
      );
    }
  }

  /** @param {ts.Node} node */
  function visitNode(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specNode = node.moduleSpecifier;
      if (specNode && ts.isStringLiteral(specNode)) {
        checkDependency(specNode.text, isRuntimeImport(node));
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteral(arg)) {
        checkDependency(arg.text, true);
      }
    }
    ts.forEachChild(node, visitNode);
  }
  visitNode(source);
}

// INV-04: every non-shared module must declare a public `index.ts` facade
for (const mod of [...runtimeModuleGraph.keys()].sort()) {
  if (mod !== "shared" && !existsSync(`modules/${mod}/index.ts`)) {
    violations.add(`INV-04|missing-facade:modules/${mod}/index.ts`);
  }
}

// INV-02: prove runtime module graph has no strongly connected component of size > 1
for (const scc of findCyclicSccs(runtimeModuleGraph)) {
  violations.add(`INV-02|scc:${scc.join(",")}`);
}

const sortedViolations = [...violations].sort();

if (process.argv.includes("--write-baseline")) {
  await writeFile(
    baselinePath,
    `${JSON.stringify({ violations: sortedViolations }, null, 2)}\n`,
    "utf8",
  );
  console.log(
    `Wrote ${sortedViolations.length} baseline entries to ${baselinePath}.`,
  );
  process.exit(0);
}

/** @param {string} source @returns {unknown} */
function parseJson(source) {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const parsed = JSON.parse(source);
  return /** @type {unknown} */ (parsed);
}

/** @type {Set<string>} */
let baseline = new Set();
if (existsSync(baselinePath)) {
  const raw = parseJson(await readFile(baselinePath, "utf8"));
  if (
    raw !== null &&
    typeof raw === "object" &&
    "violations" in raw &&
    Array.isArray(raw.violations)
  ) {
    baseline = new Set(
      raw.violations.filter((item) => typeof item === "string"),
    );
  }
}

const unexpected = sortedViolations.filter((v) => !baseline.has(v));
const stale = [...baseline].filter((v) => !violations.has(v)).sort();

if (unexpected.length > 0 || stale.length > 0) {
  if (unexpected.length > 0) {
    console.error(
      `New architecture invariant violations (${unexpected.length}):\n${unexpected.map((v) => `  - ${v}`).join("\n")}`,
    );
  }
  if (stale.length > 0) {
    console.error(
      `Stale baseline entries resolved (${stale.length}) — shrink ${baselinePath}:\n${stale.map((v) => `  - ${v}`).join("\n")}`,
    );
  }
  process.exitCode = 1;
} else {
  const remaining = baseline.size;
  console.log(
    remaining === 0
      ? `Architecture invariants proven across ${files.length} module files (0 violations, 0 cycles).`
      : `Architecture invariants checked across ${files.length} module files (${remaining} ratcheted baseline items remaining).`,
  );
}
