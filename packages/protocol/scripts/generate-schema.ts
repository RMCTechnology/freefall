/**
 * Writes JSON Schema files for the protocol into packages/protocol/schema/.
 *
 *   pnpm --filter @freefall/protocol schema          # regenerate
 *   pnpm --filter @freefall/protocol schema:check    # fail if files are stale (CI)
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSON_SCHEMA_EXPORTS, PROTOCOL_VERSION, toJsonSchema, type JsonSchemaName } from "../src/index.ts";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "schema");
const check = process.argv.includes("--check");
mkdirSync(outDir, { recursive: true });

const stale: string[] = [];
const names = Object.keys(JSON_SCHEMA_EXPORTS) as JsonSchemaName[];
const files: Record<string, string> = {};
for (const name of names) {
  files[`${name}.json`] = JSON.stringify(toJsonSchema(name), null, 2) + "\n";
}
files["index.json"] =
  JSON.stringify({ protocolVersion: PROTOCOL_VERSION, schemas: names.map((n) => `${n}.json`) }, null, 2) + "\n";

for (const [file, content] of Object.entries(files)) {
  const path = join(outDir, file);
  if (check) {
    if (!existsSync(path) || readFileSync(path, "utf8") !== content) stale.push(file);
  } else {
    writeFileSync(path, content);
  }
}

if (check && stale.length > 0) {
  console.error(`Stale JSON Schema files (run \`pnpm schema\`): ${stale.join(", ")}`);
  process.exit(1);
}
console.log(check ? "JSON Schema files are up to date." : `Wrote ${Object.keys(files).length} files to ${outDir}`);
