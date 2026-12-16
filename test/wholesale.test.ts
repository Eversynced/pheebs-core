import { describe, expect, it } from "vitest";
import { labelSignals } from "../src/judgement.js";

const TODAY = new Date("2026-10-19T12:00:00Z");
const options = { days: 30, today: TODAY, gatedClassifiers: new Set(["cb-test"]) };

type Fields = Record<string, unknown>;
type Step = [string, Fields?];

function session(id: string, day: string, tool: string, ...steps: Step[]): Fields[] {
  return steps.map(([event, fields], i) => ({
    timestamp: `${day}T${String(8 + i).padStart(2, "0")}:00:00.000Z`,
    event,
    ai_tool: tool,
    session_id: id,
    ...fields,
  }));
}
const cc = (id: string, ...steps: Step[]) => session(id, "2026-10-13", "claude_code", ...steps);

const prompt = (intent: string, extra: Fields = {}): Step => [
  "prompt_submitted",
  { prompt_intent: intent, classifier_version: "cb-test", ...extra },
];
const unlabeled: Step = [
  "prompt_submitted",
  { prompt_intent: "task", classifier_version: "other" },
];
const edit = (lines: unknown): Step => [
  "tool_use_completed",
  { tool_intent: "edit", lines_changed: lines },
];
const testPass: Step = ["tool_use_completed", { tool_intent: "test_run" }];
const testFail: Step = ["tool_use_failed", { tool_intent: "test_run" }];

const wholesale = (rows: unknown[]) => labelSignals(rows, options).wholesale_accept;

describe("wholesale_accept", () => {
  it("is the share of changed lines in sessions that shipped unchecked, with the population beside it", () => {
    const rows = [
      ...cc("a", prompt("task"), edit(30), prompt("approval")),
      ...cc("b", prompt("task"), edit(10), testPass, prompt("approval")),
    ];
    expect(wholesale(rows)).toEqual({
      value: 0.75,
      unit: "share",
      sessions: 2,
      unchallenged: 1,
      with_unlabeled: 0,
    });
  });

  it("is not unchallenged with a pushback or a repair, however the session ends", () => {
    const rows = [
      ...cc("a", prompt("task"), edit(10), prompt("approval")),
      ...cc("b", prompt("task"), edit(10), prompt("pushback"), prompt("approval")),
      ...cc("c", prompt("task"), edit(10), prompt("repair"), prompt("approval")),
    ];
    expect(wholesale(rows)).toMatchObject({ unchallenged: 1, sessions: 3 });
    expect(wholesale(rows)).toHaveProperty("value", 1 / 3);
  });

  it("counts a check that followed an edit, passed or failed, but not one before any edit", () => {
    const rows = [
      // A check before the edit verified nothing the AI wrote.
      ...cc("a", prompt("task"), testPass, edit(10), prompt("approval")),
      ...cc("b", prompt("task"), edit(10), testFail, prompt("approval")),
    ];
    expect(wholesale(rows)).toMatchObject({ sessions: 2, unchallenged: 1, value: 0.5 });
  });

  it("is not unchallenged when a prompt after an edit asked for verification, but is when it came before", () => {
    const asks = { requests_verification: true };
    const rows = [
      ...cc("a", prompt("task", asks), edit(10), prompt("approval")),
      ...cc("b", prompt("task"), edit(10), prompt("direction", asks), prompt("approval")),
    ];
    expect(wholesale(rows)).toMatchObject({ sessions: 2, unchallenged: 1, value: 0.5 });
  });

  it("needs the session to end in approval or silence", () => {
    const rows = [
      // The last prompt came after the last edit and is not an approval.
      ...cc("a", prompt("task"), edit(10), prompt("direction")),
      // No prompt after the last edit.
      ...cc("b", prompt("task"), prompt("direction"), edit(10)),
      // The last prompt is an approval.
      ...cc("c", prompt("task"), edit(10), prompt("direction"), prompt("approval")),
    ];
    expect(wholesale(rows)).toMatchObject({ sessions: 3, unchallenged: 2, value: 2 / 3 });
  });

  it("leaves out sessions with no edit or from another tool", () => {
    const rows = [
      ...cc("a", prompt("task"), edit(10), prompt("approval")),
      ...cc("no-edit", prompt("task"), prompt("approval")),
      ...session("cursor", "2026-10-13", "cursor", prompt("task"), edit(50), prompt("approval")),
    ];
    expect(wholesale(rows)).toEqual({
      value: 1,
      unit: "share",
      sessions: 1,
      unchallenged: 1,
      with_unlabeled: 0,
    });
  });

  it("counts an unlabeled prompt as no challenge, so the share is an upper bound, and reports the sessions that had one", () => {
    const rows = [
      ...cc("a", prompt("task"), edit(10), prompt("approval")),
      ...cc("checked", prompt("task"), edit(10), testPass, unlabeled),
      ...cc("pushed", prompt("pushback"), edit(30), unlabeled),
      ...cc("unknown", prompt("task"), edit(10), unlabeled),
      ...cc("silent", edit(10)),
    ];
    expect(wholesale(rows)).toEqual({
      value: 3 / 7,
      unit: "share",
      sessions: 5,
      unchallenged: 3,
      with_unlabeled: 3,
    });
  });

  it("leaves a session with prompts but no gated label out, so it is not read as unchallenged, and keeps a silent one in", () => {
    const rows = [
      ...Array.from({ length: 9 }, (_, i) => cc(`u${i}`, unlabeled, edit(10))).flat(),
      ...cc("checked", prompt("task"), edit(10), testPass, prompt("approval")),
    ];
    expect(wholesale(rows)).toMatchObject({ value: 0, sessions: 1, unchallenged: 0 });
    expect(wholesale([...rows, ...cc("silent", edit(10))])).toMatchObject({
      value: 0.5,
      sessions: 2,
      unchallenged: 1,
    });
  });

  it("leaves a session with no counted line out of the value and the counts alike", () => {
    const rows = [
      ...cc("a", prompt("task"), edit(10), prompt("approval")),
      ...cc("b", prompt("task"), edit("n/a"), prompt("pushback")),
      ...cc("c", prompt("task"), edit(-3), prompt("pushback")),
      // Past what a number holds, so it would turn the share into NaN.
      ...cc("d", prompt("task"), edit(`1${"0".repeat(400)}`), prompt("pushback")),
      ...cc(
        "e",
        prompt("task"),
        ["tool_use_completed", { tool_intent: "edit" }],
        prompt("pushback"),
      ),
      ...cc("f", prompt("task"), edit("n/a"), edit(10), edit(10), prompt("pushback")),
      // A real zero is a count: the session stays in, weighing nothing.
      ...cc("g", prompt("task"), edit(0), prompt("approval")),
    ];
    expect(wholesale(rows)).toEqual({
      value: 1 / 3,
      unit: "share",
      sessions: 3,
      unchallenged: 2,
      with_unlabeled: 0,
    });
  });

  it("is insufficient_data with labels but no qualifying session, or no counted line, never zero", () => {
    const labelsOnly = cc("a", prompt("task"), prompt("approval"));
    expect(wholesale(labelsOnly)).toEqual({ reason: "insufficient_data" });
    const noLines = cc(
      "a",
      prompt("task"),
      ["tool_use_completed", { tool_intent: "edit" }],
      prompt("approval"),
    );
    expect(wholesale(noLines)).toEqual({ reason: "insufficient_data" });
  });

  it("names needs_classifier_gate when no prompt carries a gated label", () => {
    const rows = cc("a", unlabeled, edit(10));
    expect(wholesale(rows)).toEqual({ reason: "needs_classifier_gate" });
  });

  it("reads a session on the day it ended and draws a weekly trend, oldest first", () => {
    const rows = [
      ...session("old", "2026-09-01", "claude_code", prompt("task"), edit(10), prompt("approval")),
      ...session("w1", "2026-10-06", "claude_code", prompt("task"), edit(10), prompt("approval")),
      ...session(
        "w2",
        "2026-10-13",
        "claude_code",
        prompt("task"),
        edit(10),
        testPass,
        prompt("approval"),
      ),
    ];
    // "old" ended 48 days back: outside the window, so two sessions and two weeks remain.
    expect(wholesale(rows)).toEqual({
      value: 0.5,
      unit: "share",
      sessions: 2,
      unchallenged: 1,
      with_unlabeled: 0,
      trend: [1, 0],
    });
  });

  it("treats an interrupted session as challenged", () => {
    const interrupt: Step = ["tool_use_failed", { tool_intent: "shell", is_interrupt: true }];
    const odd: Step = ["tool_use_completed", { tool_intent: "shell", is_interrupt: true }];
    const rows = [
      ...cc("a", prompt("task"), edit(10), odd, prompt("approval")),
      ...cc("b", prompt("task"), edit(10), interrupt, prompt("approval")),
    ];
    expect(wholesale(rows)).toMatchObject({ sessions: 2, unchallenged: 1, value: 0.5 });
  });
});
