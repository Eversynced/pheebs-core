import { describe, expect, it } from "vitest";
import { repairAttribution } from "../src/repair-attribution.js";

const TODAY = new Date("2026-10-19T12:00:00Z");
const options = { days: 30, today: TODAY, gatedClassifiers: new Set(["cb-test"]) };

type Fields = Record<string, unknown>;
type Step = [string, Fields?];

function session(id: string, day: string, ...steps: Step[]): Fields[] {
  return steps.map(([event, fields], i) => ({
    timestamp: `${day}T08:${String(i).padStart(2, "0")}:00.000Z`,
    event,
    ai_tool: "claude_code",
    session_id: id,
    ...fields,
  }));
}
const run = (id: string, ...steps: Step[]) => session(id, "2026-10-13", ...steps);

const prompt = (intent: string, scope?: string, version = "cb-test"): Step => [
  "prompt_submitted",
  { prompt_intent: intent, classifier_version: version, ...(scope && { task_scope: scope }) },
];
const many = (n: number, step: Step): Step[] => Array.from({ length: n }, () => step);
const usage = (model: string): Step => [
  "session_token_usage",
  { model, input_tokens: 10, output_tokens: 5, usage_source: "transcript" },
];

// An ungated version carries no label.
const unlabeled: Step = prompt("task", "bounded", "cb-other");

const attr = (rows: unknown[]) => repairAttribution(rows, options);

const heavy = (model: string, scope = "bounded"): Step[] => [
  prompt("task", scope),
  prompt("repair", scope),
  prompt("repair", scope),
  prompt("approval"),
  usage(model),
];

describe("repairAttribution", () => {
  it("reads a repair-heavy session with little context on a model that was enough as context", () => {
    expect(attr(run("a", ...heavy("claude-sonnet-5-5")))).toEqual({
      sessions: 1,
      split: { context: 1, model: 0, task_difficulty: 0 },
      unread: 0,
      with_unlabeled: 0,
    });
    expect(attr(run("a", ...heavy("claude-fable-5-2")))).toMatchObject({
      split: { context: 1, model: 0, task_difficulty: 0 },
    });
  });

  it("gives a repair-heavy session with little context on a model below the work no reading", () => {
    expect(attr(run("a", ...heavy("claude-haiku-5-5")))).toEqual({
      sessions: 1,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 1,
      with_unlabeled: 0,
    });
  });

  it("reads normal context on a model below the work as the model, before the scope", () => {
    const steps = [
      prompt("task", "open_ended"),
      prompt("repair", "open_ended"),
      prompt("repair", "open_ended"),
      prompt("context"),
      prompt("direction"),
      usage("claude-haiku-5-5"),
    ];
    expect(attr(run("a", ...steps))).toEqual({
      sessions: 1,
      split: { context: 0, model: 1, task_difficulty: 0 },
      unread: 0,
      with_unlabeled: 0,
    });
  });

  it("reads normal context, a model that was enough and mostly open-ended work as difficulty", () => {
    const steps = (open: number) => [
      ...many(open, prompt("task", "open_ended")),
      ...many(4 - open, prompt("task", "bounded")),
      prompt("repair", "bounded"),
      prompt("repair", "bounded"),
      prompt("context"),
      prompt("direction"),
      usage("claude-fable-5-2"),
    ];
    const split = (open: number) => attr(run("a", ...steps(open)));
    expect(split(1)).toEqual({
      sessions: 1,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 1,
      with_unlabeled: 0,
    });
    expect(split(4)).toMatchObject({ split: { task_difficulty: 1 } });
  });

  it("takes open-ended at exactly half of the scoped task and repair prompts", () => {
    const steps = [
      prompt("task", "open_ended"),
      prompt("task", "open_ended"),
      prompt("repair", "bounded"),
      prompt("repair", "bounded"),
      prompt("context"),
      prompt("direction"),
      usage("claude-fable-5-2"),
    ];
    expect(attr(run("a", ...steps))).toMatchObject({ split: { task_difficulty: 1 } });
    steps.splice(2, 0, prompt("task", "bounded"));
    expect(attr(run("a", ...steps))).toMatchObject({ split: { task_difficulty: 0 } });
  });

  it("calls little context anything under 15% of the labeled prompts", () => {
    const withContext = (n: number) => [
      ...many(5, prompt("repair", "bounded")),
      ...many(15 - n, prompt("task", "bounded")),
      ...many(n, prompt("context")),
      usage("claude-sonnet-5-5"),
    ];
    expect(attr(run("a", ...withContext(2)))).toMatchObject({ split: { context: 1 } });
    expect(attr(run("a", ...withContext(3)))).toMatchObject({ split: { context: 0 } });
  });

  it("calls a session repair-heavy at two repairs and a quarter of its prompts", () => {
    const repairs = (n: number, total: number) => [
      ...many(n, prompt("repair", "bounded")),
      ...many(total - n, prompt("task", "bounded")),
      usage("claude-sonnet-5-5"),
    ];
    const heavyCount = (n: number, total: number) => {
      const out = attr(run("a", ...repairs(n, total)));
      return "sessions" in out ? out.sessions : 0;
    };
    expect(heavyCount(2, 8)).toBe(1);
    expect(heavyCount(2, 9)).toBe(0);
    expect(heavyCount(1, 2)).toBe(0);
  });

  it("counts an unlabeled prompt as not a repair, so a session is heavy only if it passes the bar without it", () => {
    const rows = [
      ...run("sure", ...heavy("claude-sonnet-5-5")),
      // 2 repairs and 18 unlabeled prompts: the share is at most 100% and at least 10%.
      ...run(
        "maybe",
        ...many(2, prompt("repair", "bounded")),
        ...many(18, unlabeled),
        usage("claude-sonnet-5-5"),
      ),
    ];
    expect(attr(rows)).toMatchObject({ sessions: 1, with_unlabeled: 1 });
  });

  it("counts in with_unlabeled only the left-out sessions that would cross the bar if their unlabeled prompts were repairs", () => {
    const rows = [
      ...run("sure", ...heavy("claude-sonnet-5-5"), unlabeled),
      // One repair and one unlabeled prompt in eight: two repairs would be 25%.
      ...run(
        "maybe",
        prompt("repair", "bounded"),
        unlabeled,
        ...many(6, prompt("task", "bounded")),
        usage("claude-sonnet-5-5"),
      ),
      // The same prompts but too many labeled ones for two repairs to reach a quarter.
      ...run(
        "no",
        prompt("repair", "bounded"),
        unlabeled,
        ...many(7, prompt("task", "bounded")),
        usage("claude-sonnet-5-5"),
      ),
      // Clean and not heavy.
      ...run("clean", prompt("task", "bounded"), usage("claude-sonnet-5-5")),
    ];
    expect(attr(rows)).toMatchObject({ sessions: 1, with_unlabeled: 1 });
  });

  it("counts a repair-heavy session with no model verdict but gives it no reading", () => {
    const noUsage = heavy("claude-sonnet-5-5").slice(0, -1);
    const offTable = heavy("some-other-model");
    const rows = [...run("a", ...noUsage), ...run("b", ...offTable)];
    expect(attr(rows)).toEqual({
      sessions: 2,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 2,
      with_unlabeled: 0,
    });
  });

  it("gives no reading to a session with a prompt no gated classifier labeled", () => {
    const rows = run("a", ...heavy("claude-sonnet-5-5"), prompt("task", "bounded", "cb-other"));
    expect(attr(rows)).toEqual({
      sessions: 1,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 1,
      with_unlabeled: 0,
    });
  });

  it("gives no reading to a session with a task prompt nobody sized", () => {
    const rows = run("a", ...heavy("claude-sonnet-5-5"), prompt("task"));
    expect(attr(rows)).toEqual({
      sessions: 1,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 1,
      with_unlabeled: 0,
    });
  });

  it("sums the readings across sessions", () => {
    const rows = [
      ...run("a", ...heavy("claude-sonnet-5-5")),
      ...run("b", ...heavy("claude-sonnet-5-5")),
      ...run("c", ...heavy("claude-haiku-5-5")),
      ...run("d", prompt("task", "bounded"), usage("claude-sonnet-5-5")),
    ];
    expect(attr(rows)).toEqual({
      sessions: 3,
      split: { context: 2, model: 0, task_difficulty: 0 },
      unread: 1,
      with_unlabeled: 0,
    });
  });

  it("names why it is absent, never a zero", () => {
    expect(attr(run("a", prompt("repair", "bounded", "cb-other")))).toEqual({
      reason: "needs_classifier_gate",
    });
    expect(attr([])).toEqual({ reason: "needs_classifier_gate" });
    expect(attr(run("a", prompt("task", "bounded"), usage("claude-sonnet-5-5")))).toEqual({
      reason: "insufficient_data",
    });
  });

  it("says no_usage when repair-heavy sessions exist but none has a usage row, since no verdict is possible", () => {
    const noUsage = heavy("claude-sonnet-5-5").slice(0, -1);
    expect(attr(run("a", ...noUsage))).toEqual({ reason: "no_usage" });
    expect(attr(run("a", ...noUsage, usage("  ")))).toEqual({ reason: "no_usage" });
    const rows = [
      ...run("a", ...noUsage),
      ...run("b", prompt("task", "bounded"), usage("claude-sonnet-5-5")),
    ];
    expect(attr(rows)).toEqual({ reason: "no_usage" });
    const withUsage = run("b", ...heavy("claude-sonnet-5-5"));
    expect(attr([...withUsage, ...run("c", ...noUsage)])).toMatchObject({ sessions: 2, unread: 1 });
    expect(attr(run("a", ...heavy("some-other-model")))).toMatchObject({ sessions: 1, unread: 1 });
  });

  it("dates a session by its last event and reads it whole", () => {
    const early = (id: string, last: string) => [
      ...session(id, "2026-09-10", ...heavy("claude-sonnet-5-5")),
      ...session(id, last, ["tool_use_completed", { tool_intent: "read" }]),
    ];
    expect(attr(early("in", "2026-09-20"))).toMatchObject({ sessions: 1 });
    expect(attr(early("out", "2026-09-18"))).toEqual({ reason: "needs_classifier_gate" });
  });

  it("skips rows of the wrong shape", () => {
    const rows = [
      null,
      7,
      "x",
      [],
      { event: "prompt_submitted" },
      ...run("a", ...heavy("claude-sonnet-5-5")),
    ];
    expect(attr(rows)).toMatchObject({ sessions: 1 });
  });
});
