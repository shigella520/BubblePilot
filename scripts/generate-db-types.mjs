import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import * as prettier from "prettier";

const outputPath = "modules/shared/database-schema.generated.ts";
const databaseUrl = process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL;

if (!databaseUrl) {
  console.error(
    "Set DATABASE_URL or TEST_DATABASE_URL to generate/verify Kysely database schema types.",
  );
  process.exit(1);
}

/**
 * Map PostgreSQL information_schema column metadata to flat Kysely ColumnType/primitive types.
 * @param {string} dataType
 * @param {string} udtName
 * @param {boolean} nullable
 * @param {boolean} hasDefault
 */
function pgColumnTs(dataType, udtName, nullable, hasDefault) {
  let selectType;
  let writeType;
  if (dataType === "ARRAY") {
    const elem = udtName.startsWith("_") ? udtName.slice(1) : udtName;
    selectType = ["int2", "int4", "float4", "float8"].includes(elem)
      ? "number[]"
      : "string[]";
    writeType = selectType;
  } else {
    switch (udtName) {
      case "bool":
        selectType = "boolean";
        writeType = "boolean";
        break;
      case "int2":
      case "int4":
      case "float4":
      case "float8":
        selectType = "number";
        writeType = "number";
        break;
      case "int8":
      case "numeric":
        selectType = "string";
        writeType = "string | number";
        break;
      case "timestamptz":
      case "timestamp":
      case "date":
        selectType = "Date";
        writeType = "Date | string";
        break;
      case "json":
      case "jsonb":
        selectType = "unknown";
        writeType = "unknown";
        break;
      case "bytea":
        selectType = "Buffer";
        writeType = "Buffer";
        break;
      default:
        selectType = "string";
        writeType = "string";
        break;
    }
  }
  const s = nullable ? `${selectType} | null` : selectType;
  const w = nullable ? `${writeType} | null` : writeType;
  if (hasDefault) {
    return selectType === writeType
      ? `Generated<${s}>`
      : `ColumnType<${s}, ${w} | undefined, ${w}>`;
  }
  return selectType === writeType ? s : `ColumnType<${s}, ${w}, ${w}>`;
}

const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
try {
  const result = await pool.query(`
    SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position
  `);

  /** @type {Map<string, Array<{column_name: string, data_type: string, udt_name: string, is_nullable: string, column_default: string | null}>>} */
  const tables = new Map();
  for (const row of /** @type {unknown[]} */ (result.rows)) {
    const typedRow = /** @type {{
      table_name: string;
      column_name: string;
      data_type: string;
      udt_name: string;
      is_nullable: string;
      column_default: string | null;
    }} */ (row);
    const list = tables.get(typedRow.table_name) ?? [];
    list.push(typedRow);
    tables.set(typedRow.table_name, list);
  }

  /** @type {string[]} */
  const tableBlocks = [];
  for (const [tableName, columns] of tables) {
    const fields = columns.map((col) => {
      const tsType = pgColumnTs(
        col.data_type,
        col.udt_name,
        col.is_nullable === "YES",
        col.column_default !== null,
      );
      return `    ${col.column_name}: ${tsType};`;
    });
    tableBlocks.push(`  ${tableName}: {\n${fields.join("\n")}\n  };`);
  }

  const raw = `/* eslint-disable */
// AUTO-GENERATED from migrated PostgreSQL schema by scripts/generate-db-types.mjs (INV-08).
// Do not edit manually; run \`pnpm db:types\` after adding migrations.

import type { ColumnType, Generated } from "kysely";

export interface Database {
${tableBlocks.join("\n")}
}
`;

  const formatted = await prettier.format(raw, { filepath: outputPath });

  if (process.argv.includes("--check")) {
    let existing = "";
    try {
      existing = await readFile(outputPath, "utf8");
    } catch {
      console.error(
        `INV-08 failed: Missing ${outputPath}. Run \`pnpm db:types\`.`,
      );
      process.exitCode = 1;
    }
    if (process.exitCode !== 1) {
      if (existing !== formatted) {
        console.error(
          `INV-08 failed: ${outputPath} is out of sync with live PostgreSQL schema. Run \`pnpm db:types\`.`,
        );
        process.exitCode = 1;
      } else {
        console.log(
          `Database schema types verified (INV-08: ${tables.size} tables).`,
        );
      }
    }
  } else {
    await writeFile(outputPath, formatted, "utf8");
    console.log(`Generated ${outputPath} (${tables.size} tables).`);
  }
} finally {
  await pool.end();
}
