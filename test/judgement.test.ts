import { describe, expect, it } from "vitest";
import { labelSignals } from "../src/judgement.js";

const TODAY = new Date("2026-10-19T12:00:00Z");
const GATED = new Set(["cb-test"]);
const options = { days: 30, today: TODAY, gatedClassifiers: GATED };

type Fields = Record<string, unknown>;
type Step = [string, Fields?];

// One session in order, an hour apart, each step an event and its fields.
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

const prompt = (intent: string): Step => [
  "prompt_submitted",
  { prompt_intent: intent, classifier_version: "cb-test" },
];
// An ungated version counts as no label.
const unlabeled: Step = [
  "prompt_submitted",
  { prompt_intent: "task", classifier_version: "other" },
];
const edit: Step = ["tool_use_completed", { tool_intent: "edit", lines_changed: 5 }];
const testPass: Step = ["tool_use_completed", { tool_intent: "test_run" }];
const testFail: Step = ["tool_use_failed", { tool_intent: "test_run" }];

describe("labelSignals", () => {
  it("pushback_rate counts an unlabeled prompt as no pushback in a partly labeled session, so it is a lower bound, and reports the sessions that had one", () => {
    const rows = [
      ...cc("a", prompt("task"), edit, prompt("pushback")),
      ...cc("b", prompt("task"), edit, prompt("approval")),
      ...cc("c", prompt("task"), unlabeled),
    ];
    expect(labelSignals(rows, options).pushback_rate).toEqual({
      value: 1 / 3,
      unit: "share",
      sessions: 3,
      with_pushback: 1,
      with_unlabeled: 1,
    });
  });

  it("pushback_rate leaves a session with no gated label out, so it is not read as a no", () => {
    const rows = [
      ...cc("a", unlabeled),
      ...cc("b", unlabeled),
      ...cc("c", unlabeled),
      ...cc("d", unlabeled),
      ...cc("e", unlabeled),
      ...cc("f", unlabeled),
      ...cc("g", prompt("task"), edit, prompt("pushback")),
      ...cc("h", prompt("task"), edit, prompt("pushback")),
      ...cc("i", prompt("task"), edit, prompt("approval")),
    ];
    expect(labelSignals(rows, options).pushback_rate).toEqual({
      value: 2 / 3,
      unit: "share",
      sessions: 3,
      with_pushback: 2,
      with_unlabeled: 0,
    });
  });

  it("pushback_rate leaves out a session with no prompt at all, which has nothing to push back on", () => {
    const rows = [...cc("a", prompt("pushback")), ...cc("b", edit, testPass)];
    expect(labelSignals(rows, options).pushback_rate).toMatchObject({
      value: 1,
      sessions: 1,
      with_unlabeled: 0,
    });
  });

  it("refinement_to_repair counts direction and pushback after a passed check over repairs, and keeps a session's labeled prompts when another is unlabeled", () => {
    const rows = [
      // 1 refinement, 1 repair
      ...cc("a", prompt("task"), edit, testPass, prompt("direction"), prompt("repair")),
      // A pushback with no passed check before it is not a refinement.
      ...cc("b", prompt("task"), edit, prompt("pushback")),
      // 2 refinements, 1 repair
      ...cc(
        "c",
        prompt("task"),
        edit,
        testPass,
        prompt("pushback"),
        prompt("direction"),
        prompt("repair"),
      ),
      // Not fully labeled, but its labeled direction still counts: 1 refinement.
      ...cc("d", prompt("task"), edit, testPass, prompt("direction"), unlabeled),
    ];
    expect(labelSignals(rows, options).refinement_to_repair).toMatchObject({
      value: 2,
      unit: "ratio",
    });
  });

  it("refinement_to_repair is insufficient_data with no repair, never infinite", () => {
    const rows = cc("a", prompt("task"), edit, testPass, prompt("direction"));
    expect(labelSignals(rows, options).refinement_to_repair).toEqual({
      reason: "insufficient_data",
    });
  });

  it("reads a session on the day it ended, whole, and leaves out one that ended before the window", () => {
    const rows = [
      // Began before the window, ended inside it: counted, with its early pushback.
      ...session("a", "2026-09-18", "claude_code", prompt("task"), edit),
      ...session("a", "2026-10-15", "claude_code", prompt("pushback")),
      // Ended 31 days back: out.
      ...session("b", "2026-09-18", "claude_code", prompt("task"), edit, prompt("approval")),
    ];
    expect(labelSignals(rows, options).pushback_rate).toMatchObject({ value: 1, unit: "share" });
  });

  it("draws a weekly trend from two weeks with a value, oldest first", () => {
    const rows = [
      ...session("a", "2026-10-06", "claude_code", prompt("task"), prompt("pushback")),
      ...session("b", "2026-10-13", "claude_code", prompt("task"), prompt("approval")),
      ...session("c", "2026-10-13", "claude_code", prompt("task"), prompt("approval")),
    ];
    expect(labelSignals(rows, options).pushback_rate).toMatchObject({
      value: 1 / 3,
      unit: "share",
      trend: [1, 0],
    });
  });

  it("names needs_classifier_gate for every signal when no prompt carries a gated label, and counts a label once its version is gated", () => {
    const rows = cc("a", unlabeled, edit, unlabeled);
    expect(labelSignals(rows, options)).toEqual({
      pushback_rate: { reason: "needs_classifier_gate" },
      refinement_to_repair: { reason: "needs_classifier_gate" },
      wholesale_accept: { reason: "needs_classifier_gate" },
    });
    expect(
      labelSignals(rows, { ...options, gatedClassifiers: new Set(["other"]) }).pushback_rate,
    ).toMatchObject({ value: 0, unit: "share" });
  });

  it("counts a prompt with a gated version but no prompt_intent as unlabeled", () => {
    const noIntent: Step = ["prompt_submitted", { classifier_version: "cb-test" }];
    expect(labelSignals(cc("a", noIntent), options)).toEqual({
      pushback_rate: { reason: "needs_classifier_gate" },
      refinement_to_repair: { reason: "needs_classifier_gate" },
      wholesale_accept: { reason: "needs_classifier_gate" },
    });
    const rows = [...cc("a", prompt("task"), noIntent), ...cc("b", prompt("pushback"))];
    expect(labelSignals(rows, options).pushback_rate).toMatchObject({
      value: 0.5,
      sessions: 2,
      with_unlabeled: 1,
    });
  });

  it("keeps an unclassified prompt as a label, so its session stays in the denominator", () => {
    const rows = cc("a", prompt("unclassified"));
    expect(labelSignals(rows, options).pushback_rate).toMatchObject({ value: 0, unit: "share" });
  });

  it("clears a passed check on a later failing check, so a pushback after it is not a refinement", () => {
    const rows = cc(
      "a",
      prompt("task"),
      edit,
      testPass,
      testFail,
      prompt("pushback"),
      prompt("repair"),
    );
    expect(labelSignals(rows, options).refinement_to_repair).toMatchObject({
      value: 0,
      unit: "ratio",
    });
  });

  it("clears a passed check on an edit after the last pass, and a new pass restores it", () => {
    const stale = cc(
      "a",
      prompt("task"),
      edit,
      testPass,
      edit,
      prompt("direction"),
      prompt("repair"),
    );
    expect(labelSignals(stale, options).refinement_to_repair).toMatchObject({
      value: 0,
      unit: "ratio",
    });
    const again = cc(
      "a",
      prompt("task"),
      edit,
      testPass,
      edit,
      testPass,
      prompt("direction"),
      prompt("repair"),
    );
    expect(labelSignals(again, options).refinement_to_repair).toMatchObject({
      value: 1,
      unit: "ratio",
    });
  });

  it("counts a session with a gated pushback once, and one with an unlabeled prompt in both counts", () => {
    const rows = [
      ...cc("a", prompt("task"), edit, prompt("pushback"), unlabeled),
      ...cc("b", prompt("task"), edit, prompt("approval")),
      ...cc("c", prompt("task"), edit, unlabeled),
    ];
    expect(labelSignals(rows, options).pushback_rate).toEqual({
      value: 1 / 3,
      unit: "share",
      sessions: 3,
      with_pushback: 1,
      with_unlabeled: 2,
    });
  });

  it("carries the counts behind each value, so one session does not read as a rate", () => {
    const pushbacks = [
      ...cc("a", prompt("task"), edit, prompt("pushback")),
      ...cc("b", prompt("task"), edit, prompt("approval")),
      ...cc("c", prompt("task"), unlabeled),
      ...cc("d", prompt("pushback"), unlabeled),
    ];
    expect(labelSignals(pushbacks, options).pushback_rate).toEqual({
      value: 0.5,
      unit: "share",
      sessions: 4,
      with_pushback: 2,
      with_unlabeled: 2,
    });
    const refinements = [
      ...cc("a", prompt("task"), edit, testPass, prompt("direction"), prompt("repair")),
      ...cc("b", prompt("task"), edit, testPass, prompt("pushback"), prompt("direction")),
    ];
    expect(labelSignals(refinements, options).refinement_to_repair).toEqual({
      value: 3,
      unit: "ratio",
      repairs: 1,
      refinements: 3,
    });
  });

  it("keeps a passed check through a read or a failed tool that is not a check", () => {
    const read: Step = ["tool_use_completed", { tool_intent: "read" }];
    const failedRead: Step = ["tool_use_failed", { tool_intent: "read" }];
    const rows = cc(
      "a",
      prompt("task"),
      edit,
      testPass,
      read,
      failedRead,
      prompt("direction"),
      prompt("repair"),
    );
    expect(labelSignals(rows, options).refinement_to_repair).toMatchObject({ value: 1 });
  });

  it("keeps a passed check through a failed edit, which changed nothing", () => {
    const failedEdit: Step = ["tool_use_failed", { tool_intent: "edit" }];
    const rows = cc(
      "a",
      prompt("task"),
      edit,
      testPass,
      failedEdit,
      prompt("direction"),
      prompt("repair"),
    );
    expect(labelSignals(rows, options).refinement_to_repair).toMatchObject({ value: 1 });
  });

  it("does not count an interrupt as a pushback, with or without an unlabeled prompt", () => {
    const interrupt: Step = ["tool_use_failed", { tool_intent: "shell", is_interrupt: true }];
    const rows = [
      ...cc("a", prompt("task"), edit, prompt("approval")),
      ...cc("b", prompt("task"), edit, interrupt, prompt("approval")),
      ...cc("c", prompt("task"), edit, interrupt, unlabeled),
      ...cc("d", prompt("task"), unlabeled),
    ];
    expect(labelSignals(rows, options).pushback_rate).toMatchObject({
      value: 0,
      sessions: 4,
      with_pushback: 0,
      with_unlabeled: 2,
    });
  });
});
