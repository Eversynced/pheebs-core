import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLocalReport } from "../src/index.js";

const DAY = 86_400_000;
const TODAY = new Date("2026-10-19T12:00:00.000Z");
const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures", name), "utf-8");

const row = (daysAgo: number, event: string, extra: Record<string, unknown> = {}) => ({
  timestamp: new Date(TODAY.getTime() - daysAgo * DAY).toISOString(),
  source: "hook",
  event,
  developer: "d",
  codebase: "acme/app",
  ai_tool: "claude_code",
  session_id: `s-${daysAgo}`,
  version: "1.4.0",
  ...extra,
});

// The rows the golden file came from, as `pheebs insights --local --json` printed it with the
// clock frozen at TODAY, minus the one unparseable line its log held, which is not an event.
const rows = [
  row(40, "session_started"),
  row(14, "subagent_spawned"),
  row(7, "subagent_spawned"),
  row(0, "subagent_spawned"),
  row(0, "prompt_submitted", { command_name: "review" }),
  row(0, "tool_use_completed", { tool_intent: "edit" }),
  row(0, "tool_use_completed", { tool_intent: "test_run" }),
  row(7, "tool_use_completed", { tool_intent: "edit" }),
];

describe("buildLocalReport", () => {
  it("serializes byte for byte as the CLI's local report did", () => {
    const report = buildLocalReport(rows, { days: 30, today: TODAY });
    expect(`${JSON.stringify(report, null, 2)}\n`).toBe(fixture("local-report-golden.json"));
  });

  it("counts a request for a check under a gated version in verification coverage and in wholesale accept alike", () => {
    const at = (i: number, event: string, extra: Record<string, unknown> = {}) => ({
      timestamp: `2026-10-13T08:0${i}:00.000Z`,
      event,
      ai_tool: "claude_code",
      session_id: "s",
      ...extra,
    });
    const log = [
      at(0, "prompt_submitted", { prompt_intent: "task", classifier_version: "cb-test" }),
      at(1, "tool_use_completed", { tool_intent: "edit", lines_changed: 5 }),
      at(2, "prompt_submitted", {
        prompt_intent: "direction",
        classifier_version: "cb-test",
        requests_verification: "true",
      }),
    ];
    const gated = buildLocalReport(log, {
      days: 30,
      today: TODAY,
      gatedClassifiers: new Set(["cb-test"]),
    }).sections.judgement_signals;
    expect(gated.verification_coverage).toMatchObject({ value: 1 });
    expect(gated.wholesale_accept).toMatchObject({ value: 0 });
    const ungated = buildLocalReport(log, { days: 30, today: TODAY }).sections.judgement_signals;
    expect(ungated.verification_coverage).toMatchObject({ value: 0 });
  });

  it("reports nothing to judge for an empty log, naming why", () => {
    const report = buildLocalReport([], { days: 30, today: TODAY });
    expect(report.sections.repertoire).toEqual({ enabled: false, reason: "insufficient_data" });
    expect(report.sections.judgement_signals.unavailable.verification_coverage).toBe(
      "insufficient_data",
    );
  });

  it("skips rows of the wrong shape instead of throwing", () => {
    const messy = [null, 7, "x", [], { timestamp: 1 }, ...rows];
    expect(buildLocalReport(messy, { days: 30, today: TODAY })).toEqual(
      buildLocalReport(rows, { days: 30, today: TODAY }),
    );
  });

  it("returns nothing that carries a path, prompt text or source", () => {
    const secrets = ["/home/dev/secret-repo/src/a.ts", "rotate the prod key", "const apiKey ="];
    const leaky = rows.map((r) => ({
      ...r,
      cwd: secrets[0],
      file_path: secrets[0],
      prompt_text: secrets[1],
      tool_response: secrets[2],
    }));
    const out = JSON.stringify(buildLocalReport(leaky, { days: 30, today: TODAY }));
    for (const secret of secrets) expect(out).not.toContain(secret);
  });

  it("neither mutates its input nor depends on the clock", () => {
    const frozen = structuredClone(rows);
    for (const r of frozen) Object.freeze(r);
    Object.freeze(frozen);
    const first = buildLocalReport(frozen, { days: 30, today: TODAY });
    expect(buildLocalReport(frozen, { days: 30, today: TODAY })).toEqual(first);
    expect(frozen).toEqual(rows);
  });
});

describe("the package boundary", () => {
  it("imports nothing but its own files, so no Node module and no dependency", () => {
    const dir = join(import.meta.dirname, "..", "src");
    const sources = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      const text = readFileSync(join(dir, file), "utf-8");
      for (const [, spec] of text.matchAll(/from "([^"]+)"/g)) {
        expect(spec.startsWith("./"), `${file} imports ${spec}`).toBe(true);
      }
      // A bare or dynamic import has no `from`, and the clock and randomness need no import.
      expect(text, file).not.toMatch(
        /\bimport\s*["(]|\brequire\(|Date\.now|new Date\(\)|Math\.random/,
      );
    }
  });
});
