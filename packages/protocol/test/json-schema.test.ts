import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JSON_SCHEMA_EXPORTS, toJsonSchema, type JsonSchemaName } from "../src/index.ts";

const schemaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "schema");

describe("JSON Schema export", () => {
  const names = Object.keys(JSON_SCHEMA_EXPORTS) as JsonSchemaName[];

  it.each(names)("generates %s", (name) => {
    const s = toJsonSchema(name);
    expect(s["$schema"]).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(s["$id"]).toContain(`${name}.json`);
  });

  it.each(names)("checked-in schema/%s.json is up to date (run `pnpm schema`)", (name) => {
    const onDisk = JSON.parse(readFileSync(join(schemaDir, `${name}.json`), "utf8")) as unknown;
    expect(onDisk).toEqual(toJsonSchema(name));
  });

  it("represents recursive AX trees with $ref", () => {
    const text = JSON.stringify(toJsonSchema("ax-snapshot"));
    expect(text).toContain('"$ref":"#/$defs/AXNode"');
  });
});
