import { access, readdir, readFile } from "node:fs/promises";
import path, { dirname, resolve } from "node:path";
import ts from "typescript";
import { parse } from "yaml";

const contractPath = "contracts/openapi.yaml";
const openApiSource = await readFile(contractPath, "utf8");

/**
 * Explicit allowlist of public HTTP routes (INV-06).
 * Every other route in the application must declare session/admin/sensitive access.
 */
const allowedPublicRoutes = new Set([
  "get /health/live",
  "get /health/ready",
  "post /api/v1/webhooks/bluebubbles",
  "post /api/v1/auth/session",
  "get /invite/{token}",
  "get /invite/{token}/contact.vcf",
  "get /invite/og-cover.png",
  "get /invite/brand-icon.png",
  "post /api/v1/public/invites/{token}/claim",
]);

/**
 * @param {string} source
 * @returns {unknown}
 */
function parseYaml(source) {
  // The YAML package's legacy overload returns any; keep that boundary typed.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const parsed = parse(source);
  return /** @type {unknown} */ (parsed);
}

const document = parseYaml(openApiSource);
const methods = new Set(["get", "post", "put", "patch", "delete"]);
/** @type {string[]} */
const errors = [];

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {string} reference
 * @returns {unknown}
 */
function localReference(reference) {
  if (!reference.startsWith("#/")) return undefined;
  let value = document;
  for (const encodedSegment of reference.slice(2).split("/")) {
    const segment = encodedSegment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!isRecord(value) || !(segment in value)) return undefined;
    value = value[segment];
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown> | undefined}
 */
function resolvedParameter(value) {
  if (!isRecord(value)) return undefined;
  if (typeof value.$ref !== "string") return value;
  const resolved = localReference(value.$ref);
  return isRecord(resolved) ? resolved : undefined;
}

/**
 * Recursively collect all `.ts` files across `app/` and `modules/` so raw
 * Fastify route registration cannot hide outside `*-routes.ts`.
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
async function collectRouteFiles(directory) {
  /** @type {string[]} */
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectRouteFiles(full)));
    } else if (
      full.endsWith(".ts") &&
      full !== "modules/shared/http-route.ts"
    ) {
      files.push(full);
    }
  }
  return files.sort();
}

/**
 * Read a string literal property from an object literal AST node.
 * @param {ts.ObjectLiteralExpression} obj
 * @param {string} name
 * @returns {string | undefined}
 */
function stringProp(obj, name) {
  for (const prop of obj.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === name &&
      ts.isStringLiteral(prop.initializer)
    ) {
      return prop.initializer.text;
    }
  }
  return undefined;
}

/**
 * Check whether an object literal AST node declares a property by name.
 * @param {ts.ObjectLiteralExpression} obj
 * @param {string} name
 */
function hasProp(obj, name) {
  return obj.properties.some(
    (prop) =>
      (ts.isPropertyAssignment(prop) ||
        ts.isShorthandPropertyAssignment(prop)) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === name,
  );
}

const routeFiles = [
  ...(await collectRouteFiles("app")),
  ...(await collectRouteFiles("modules")),
];

/** @type {Set<string>} */
const runtimeRoutes = new Set();
/** @type {Set<string>} */
const filesWithRoutes = new Set();
let verifiedSensitiveRoutes = 0;

for (const file of routeFiles) {
  const sourceText = await readFile(file, "utf8");
  const source = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );

  /** @param {ts.Node} node */
  const lineOf = (node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  /** @param {ts.Node} node */
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const propName = node.expression.name.text;
      const receiverText = node.expression.expression.getText(source);

      // INV-06: forbid raw Fastify route registration outside HttpRouteKit
      const isRawFastifyReceiver =
        receiverText === "app" ||
        receiverText === "application" ||
        receiverText === "scoped" ||
        receiverText.endsWith(".app");
      if (
        isRawFastifyReceiver &&
        ((methods.has(propName) &&
          node.arguments[0] &&
          ts.isStringLiteral(node.arguments[0])) ||
          propName === "route")
      ) {
        const label =
          node.arguments[0] && ts.isStringLiteral(node.arguments[0])
            ? `${propName} ${node.arguments[0].text}`
            : `${propName}(...)`;
        errors.push(
          `INV-06 (${file}:${lineOf(node)}): Raw Fastify route '${label}' is forbidden; register via kit.route().`,
        );
      }

      // Extract kit.route({ method, url, access, audit?, ... })
      if (
        propName === "route" &&
        (receiverText === "kit" || receiverText.endsWith(".kit"))
      ) {
        const arg = node.arguments[0];
        if (!arg || !ts.isObjectLiteralExpression(arg)) {
          errors.push(
            `INV-06 (${file}:${lineOf(node)}): kit.route() requires a static object literal definition.`,
          );
        } else {
          const method = stringProp(arg, "method");
          const url = stringProp(arg, "url");
          const access = stringProp(arg, "access");
          if (!method || !methods.has(method)) {
            errors.push(
              `INV-06 (${file}:${lineOf(node)}): kit.route() missing static HTTP method literal.`,
            );
          }
          if (!url) {
            errors.push(
              `INV-06 (${file}:${lineOf(node)}): kit.route() missing static URL literal.`,
            );
          }
          if (!access) {
            errors.push(
              `INV-06 (${file}:${lineOf(node)}): kit.route() missing static access level.`,
            );
          }
          if (method && url) {
            filesWithRoutes.add(file);
            const route = `${method} ${url.replace(/:([A-Za-z][A-Za-z0-9]*)/gu, "{$1}")}`;
            if (runtimeRoutes.has(route)) {
              errors.push(`Duplicate runtime route: ${route} (${file})`);
            }
            runtimeRoutes.add(route);

            if (access === "public" && !allowedPublicRoutes.has(route)) {
              errors.push(
                `INV-06 (${file}:${lineOf(node)}): Route '${route}' is marked public but is not in allowedPublicRoutes.`,
              );
            }
            if (access === "sensitive") {
              verifiedSensitiveRoutes += 1;
              if (!hasProp(arg, "audit")) {
                errors.push(
                  `INV-06 (${file}:${lineOf(node)}): Sensitive route '${route}' must declare an audit specification.`,
                );
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

if (!isRecord(document) || !isRecord(document.paths)) {
  throw new Error("The OpenAPI document does not define a paths object.");
}

/** @type {Set<string>} */
const contractRoutes = new Set();
/** @type {Set<string>} */
const operationIds = new Set();
for (const [routePath, pathItemValue] of Object.entries(document.paths)) {
  if (!isRecord(pathItemValue)) {
    errors.push(`OpenAPI path item is not an object: ${routePath}`);
    continue;
  }
  /** @type {unknown[]} */
  const pathParameters = Array.isArray(pathItemValue.parameters)
    ? pathItemValue.parameters
    : [];
  const expectedPathParameters = new Set(
    [...routePath.matchAll(/\{([^}]+)\}/gu)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );

  for (const [method, operationValue] of Object.entries(pathItemValue)) {
    if (!methods.has(method)) continue;
    const route = `${method} ${routePath}`;
    contractRoutes.add(route);
    if (!isRecord(operationValue)) {
      errors.push(`OpenAPI operation is not an object: ${route}`);
      continue;
    }

    const operationId = operationValue.operationId;
    if (typeof operationId !== "string" || operationId.length === 0) {
      errors.push(`Missing operationId: ${route}`);
    } else if (operationIds.has(operationId)) {
      errors.push(`Duplicate operationId '${operationId}': ${route}`);
    } else {
      operationIds.add(operationId);
    }

    const responses = operationValue.responses;
    if (
      !isRecord(responses) ||
      !Object.keys(responses).some((status) => /^2\d\d$/u.test(status))
    ) {
      errors.push(`Missing successful response: ${route}`);
    }

    /** @type {unknown[]} */
    const operationParameters = Array.isArray(operationValue.parameters)
      ? operationValue.parameters
      : [];
    /** @type {Array<{name: string, required: unknown}>} */
    const declaredPathParameters = [];
    for (const value of [...pathParameters, ...operationParameters]) {
      const parameter = resolvedParameter(value);
      if (
        parameter !== undefined &&
        parameter.in === "path" &&
        typeof parameter.name === "string"
      ) {
        declaredPathParameters.push({
          name: parameter.name,
          required: parameter.required,
        });
      }
    }
    const declaredNames = new Set(
      declaredPathParameters.map((parameter) => parameter.name),
    );
    for (const parameter of expectedPathParameters) {
      if (!declaredNames.has(parameter)) {
        errors.push(`Missing path parameter '${parameter}': ${route}`);
      }
    }
    for (const parameter of declaredPathParameters) {
      if (!expectedPathParameters.has(parameter.name)) {
        errors.push(`Unexpected path parameter '${parameter.name}': ${route}`);
      }
      if (parameter.required !== true) {
        errors.push(
          `Path parameter '${parameter.name}' is not required: ${route}`,
        );
      }
    }
  }
}

/** @type {Set<string>} */
const externalReferences = new Set();
/** @type {WeakSet<object>} */
const visited = new WeakSet();
/**
 * @param {unknown} value
 * @returns {void}
 */
function inspectReferences(value) {
  if (Array.isArray(value)) {
    for (const item of value) inspectReferences(item);
    return;
  }
  if (!isRecord(value) || visited.has(value)) return;
  visited.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (key === "$ref" && typeof item === "string") {
      if (item.startsWith("#/")) {
        if (localReference(item) === undefined) {
          errors.push(`Unresolved local OpenAPI reference: ${item}`);
        }
      } else {
        externalReferences.add(item.split("#", 1)[0] ?? item);
      }
    } else {
      inspectReferences(item);
    }
  }
}
inspectReferences(document);
for (const reference of externalReferences) {
  try {
    await access(resolve(dirname(contractPath), reference));
  } catch {
    errors.push(`Unresolved external OpenAPI reference: ${reference}`);
  }
}

for (const route of runtimeRoutes) {
  if (!contractRoutes.has(route)) errors.push(`Missing from OpenAPI: ${route}`);
}
for (const route of contractRoutes) {
  if (!runtimeRoutes.has(route)) errors.push(`Missing from runtime: ${route}`);
}

if (errors.length > 0) {
  process.stderr.write(`${errors.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(
    `OpenAPI validates ${runtimeRoutes.size} runtime routes across ${filesWithRoutes.size} route files (scanned ${routeFiles.length} source files; INV-06 proven: ${verifiedSensitiveRoutes} audited sensitive routes, ${allowedPublicRoutes.size} public routes), ${operationIds.size} operation IDs and ${externalReferences.size} external references.\n`,
  );
}
