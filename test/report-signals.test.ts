import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildLocalReport,
  labelSignals,
  modelFit,
  REPORT_SCHEMA_VERSION,
  repairAttribution,
} from "../src/index.js";

const TODAY = new Date("2026-10-19T12:00:00.000Z");
const GATED = new Set(["cb-test"]);
const base = { days: 30, today: TODAY };
const gated = { ...base, gatedClassifiers: GATED };

type Fields = Record<string, unknown>;
const ev = (id: string, i: number, event: string, fields: Fields = {}): Fields => ({
  timestamp: `2026-10-13T08:${String(i).padStart(2, "0")}:00.000Z`,
  event,
  ai_tool: "claude_code",
  session_id: id,
  ...fields,
});
const prompt = (id: string, i: number, intent: string, scope?: string): Fields =>
  ev(id, i, "prompt_submitted", {
    prompt_intent: intent,
    classifier_version: "cb-test",
    ...(scope && { task_scope: scope }),
  });
const usage = (id: string, i: number, model: string): Fields =>
  ev(id, i, "session_token_usage", { model, input_tokens: 10, output_tokens: 5 });

const labeled = [
  prompt("a", 0, "task", "bounded"),
  prompt("a", 1, "repair", "bounded"),
  prompt("a", 2, "repair", "bounded"),
  prompt("a", 3, "approval"),
  usage("a", 4, "claude-sonnet-5-5"),
  prompt("b", 0, "task", "bounded"),
  usage("b", 1, "claude-sonnet-5-5"),
];
const noUsage = labeled.filter((r) => r.event !== "session_token_usage");

const signals = (rows: unknown[], options = gated) =>
  buildLocalReport(rows, options).sections.judgement_signals;
const NAMES = [
  "verification_coverage",
  "pushback_rate",
  "refinement_to_repair",
  "wholesale_accept",
  "model_fit",
  "repair_attribution",
] as const;

describe("the local report's judgement signals", () => {
  it("is schema version 2", () => {
    expect(REPORT_SCHEMA_VERSION).toBe("2");
  });

  it("carries each signal the events can compute, equal to what its own function returns", () => {
    const rows = [...labeled];
    const got = signals(rows);
    const direct = labelSignals(rows, gated);
    expect(got.pushback_rate).toEqual(direct.pushback_rate);
    expect(got.refinement_to_repair).toEqual(direct.refinement_to_repair);
    expect(got.model_fit).toEqual(modelFit(rows, gated));
    expect(got.repair_attribution).toEqual(repairAttribution(rows, gated));
    expect(got.repair_attribution).toMatchObject({ sessions: 1, unread: 0 });
    expect(got.model_fit).toMatchObject({ sessions: 2 });
  });

  it("puts every signal in exactly one place, a key or a reason, never both and never neither", () => {
    for (const rows of [[], labeled, noUsage]) {
      for (const options of [base, gated]) {
        const got = signals(rows, options) as unknown as Record<string, unknown>;
        const unavailable = got.unavailable as Record<string, string>;
        for (const name of NAMES) {
          expect(name in got !== name in unavailable, `${name}`).toBe(true);
        }
      }
    }
  });

  it("names a missing signal's reason: needs_classifier_gate with no gate set", () => {
    const { unavailable, ...present } = signals(labeled, base);
    expect(unavailable).toMatchObject({
      pushback_rate: "needs_classifier_gate",
      refinement_to_repair: "needs_classifier_gate",
      wholesale_accept: "needs_classifier_gate",
      model_fit: "needs_classifier_gate",
      repair_attribution: "needs_classifier_gate",
    });
    expect(Object.keys(present)).not.toContain("model_fit");
  });

  it("says no_usage for the two signals that need a model when no usage row exists", () => {
    const { unavailable } = signals(noUsage);
    expect(unavailable.model_fit).toBe("no_usage");
    expect(unavailable.repair_attribution).toBe("no_usage");
    expect(signals(noUsage).pushback_rate).toBeDefined();
  });

  it("keeps a reason that says nothing to judge apart from the gate", () => {
    const calm = [prompt("b", 0, "task", "bounded"), usage("b", 1, "claude-sonnet-5-5")];
    expect(signals(calm).unavailable.repair_attribution).toBe("insufficient_data");
    expect(signals(calm).unavailable.refinement_to_repair).toBe("insufficient_data");
  });

  it("judges the signals over the days it is given, not a longer window", () => {
    const week = { ...gated, days: 3 };
    expect(signals(labeled, week).unavailable.pushback_rate).toBe("needs_classifier_gate");
    expect(signals(labeled, gated).pushback_rate).toBeDefined();
  });

  it("never says needs_backend, in the report or the schema", () => {
    const schema = readFileSync(
      join(import.meta.dirname, "..", "schema", "local-report.schema.json"),
      "utf-8",
    );
    expect(schema).not.toContain("needs_backend");
    expect(JSON.stringify(signals(labeled))).not.toContain("needs_backend");
    expect(JSON.stringify(signals([]))).not.toContain("needs_backend");
  });

  it("leaves the report the same for the same events and gate, and skips wrong rows", () => {
    const messy = [null, 7, "x", [], ...labeled];
    expect(buildLocalReport(messy, gated)).toEqual(buildLocalReport(labeled, gated));
  });
});
