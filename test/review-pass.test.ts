// Target: test/review-pass.test.ts
import { describe, expect, it } from "vitest";
import { buildLocalReport } from "../src/index.js";
import { reviewPass } from "../src/verification.js";

const TODAY = new Date("2026-10-19T12:00:00Z");

type Fields = Record<string, unknown>;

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
const review: [string, Fields] = [
  "subagent_spawned",
  { role: "review", agent_type: "code-reviewer", agent_id: "r1" },
];
const generate: [string, Fields] = [
  "subagent_spawned",
  { role: "generate", agent_type: "general-purpose", agent_id: "g1" },
];

describe("reviewPass", () => {
  it("credits a review to the edited session it ran in, and to no other", () => {
    const rows = [
      ...session("a", "2026-10-13", edit, review),
      // Edited, and its review ran in another session: same session only.
      ...session("b", "2026-10-13", edit),
      ...session("c", "2026-10-13", review),
      ...session("d", "2026-10-13", edit, generate),
    ];
    expect(reviewPass(rows, 30, TODAY)).toEqual({ sessions: 3, reviewed: 1 });
  });

  it("does not credit a review that ran before any edit in the session", () => {
    const rows = session("a", "2026-10-13", review, edit);
    expect(reviewPass(rows, 30, TODAY)).toEqual({ sessions: 1, reviewed: 0 });
  });

  it("is absent, never 0 of 0, when no session in the window edited", () => {
    const rows = [
      ...session("a", "2026-10-13", review),
      // Edited and reviewed, but ended before the window.
      ...session("b", "2026-09-01", edit, review),
    ];
    expect(reviewPass(rows, 30, TODAY)).toBeUndefined();
    expect(reviewPass([], 30, TODAY)).toBeUndefined();
  });

  it("dates a session by its last event and reads it whole", () => {
    const rows = [
      ...session("a", "2026-09-10", edit),
      ...session("a", "2026-10-13", review),
      ...session("scan", "2026-10-13", edit, review),
    ];
    expect(reviewPass(rows, 30, TODAY)).toEqual({ sessions: 1, reviewed: 1 });
    expect(reviewPass(rows, 3, TODAY)).toBeUndefined();
  });
});

describe("review pass in the local report", () => {
  it("sits under verification coverage, over the same edited sessions", () => {
    const rows = [
      ...session("a", "2026-10-13", edit, review),
      ...session("b", "2026-10-13", edit, ["tool_use_completed", { tool_intent: "test_run" }]),
    ];
    const report = buildLocalReport(rows, { days: 30, today: TODAY });
    expect(report.sections.judgement_signals.verification_coverage).toEqual({
      value: 0.5,
      unit: "share",
      review_pass: { sessions: 2, reviewed: 1 },
    });
  });

  it("is left out with verification coverage when nothing edited", () => {
    const rows = session("a", "2026-10-13", review);
    const signals = buildLocalReport(rows, { days: 30, today: TODAY }).sections.judgement_signals;
    expect(signals.verification_coverage).toBeUndefined();
    expect(signals.unavailable.verification_coverage).toBe("insufficient_data");
  });
});
