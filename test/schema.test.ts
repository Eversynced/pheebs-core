import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLocalReport, REPORT_SCHEMA_VERSION } from "../src/index.js";

type Schema = Record<string, unknown>;

const read = (...parts: string[]) =>
  JSON.parse(readFileSync(join(import.meta.dirname, ...parts), "utf-8"));
const schema: Schema = read("..", "schema", "local-report.schema.json");

// Covers the keywords the schema uses and no others, so a keyword added to the schema without
// support here throws instead of passing quietly.
const KNOWN = new Set([
  "$schema",
  "title",
  "description",
  "x-schema-version",
  "type",
  "const",
  "enum",
  "required",
  "properties",
  "additionalProperties",
  "items",
  "minItems",
  "minimum",
  "maximum",
  "oneOf",
]);

function conforms(value: unknown, s: Schema): boolean {
  for (const key of Object.keys(s)) if (!KNOWN.has(key)) throw new Error(`unsupported ${key}`);
  if ("const" in s && value !== s.const) return false;
  if (s.enum && !(s.enum as unknown[]).includes(value)) return false;
  if (s.oneOf) {
    return (s.oneOf as Schema[]).filter((branch) => conforms(value, branch)).length === 1;
  }
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
  if (s.type === "object") {
    if (!isObject) return false;
    const props = (s.properties ?? {}) as Record<string, Schema>;
    const obj = value as Record<string, unknown>;
    if (((s.required ?? []) as string[]).some((k) => !(k in obj))) return false;
    return Object.entries(obj).every(([k, v]) =>
      k in props ? conforms(v, props[k]) : s.additionalProperties !== false,
    );
  }
  if (s.type === "array") {
    const items = value as unknown[];
    if (!Array.isArray(value)) return false;
    if (typeof s.minItems === "number" && items.length < s.minItems) return false;
    return items.every((item) => conforms(item, s.items as Schema));
  }
  if (s.type === "integer" && !Number.isInteger(value)) return false;
  if (s.type === "number" && typeof value !== "number") return false;
  if (s.type === "string" && typeof value !== "string") return false;
  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) return false;
    if (typeof s.maximum === "number" && value > s.maximum) return false;
  }
  return true;
}

describe("the local report schema", () => {
  it("carries the version the package exports", () => {
    expect(schema["x-schema-version"]).toBe(REPORT_SCHEMA_VERSION);
  });

  it("accepts the committed golden report", () => {
    expect(conforms(read("fixtures", "local-report-golden.json"), schema)).toBe(true);
  });

  it("accepts the report of an empty log", () => {
    const empty = buildLocalReport([], { days: 30, today: new Date("2026-10-19T12:00:00Z") });
    expect(conforms(empty, schema)).toBe(true);
  });

  it("rejects a key the schema does not name", () => {
    const golden = read("fixtures", "local-report-golden.json");
    expect(conforms({ ...golden, score: 1 }, schema)).toBe(false);
  });

  it("rejects a section that is neither shape of repertoire", () => {
    const golden = read("fixtures", "local-report-golden.json");
    golden.sections.repertoire = { enabled: false, reason: "insufficient_data", sessions: 1 };
    expect(conforms(golden, schema)).toBe(false);
  });
});
