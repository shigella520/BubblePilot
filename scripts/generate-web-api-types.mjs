import { readFile, writeFile } from "node:fs/promises";
import * as prettier from "prettier";
import { parse } from "yaml";

const contractPath = "contracts/openapi.yaml";
const outputPath = "apps/web/src/services/api-schema.generated.ts";
const methods = ["get", "post", "put", "patch", "delete"];

/** @param {string} source @returns {unknown} */
function parseYaml(source) {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const parsed = parse(source);
  return /** @type {unknown} */ (parsed);
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** @param {string} key */
function propKey(key) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) ? key : JSON.stringify(key);
}

/**
 * Convert an OpenAPI 3.1 / JSON Schema node into a deterministic TypeScript type expression.
 * @param {unknown} schema
 * @param {Record<string, unknown>} doc
 * @param {number} depth
 * @returns {string}
 */
function toTsType(schema, doc, depth = 0) {
  if (!isRecord(schema)) return "unknown";
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref;
    if (ref.startsWith("#/components/schemas/")) {
      const name = ref.slice("#/components/schemas/".length);
      return `components["schemas"][${JSON.stringify(name)}]`;
    }
    return "unknown";
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((v) => JSON.stringify(v)).join(" | ") || "never";
  }
  if ("const" in schema) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.oneOf)) {
    return (
      schema.oneOf.map((s) => `(${toTsType(s, doc, depth + 1)})`).join(" | ") ||
      "unknown"
    );
  }
  if (Array.isArray(schema.anyOf)) {
    return (
      schema.anyOf.map((s) => `(${toTsType(s, doc, depth + 1)})`).join(" | ") ||
      "unknown"
    );
  }
  if (Array.isArray(schema.allOf)) {
    return (
      schema.allOf.map((s) => `(${toTsType(s, doc, depth + 1)})`).join(" & ") ||
      "unknown"
    );
  }

  const rawType = schema.type;
  if (Array.isArray(rawType)) {
    const typeItems = /** @type {unknown[]} */ (rawType);
    const parts = typeItems.map((t) =>
      t === "null" ? "null" : toTsType({ ...schema, type: t }, doc, depth + 1),
    );
    return parts.join(" | ");
  }

  const nullable = schema.nullable === true;
  /** @param {string} expr */
  const wrapNull = (expr) => (nullable ? `(${expr}) | null` : expr);

  if (rawType === "string") return wrapNull("string");
  if (rawType === "number" || rawType === "integer") return wrapNull("number");
  if (rawType === "boolean") return wrapNull("boolean");
  if (rawType === "null") return "null";
  if (rawType === "array") {
    const itemType = toTsType(schema.items, doc, depth + 1);
    return wrapNull(`Array<${itemType}>`);
  }
  if (
    rawType === "object" ||
    isRecord(schema.properties) ||
    schema.additionalProperties !== undefined
  ) {
    const props = isRecord(schema.properties) ? schema.properties : null;
    const required = new Set(
      Array.isArray(schema.required)
        ? schema.required.filter((x) => typeof x === "string")
        : [],
    );
    const pad = "  ".repeat(depth + 1);
    const closePad = "  ".repeat(depth);
    /** @type {string[]} */
    const lines = [];
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        const opt = required.has(k) ? "" : "?";
        lines.push(
          `${pad}${propKey(k)}${opt}: ${toTsType(v, doc, depth + 1)};`,
        );
      }
    }
    if (schema.additionalProperties === true) {
      lines.push(`${pad}[key: string]: unknown;`);
    } else if (isRecord(schema.additionalProperties)) {
      lines.push(
        `${pad}[key: string]: ${toTsType(schema.additionalProperties, doc, depth + 1)};`,
      );
    }
    if (lines.length === 0) {
      return wrapNull("Record<string, unknown>");
    }
    return wrapNull(`{\n${lines.join("\n")}\n${closePad}}`);
  }
  return wrapNull("unknown");
}

/**
 * @param {unknown} param
 * @param {Record<string, unknown>} doc
 * @returns {Record<string, unknown> | undefined}
 */
function resolveParam(param, doc) {
  if (!isRecord(param)) return undefined;
  if (typeof param.$ref === "string") {
    if (param.$ref.startsWith("#/components/parameters/")) {
      const name = param.$ref.slice("#/components/parameters/".length);
      const comps = isRecord(doc.components) ? doc.components : {};
      const params = isRecord(comps.parameters) ? comps.parameters : {};
      const resolved = params[name];
      return isRecord(resolved) ? resolved : undefined;
    }
    return undefined;
  }
  return param;
}

/**
 * @param {unknown} response
 * @param {Record<string, unknown>} doc
 * @returns {string}
 */
function responseType(response, doc) {
  if (!isRecord(response)) return "unknown";
  if (
    typeof response.$ref === "string" &&
    response.$ref.startsWith("#/components/responses/")
  ) {
    const name = response.$ref.slice("#/components/responses/".length);
    const comps = isRecord(doc.components) ? doc.components : {};
    const responses = isRecord(comps.responses) ? comps.responses : {};
    return responseType(responses[name], doc);
  }
  const content = isRecord(response.content) ? response.content : null;
  if (!content) return "void";
  const json = isRecord(content["application/json"])
    ? content["application/json"]
    : null;
  if (json && "schema" in json) {
    return toTsType(json.schema, doc, 3);
  }
  return "Blob | string";
}

/**
 * @param {unknown} body
 * @param {Record<string, unknown>} doc
 * @returns {string | null}
 */
function requestBodyType(body, doc) {
  if (!isRecord(body)) return null;
  const content = isRecord(body.content) ? body.content : null;
  if (!content) return null;
  const json = isRecord(content["application/json"])
    ? content["application/json"]
    : null;
  if (json && "schema" in json) {
    return toTsType(json.schema, doc, 3);
  }
  if ("multipart/form-data" in content) {
    return "FormData";
  }
  return "unknown";
}

const raw = parseYaml(await readFile(contractPath, "utf8"));
if (!isRecord(raw) || !isRecord(raw.paths)) {
  throw new Error(`Invalid OpenAPI document: ${contractPath}`);
}

const componentsObj = isRecord(raw.components) ? raw.components : {};
const schemasObj = isRecord(componentsObj.schemas) ? componentsObj.schemas : {};

/** @type {string[]} */
const schemaEntries = [];
for (const [name, schema] of Object.entries(schemasObj)) {
  schemaEntries.push(`    ${propKey(name)}: ${toTsType(schema, raw, 2)};`);
}

/** @type {string[]} */
const pathEntries = [];
for (const [routePath, pathItem] of Object.entries(raw.paths)) {
  if (!isRecord(pathItem)) continue;
  const sharedParams = /** @type {unknown[]} */ (
    Array.isArray(pathItem.parameters) ? pathItem.parameters : []
  );
  /** @type {string[]} */
  const methodEntries = [];
  for (const method of methods) {
    const op = pathItem[method];
    if (!isRecord(op)) continue;
    const opOwnParams = /** @type {unknown[]} */ (
      Array.isArray(op.parameters) ? op.parameters : []
    );
    const opParams = [...sharedParams, ...opOwnParams]
      .map((p) => resolveParam(p, raw))
      .filter((p) => p !== undefined);

    const pathParams = opParams.filter((p) => p.in === "path");
    const queryParams = opParams.filter((p) => p.in === "query");
    const reqBody = requestBodyType(op.requestBody, raw);
    const responses = isRecord(op.responses) ? op.responses : {};
    const successEntry = Object.entries(responses).find(([code]) =>
      /^2\d\d$/u.test(code),
    );
    const resType = successEntry
      ? responseType(successEntry[1], raw)
      : "unknown";

    /** @type {string[]} */
    const fields = [];
    if (pathParams.length > 0) {
      const members = pathParams
        .map((p) => `${propKey(String(p.name))}: ${toTsType(p.schema, raw, 4)}`)
        .join("; ");
      fields.push(`      params: { ${members} };`);
    }
    if (queryParams.length > 0) {
      const members = queryParams
        .map(
          (p) =>
            `${propKey(String(p.name))}${p.required === true ? "" : "?"}: ${toTsType(p.schema, raw, 4)}`,
        )
        .join("; ");
      fields.push(`      query?: { ${members} };`);
    }
    if (reqBody !== null) {
      fields.push(`      body: ${reqBody};`);
    }
    fields.push(`      response: ${resType};`);
    methodEntries.push(`    ${method}: {\n${fields.join("\n")}\n    };`);
  }
  if (methodEntries.length > 0) {
    pathEntries.push(
      `  ${JSON.stringify(routePath)}: {\n${methodEntries.join("\n")}\n  };`,
    );
  }
}

const generated = `/* eslint-disable */
// AUTO-GENERATED from ${contractPath} by scripts/generate-web-api-types.mjs.
// Do not edit manually; run \`pnpm contracts:web-types\` to regenerate.

export interface components {
  schemas: {
${schemaEntries.join("\n")}
  };
}

export interface paths {
${pathEntries.join("\n")}
}

export type ApiSchema<K extends keyof components["schemas"]> =
  components["schemas"][K];
`;

const formatted = await prettier.format(generated, {
  filepath: outputPath,
});

if (process.argv.includes("--check")) {
  let existing = "";
  try {
    existing = await readFile(outputPath, "utf8");
  } catch {
    console.error(
      `INV-07 failed: Missing generated file ${outputPath}. Run \`pnpm contracts:web-types\`.`,
    );
    process.exitCode = 1;
  }
  if (process.exitCode !== 1) {
    if (existing !== formatted) {
      console.error(
        `INV-07 failed: ${outputPath} is out of sync with ${contractPath}. Run \`pnpm contracts:web-types\`.`,
      );
      process.exitCode = 1;
    } else {
      console.log(
        `Web API contract types verified (${Object.keys(schemasObj).length} schemas, ${pathEntries.length} paths).`,
      );
    }
  }
} else {
  await writeFile(outputPath, formatted, "utf8");
  console.log(
    `Generated ${outputPath} (${Object.keys(schemasObj).length} schemas, ${pathEntries.length} paths).`,
  );
}
