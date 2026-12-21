import { describe, expect, it } from "vitest";
import { buildLocalReport } from "../src/index.js";
import { reviewPass, verificationCoverage } from "../src/verification.js";

const TODAY = new Date("2026-10-19T12:00:00Z");

type Fields = Record<string, unknown>;

// One session in order, an hour apart, each step an event and its fields.
function session(id: string, day: string, ...steps: [string, Fields?][]): Fields[] {
  return steps.map(([event, fields], i) => ({
    timestamp: `${day}T1${i}:00:00.000Z`,
    event,
    ai_tool: "claude_code",
    session_id: id,
    ...fields,
  }));
}

const edit: [string, Fields] = ["tool_use_completed", { tool_intent: "edit" }];
const test: [string, Fields] = ["tool_use_failed", { tool_intent: "test_run" }];
const lint: [string, Fields] = ["tool_use_completed", { tool_intent: "lint" }];
const GATED = new Set(["v3"]);
const askLabeled: [string, Fields] = [
  "prompt_submitted",
  { requests_verification: true, classifier_version: "v3", prompt_intent: "task" },
];

describe("verificationCoverage", () => {
  it("is the share of edited sessions where a check followed an edit", () => {
    const rows = [
      ...session("a", "2026-10-13", edit, test),
      ...session("b", "2026-10-13", edit, lint),
      // A check before any change verified nothing the AI wrote.
      ...session("c", "2026-10-13", lint, edit),
      ...session("d", "2026-10-13", edit),
      // No edit, so not in the denominator.
      ...session("e", "2026-10-13", lint),
    ];
    expect(verificationCoverage(rows, 30, TODAY, GATED)).toEqual({ value: 0.5, unit: "share" });
  });

  it("has nothing to say without an edited session, rather than a zero", () => {
    const rows = session("a", "2026-10-13", lint);
    expect(verificationCoverage(rows, 30, TODAY, GATED)).toEqual({ reason: "insufficient_data" });
  });

  it("counts a request under a gated version as a check, and ignores one under any other", () => {
    const rows = [
      ...session("a", "2026-10-13", edit, test),
      ...session("b", "2026-10-13", edit, askLabeled),
      ...session("c", "2026-10-13", edit, [
        "prompt_submitted",
        { ...askLabeled[1], classifier_version: "v2" },
      ]),
      ...session("d", "2026-10-13", edit, ["prompt_submitted", { requests_verification: true }]),
      ...session("e", "2026-10-13", askLabeled, edit),
    ];
    expect(verificationCoverage(rows, 30, TODAY, GATED)).toEqual({ value: 0.4, unit: "share" });
    expect(verificationCoverage(rows, 30, TODAY, new Set())).toEqual({ value: 0.2, unit: "share" });
  });

  it("dates a session by its last event and reads it whole", () => {
    const rows = [
      // Began before the window and ended in it: its earlier edit still counts.
      ...session("a", "2026-09-10", edit),
      ...session("a", "2026-10-13", test),
      // Ended before the window.
      ...session("b", "2026-09-10", edit),
    ];
    expect(verificationCoverage(rows, 30, TODAY, GATED)).toEqual({ value: 1, unit: "share" });
    expect(verificationCoverage(rows, 3, TODAY, GATED)).toEqual({ reason: "insufficient_data" });
  });

  it("reports a weekly trend, oldest first, only from two weeks up", () => {
    const rows = [
      ...session("a", "2026-10-06", edit, test),
      ...session("b", "2026-10-06", edit),
      ...session("c", "2026-10-13", edit, test),
    ];
    expect(verificationCoverage(rows, 30, TODAY, GATED)).toEqual({
      value: 2 / 3,
      unit: "share",
      trend: [0.5, 1],
    });
  });

  it("leaves manual scans and rows without a usable time out", () => {
    const rows = [
      ...session("a", "2026-10-13", edit, test),
      ...session("scan", "2026-10-13", edit),
      { event: "tool_use_completed", tool_intent: "edit", session_id: "x", timestamp: "never" },
    ];
    expect(verificationCoverage(rows, 30, TODAY, GATED)).toEqual({ value: 1, unit: "share" });
  });
});

const review: [string, Fields] = [
  "subagent_spawned",
  { role: "review", agent_type: "code-reviewer", agent_id: "r1" },
];
const generate: [string, Fields] = [
  "subagent_spawned",
  { role: "generate", agent_type: "general-purpose", agent_id: "g1" },
];

function onClient(version: string, id: string, day: string, ...steps: [string, Fields?][]) {
  return session(id, day, ...steps).map((row) => ({ version, ...row }));
}

// A client that records a sub-agent's role, the field a review pass is read from.
const current = (id: string, day: string, ...steps: [string, Fields?][]) =>
  onClient("1.4.0", id, day, ...steps);

describe("reviewPass", () => {
  it("credits a review to the edited session it ran in, and to no other", () => {
    const rows = [
      ...current("a", "2026-10-13", edit, review),
      // Edited, and its review ran in another session: same session only.
      ...current("b", "2026-10-13", edit),
      ...current("c", "2026-10-13", review),
      ...current("d", "2026-10-13", edit, generate),
    ];
    expect(reviewPass(rows, 30, TODAY)).toEqual({ sessions: 3, reviewed: 1 });
  });

  it("does not credit a review that ran before any edit in the session", () => {
    const rows = current("a", "2026-10-13", review, edit);
    expect(reviewPass(rows, 30, TODAY)).toEqual({ sessions: 1, reviewed: 0 });
  });

  it("is absent, never 0 of 0, when no session in the window edited", () => {
    const rows = [
      ...current("a", "2026-10-13", review),
      // Edited and reviewed, but ended before the window.
      ...current("b", "2026-09-01", edit, review),
    ];
    expect(reviewPass(rows, 30, TODAY)).toBeUndefined();
    expect(reviewPass([], 30, TODAY)).toBeUndefined();
  });

  it("dates a session by its last event and reads it whole", () => {
    const rows = [
      ...current("a", "2026-09-10", edit),
      ...current("a", "2026-10-13", review),
      ...current("scan", "2026-10-13", edit, review),
    ];
    expect(reviewPass(rows, 30, TODAY)).toEqual({ sessions: 1, reviewed: 1 });
    expect(reviewPass(rows, 3, TODAY)).toBeUndefined();
  });

  it("leaves out a session from a client that could not record a review", () => {
    const rows = [
      ...onClient("0.7.1", "a", "2026-10-13", edit, review),
      ...onClient("0.8.0", "b", "2026-10-13", edit, review),
      ...onClient("1.4.0", "c", "2026-10-13", edit),
      ...session("d", "2026-10-13", edit, review),
      ...onClient("0.7.1", "e", "2026-10-13", edit),
      ...onClient("0.8.0", "e", "2026-10-13", review),
      ...onClient("1.4.0", "f", "2026-10-13", edit),
      ...session("f", "2026-10-14", review),
      ...onClient("dev", "g", "2026-10-13", edit, review),
    ];
    expect(reviewPass(rows, 30, TODAY)).toEqual({ sessions: 3, reviewed: 2 });
  });

  it("is absent when every edited session is from a client that could not record a review", () => {
    const rows = [
      ...onClient("0.7.1", "a", "2026-10-13", edit, review),
      ...session("b", "2026-10-13", edit),
    ];
    expect(reviewPass(rows, 30, TODAY)).toBeUndefined();
    const coverage = buildLocalReport(rows, { days: 30, today: TODAY }).sections.judgement_signals
      .verification_coverage;
    expect(coverage).toEqual({ value: 0, unit: "share" });
  });
});

describe("review pass in the local report", () => {
  it("sits under verification coverage, over the same edited sessions", () => {
    const rows = [
      ...current("a", "2026-10-13", edit, review),
      ...current("b", "2026-10-13", edit, ["tool_use_completed", { tool_intent: "test_run" }]),
    ];
    const report = buildLocalReport(rows, { days: 30, today: TODAY });
    expect(report.sections.judgement_signals.verification_coverage).toEqual({
      value: 0.5,
      unit: "share",
      review_pass: { sessions: 2, reviewed: 1 },
    });
  });

  it("is left out with verification coverage when nothing edited", () => {
    const rows = current("a", "2026-10-13", review);
    const signals = buildLocalReport(rows, { days: 30, today: TODAY }).sections.judgement_signals;
    expect(signals.verification_coverage).toBeUndefined();
    expect(signals.unavailable.verification_coverage).toBe("insufficient_data");
  });
});
