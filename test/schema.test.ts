import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLocalReport, REPORT_SCHEMA_VERSION } from "../src/index.js";

const TODAY = new Date("2026-10-19T12:00:00Z");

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
  "exclusiveMinimum",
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
  if (
    s.type &&
    !["object", "array", "integer", "number", "string", "boolean"].includes(s.type as string)
  ) {
    throw new Error(`unsupported type ${s.type}`);
  }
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
    if (!s.items) throw new Error("array schema without items");
    if (typeof s.minItems === "number" && items.length < s.minItems) return false;
    return items.every((item) => conforms(item, s.items as Schema));
  }
  return scalarConforms(value, s);
}

const KINDS: Record<string, (value: unknown) => boolean> = {
  integer: Number.isInteger,
  number: Number.isFinite,
  string: (v) => typeof v === "string",
  boolean: (v) => typeof v === "boolean",
};

function scalarConforms(value: unknown, s: Schema): boolean {
  if (typeof s.type === "string" && KINDS[s.type] && !KINDS[s.type](value)) return false;
  if (typeof value !== "number") return true;
  if (typeof s.minimum === "number" && value < s.minimum) return false;
  if (typeof s.exclusiveMinimum === "number" && value <= s.exclusiveMinimum) return false;
  return !(typeof s.maximum === "number" && value > s.maximum);
}

describe("the local report schema", () => {
  it("carries the version the package exports", () => {
    expect(schema["x-schema-version"]).toBe(REPORT_SCHEMA_VERSION);
  });

  it("accepts the committed golden report", () => {
    expect(conforms(read("fixtures", "local-report-golden.json"), schema)).toBe(true);
  });

  it("accepts the report of an empty log", () => {
    const empty = buildLocalReport([], { days: 30, today: TODAY });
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

  it("accepts the report of every case in the parity fixture", () => {
    const { cases } = read("fixtures", "repertoire-parity.json") as {
      cases: { today: string; events: unknown[] }[];
    };
    expect(cases.length).toBeGreaterThan(0);
    for (const { today, events } of cases) {
      expect(conforms(buildLocalReport(events, { days: 30, today: new Date(today) }), schema)).toBe(
        true,
      );
    }
  });

  it("accepts the report of a gated log, with every signal present or with a reason", () => {
    const at = (id: string, i: number, event: string, extra = {}) => ({
      timestamp: `2026-10-13T08:0${i}:00.000Z`,
      event,
      ai_tool: "claude_code",
      session_id: id,
      ...extra,
    });
    const asked = (i: number, intent: string) =>
      at("a", i, "prompt_submitted", {
        prompt_intent: intent,
        task_scope: "bounded",
        classifier_version: "cb-test",
      });
    const rows = [
      asked(0, "task"),
      asked(1, "repair"),
      asked(2, "repair"),
      at("a", 3, "session_token_usage", { model: "claude-sonnet-5-5" }),
      at("a", 4, "tool_use_completed", { tool_intent: "edit", lines_changed: 5 }),
    ];
    const options = { days: 30, today: TODAY, gatedClassifiers: new Set(["cb-test"]) };
    const report = buildLocalReport(rows, options);
    expect(report.sections.judgement_signals).toHaveProperty("wholesale_accept");
    expect(report.sections.judgement_signals).toHaveProperty("repair_attribution");
    expect(conforms(report, schema)).toBe(true);
    const noUsage = buildLocalReport(
      rows.filter((r) => r.event !== "session_token_usage"),
      options,
    );
    expect(noUsage.sections.judgement_signals.unavailable.model_fit).toBe("no_usage");
    expect(conforms(noUsage, schema)).toBe(true);
  });

  it("accepts the priced block under model_fit, and rejects one with an extra key", () => {
    const rows = [
      {
        timestamp: "2026-10-13T08:00:00.000Z",
        event: "prompt_submitted",
        ai_tool: "claude_code",
        session_id: "a",
        prompt_intent: "task",
        task_scope: "bounded",
        classifier_version: "cb-test",
      },
      {
        timestamp: "2026-10-13T08:01:00.000Z",
        event: "session_token_usage",
        ai_tool: "claude_code",
        session_id: "a",
        model: "claude-opus-5-5",
        input_tokens: 10,
        output_tokens: 5,
        cache_read_tokens: 3,
        cache_write_tokens: 2,
      },
    ];
    const prices = {
      pricer: (m: string) => (m === "claude-opus-5-5" ? 10 : 1),
      asOf: "2026-10-10",
    };
    const report = buildLocalReport(rows, {
      days: 30,
      today: TODAY,
      gatedClassifiers: new Set(["cb-test"]),
      prices,
    });
    const priced = report.sections.judgement_signals.model_fit?.priced;
    expect(priced?.savings).toHaveLength(1);
    expect(priced?.sessions_by_recommended_class).toEqual([{ class: "medium", sessions: 1 }]);
    expect(priced?.cache).toBeDefined();
    expect(priced?.scope_distribution).toBeDefined();
    expect(conforms(report, schema)).toBe(true);
    const bad = JSON.parse(JSON.stringify(report));
    bad.sections.judgement_signals.model_fit.priced.score = 2;
    expect(conforms(bad, schema)).toBe(false);
    for (const broken of [
      { class: "medium", sessions: 0 },
      { class: "huge", sessions: 1 },
      { class: "medium", sessions: 1, share: 1 },
    ]) {
      const wrong = JSON.parse(JSON.stringify(report));
      wrong.sections.judgement_signals.model_fit.priced.sessions_by_recommended_class = [broken];
      expect(conforms(wrong, schema)).toBe(false);
    }
    for (const [count, valid] of [
      [0, true],
      [-1, false],
      [0.5, false],
    ] as const) {
      const some = JSON.parse(JSON.stringify(report));
      some.sections.judgement_signals.model_fit.priced.effort_suggestions = count;
      expect(conforms(some, schema)).toBe(valid);
    }
    const flat = JSON.parse(JSON.stringify(report));
    flat.sections.judgement_signals.model_fit.priced.savings[0].usd = 0;
    expect(conforms(flat, schema)).toBe(false);
  });

  it("accepts the tokens section, and rejects a share above 1 or an extra key", () => {
    const usage = (id: string, day: string, fields = {}) => ({
      timestamp: `${day}T08:00:00.000Z`,
      event: "session_token_usage",
      ai_tool: "claude_code",
      session_id: id,
      model: "claude-opus-5-5",
      from_subagent: false,
      input_tokens: 10,
      output_tokens: 4,
      ...fields,
    });
    const report = buildLocalReport(
      [usage("a", "2026-10-12"), usage("b", "2026-10-13", { from_subagent: true })],
      { days: 30, today: TODAY },
    );
    expect(report.sections.tokens).toMatchObject({ enabled: true, sessions: 2 });
    expect(conforms(report, schema)).toBe(true);
    const over = JSON.parse(JSON.stringify(report));
    over.sections.tokens.subagent_share = 1.5;
    expect(conforms(over, schema)).toBe(false);
    const extra = JSON.parse(JSON.stringify(report));
    extra.sections.tokens.by_model[0].cost = 1;
    expect(conforms(extra, schema)).toBe(false);
  });

  it("accepts a report from 0.3.0 that has no tokens section", () => {
    const golden = read("fixtures", "local-report-golden.json");
    expect(golden.sections.tokens).toBeDefined();
    delete golden.sections.tokens;
    expect(conforms(golden, schema)).toBe(true);
  });

  it("accepts a model fit from 0.3.0 that has no unsized count", () => {
    const rows = ["a", "b"].flatMap((id) => [
      {
        timestamp: "2026-10-13T08:00:00.000Z",
        event: "prompt_submitted",
        ai_tool: "claude_code",
        session_id: id,
        prompt_intent: "task",
        classifier_version: "cb-test",
        task_scope: "bounded",
      },
      {
        timestamp: "2026-10-13T09:00:00.000Z",
        event: "session_token_usage",
        ai_tool: "claude_code",
        session_id: id,
        model: "claude-sonnet-5-5",
        from_subagent: false,
        input_tokens: 10,
        output_tokens: 4,
      },
    ]);
    const report = buildLocalReport(rows, {
      days: 30,
      today: TODAY,
      gatedClassifiers: new Set(["cb-test"]),
    });
    expect(report.sections.judgement_signals).toMatchObject({ model_fit: { unsized: 0 } });
    expect(conforms(report, schema)).toBe(true);
    const old = JSON.parse(JSON.stringify(report));
    delete old.sections.judgement_signals.model_fit.unsized;
    expect(conforms(old, schema)).toBe(true);
    old.sections.judgement_signals.model_fit.unsized = -1;
    expect(conforms(old, schema)).toBe(false);
  });

  it("rejects a reason a signal cannot have and a signal on both sides", () => {
    const golden = read("fixtures", "local-report-golden.json");
    golden.sections.judgement_signals.unavailable.pushback_rate = "needs_backend";
    expect(conforms(golden, schema)).toBe(false);
    golden.sections.judgement_signals.unavailable.pushback_rate = "no_usage";
    expect(conforms(golden, schema)).toBe(false);
  });

  it("accepts a coverage that ignores an ungated request, an absent one and a coverage with no trend", () => {
    const at = (day: string, hour: number, event: string, extra = {}) => ({
      timestamp: `${day}T${hour}:00:00.000Z`,
      event,
      ai_tool: "claude_code",
      session_id: "s",
      ...extra,
    });
    const edit = at("2026-10-19", 10, "tool_use_completed", { tool_intent: "edit" });
    const asked = at("2026-10-19", 11, "prompt_submitted", {
      requests_verification: "true",
      classifier_version: "v1",
    });
    const ran = at("2026-10-19", 11, "tool_use_completed", { tool_intent: "test_run" });

    const ignored = buildLocalReport([edit, asked], { days: 30, today: TODAY });
    expect(ignored.sections.judgement_signals.verification_coverage).toEqual({
      value: 0,
      unit: "share",
    });
    expect(conforms(ignored, schema)).toBe(true);
    const none = buildLocalReport([], { days: 30, today: TODAY });
    expect(none.sections.judgement_signals.unavailable.verification_coverage).toBe(
      "insufficient_data",
    );
    expect(conforms(none, schema)).toBe(true);

    const oneWeek = buildLocalReport([edit, ran], { days: 30, today: TODAY });
    expect(oneWeek.sections.judgement_signals.verification_coverage).toEqual({
      value: 1,
      unit: "share",
    });
    expect(conforms(oneWeek, schema)).toBe(true);
  });

  it("accepts a review pass, a v2 report written before it, and rejects one with an extra key", () => {
    const golden = read("fixtures", "local-report-golden.json");
    const coverage = golden.sections.judgement_signals.verification_coverage;
    expect(coverage.review_pass).toBeDefined();
    expect(conforms(golden, schema)).toBe(true);
    const older = JSON.parse(JSON.stringify(golden));
    delete older.sections.judgement_signals.verification_coverage.review_pass;
    expect(conforms(older, schema)).toBe(true);
    const extra = JSON.parse(JSON.stringify(golden));
    extra.sections.judgement_signals.verification_coverage.review_pass.share = 0;
    expect(conforms(extra, schema)).toBe(false);
    const empty = JSON.parse(JSON.stringify(golden));
    empty.sections.judgement_signals.verification_coverage.review_pass = {
      sessions: 0,
      reviewed: 0,
    };
    expect(conforms(empty, schema)).toBe(false);
  });

  it("rejects a value that breaks a bound, an enum, a required key or a trend length", () => {
    const golden = () => read("fixtures", "local-report-golden.json");
    const mutations: ((g: ReturnType<typeof golden>) => void)[] = [
      (g) => {
        g.sections.judgement_signals.verification_coverage.value = 1.5;
      },
      (g) => {
        g.sections.judgement_signals.verification_coverage.trend = [1];
      },
      (g) => {
        g.sections.repertoire.competencies[0].state = "mastered";
      },
      (g) => {
        delete g.days;
      },
      (g) => {
        g.sections.judgement_signals.unavailable.model_fit = "later";
      },
    ];
    for (const mutate of mutations) {
      const g = golden();
      mutate(g);
      expect(conforms(g, schema)).toBe(false);
    }
  });
});
