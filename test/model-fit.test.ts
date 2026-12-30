import { describe, expect, it } from "vitest";
import { modelClass, modelFit } from "../src/model-fit.js";

const TODAY = new Date("2026-10-19T12:00:00Z");
const options = { days: 30, today: TODAY, gatedClassifiers: new Set(["cb-test"]) };

type Fields = Record<string, unknown>;
type Step = [string, Fields?];

function session(id: string, day: string, ...steps: Step[]): Fields[] {
  return steps.map(([event, fields], i) => ({
    timestamp: `${day}T${String(8 + i).padStart(2, "0")}:00:00.000Z`,
    event,
    ai_tool: "claude_code",
    session_id: id,
    ...fields,
  }));
}
const run = (id: string, ...steps: Step[]) => session(id, "2026-10-13", ...steps);

const task = (scope?: string, intent = "task"): Step => [
  "prompt_submitted",
  { prompt_intent: intent, classifier_version: "cb-test", ...(scope && { task_scope: scope }) },
];
const usage = (model: string, fromSubagent = false): Step => [
  "session_token_usage",
  {
    model,
    from_subagent: fromSubagent,
    input_tokens: 10,
    output_tokens: 5,
    usage_source: "transcript",
  },
];

const fitOf = (rows: unknown[]) => modelFit(rows, options);

describe("modelClass", () => {
  it("maps the old and the new model of each class to that class", () => {
    expect(
      [
        "claude-fable-5-1",
        "claude-fable-5-2",
        "claude-opus-5",
        "claude-opus-5-5",
        "claude-sonnet-5",
        "claude-sonnet-5-5",
        "claude-haiku-4-5",
        "claude-haiku-5-5",
      ].map(modelClass),
    ).toEqual(["frontier", "frontier", "large", "large", "medium", "medium", "small", "small"]);
  });

  it("reads one model's spellings as one model", () => {
    expect(modelClass("claude-opus-5-5[1m]")).toBe("large");
    expect(modelClass("claude-haiku-4-5-20251001")).toBe("small");
    expect(modelClass("claude-sonnet-5-5-20260101[1m]")).toBe("medium");
  });

  it("classes a Claude model the table does not list by its family", () => {
    expect(
      [
        "claude-fable-9",
        "claude-opus-9",
        "claude-sonnet-9",
        "claude-haiku-9",
        "claude-opus",
        "claude-opus-9-20270101[1m]",
      ].map(modelClass),
    ).toEqual(["frontier", "large", "medium", "small", "large", "large"]);
    expect(modelClass("claude-sonnet-5-6")).toBe("medium");
    expect(modelClass("claude-opus-5-6")).toBe("large");
  });

  it("gives no class to a model outside the table and the Claude families", () => {
    expect(modelClass("gpt-5-codex")).toBeUndefined();
    expect(modelClass("claude-nova-1")).toBeUndefined();
    expect(modelClass("claude-opusplan")).toBeUndefined();
    expect(modelClass("claude-4-opus")).toBeUndefined();
    expect(modelClass("us.anthropic.claude-opus-9")).toBeUndefined();
    expect(modelClass("default")).toBeUndefined();
    expect(modelClass("")).toBeUndefined();
  });
});

describe("modelFit", () => {
  it("is the share of judged sessions whose model matched the work, with the split beside it", () => {
    const rows = [
      ...run("fit", task("bounded"), usage("claude-sonnet-5-5")),
      ...run("over", task("mechanical"), usage("claude-opus-5-5")),
      ...run("under", task("open_ended"), usage("claude-opus-5-5")),
      ...run("fit2", task("cross_cutting"), usage("claude-opus-5")),
    ];
    expect(fitOf(rows)).toEqual({
      value: 0.5,
      unit: "share",
      sessions: 4,
      split: { fit: 2, over_provisioned: 1, under_powered: 1 },
      undecided: 0,
      unsized: 0,
    });
  });

  it("sizes a session by its largest task or repair scope, and ignores the scope of other prompts", () => {
    const rows = [
      ...run("a", task("bounded"), task("cross_cutting", "repair"), usage("claude-sonnet-5")),
      // A direction's scope is not the work's size.
      ...run("b", task("bounded"), task("open_ended", "direction"), usage("claude-sonnet-5")),
    ];
    expect(fitOf(rows)).toMatchObject({ split: { fit: 1, under_powered: 1, over_provisioned: 0 } });
  });

  it("needs no scope on a prompt that is not a task or a repair, unclassified included", () => {
    const rows = run(
      "a",
      task("bounded"),
      task(undefined, "approval"),
      task(undefined, "unclassified"),
      usage("claude-sonnet-5"),
    );
    expect(fitOf(rows)).toMatchObject({ sessions: 1, split: { fit: 1 } });
  });

  it("is over-provisioned when any model ran above the work, and under-powered only when all ran below", () => {
    const rows = [
      ...run("mixed-high", task("bounded"), usage("claude-sonnet-5"), usage("claude-opus-5")),
      ...run("mixed-low", task("bounded"), usage("claude-haiku-4-5"), usage("claude-sonnet-5")),
      ...run("all-low", task("bounded"), usage("claude-haiku-4-5"), usage("claude-haiku-5-5")),
    ];
    expect(fitOf(rows)).toMatchObject({
      sessions: 3,
      split: { fit: 1, over_provisioned: 1, under_powered: 1 },
    });
  });

  it("counts a subagent's model and one model under two spellings once", () => {
    const rows = [
      ...run("sub", task("bounded"), usage("claude-sonnet-5-5"), usage("claude-opus-5-5", true)),
      ...run("spell", task("bounded"), usage("claude-sonnet-5-5"), usage("claude-sonnet-5-5[1m]")),
    ];
    expect(fitOf(rows)).toMatchObject({ split: { fit: 1, over_provisioned: 1, under_powered: 0 } });
  });

  it("judges a session on an unlisted Claude model by its family, and not one of an unknown family", () => {
    const rows = [
      ...run("family", task("cross_cutting"), usage("claude-opus-9")),
      ...run("unknown", task("cross_cutting"), usage("claude-nova-1")),
    ];
    expect(fitOf(rows)).toMatchObject({ sessions: 1, split: { fit: 1 }, undecided: 1 });
  });

  it("leaves a session with no usage, no sized prompt or a model with no class undecided, never a miss", () => {
    const rows = [
      ...run("ok", task("bounded"), usage("claude-sonnet-5-5")),
      ...run("no-usage", task("bounded")),
      ...run("no-size", task(undefined, "approval"), usage("claude-sonnet-5-5")),
      // Usage with no prompt under the session id is not a session to size.
      ...run("no-prompt", usage("claude-sonnet-5-5")),
      ...run("off-table", task("bounded"), usage("claude-sonnet-5-5"), usage("grok-4.7")),
      ...run("off-table-2", task("bounded"), usage("default")),
    ];
    expect(fitOf(rows)).toEqual({
      value: 1,
      unit: "share",
      sessions: 1,
      split: { fit: 1, over_provisioned: 0, under_powered: 0 },
      undecided: 4,
      unsized: 1,
    });
  });

  it("leaves out a session with a prompt that has no scope or no gated label, rather than judging half of it", () => {
    const rows = [
      ...run("ok", task("bounded"), usage("claude-sonnet-5-5")),
      ...run("no-scope", task("bounded"), task(undefined), usage("claude-sonnet-5-5")),
      ...run(
        "ungated",
        task("bounded"),
        [
          "prompt_submitted",
          { prompt_intent: "task", classifier_version: "other", task_scope: "bounded" },
        ],
        usage("claude-sonnet-5-5"),
      ),
      ...run(
        "no-intent",
        task("bounded"),
        ["prompt_submitted", { classifier_version: "cb-test", task_scope: "bounded" }],
        usage("claude-sonnet-5-5"),
      ),
    ];
    expect(fitOf(rows)).toMatchObject({ sessions: 1, undecided: 0, unsized: 3 });
  });

  it("counts the sessions it leaves out, so the rows add up to every session in the window", () => {
    const rows = [
      ...run("ok", task("bounded"), usage("claude-sonnet-5-5")),
      ...run("half-a", task("bounded"), task(undefined), usage("claude-sonnet-5-5")),
      ...run("half-b", task("bounded"), task(undefined), usage("claude-sonnet-5-5")),
    ];
    const fit = fitOf(rows);
    expect(fit).toMatchObject({ sessions: 1, undecided: 0, unsized: 2 });
    if (!("split" in fit)) throw new Error("expected a fit");
    const { fit: f, over_provisioned: o, under_powered: u } = fit.split;
    expect(f + o + u + fit.undecided + fit.unsized).toBe(3);
  });

  it("names why it is absent, never a zero", () => {
    const noLabels = run(
      "a",
      [
        "prompt_submitted",
        { prompt_intent: "task", classifier_version: "other", task_scope: "bounded" },
      ],
      usage("claude-sonnet-5-5"),
    );
    expect(fitOf(noLabels)).toEqual({ reason: "needs_classifier_gate" });
    expect(fitOf([])).toEqual({ reason: "needs_classifier_gate" });

    const nothingJudged = run("b", task("bounded"), usage("grok-4.7"));
    expect(fitOf(nothingJudged)).toEqual({ reason: "insufficient_data" });
  });

  it("says no_usage, not insufficient_data, when no session in the window has a usage row", () => {
    const noUsage = [
      ...run("a", task("bounded")),
      ...run("b", task("cross_cutting"), task("bounded", "repair")),
    ];
    expect(fitOf(noUsage)).toEqual({ reason: "no_usage" });
    expect(fitOf(run("c", task("bounded"), usage("  ")))).toEqual({ reason: "no_usage" });
  });

  it("keeps no_usage for a window with no usage at all, and not for one where usage exists", () => {
    const unsized = [
      ...run("a", task("bounded")),
      ...run("b", task(undefined), usage("claude-sonnet-5-5")),
    ];
    expect(fitOf(unsized)).toEqual({ reason: "insufficient_data" });
    expect(fitOf(run("c", task("bounded"), usage("grok-4.7")))).toEqual({
      reason: "insufficient_data",
    });
    expect(
      fitOf([
        ...run("d", task("bounded")),
        ...run("e", task("bounded"), usage("claude-sonnet-5-5")),
      ]),
    ).toMatchObject({ sessions: 1, undecided: 1 });
  });

  it("dates a session by its first event, so late usage does not move it, and trends by week", () => {
    const dated = (id: string, first: string, ...later: [string, Step][]): Fields[] => [
      ...session(id, first, task("bounded")),
      ...later.map(([day, step]) => ({
        timestamp: `${day}T20:00:00.000Z`,
        event: step[0],
        ai_tool: "claude_code",
        session_id: id,
        ...step[1],
      })),
    ];
    const rows = [
      ...session("w1", "2026-10-05", task("bounded"), usage("claude-sonnet-5-5")),
      ...session("w2", "2026-10-12", task("bounded"), usage("claude-opus-5-5")),
      // Its first event is the first day of the window and its usage is written weeks later.
      ...dated("edge", "2026-09-19", ["2026-10-10", usage("claude-sonnet-5-5")]),
      // One day before the window, though its usage is inside it.
      ...dated("before", "2026-09-18", ["2026-10-10", usage("claude-sonnet-5-5")]),
    ];
    expect(fitOf(rows)).toEqual({
      value: 2 / 3,
      unit: "share",
      sessions: 3,
      split: { fit: 2, over_provisioned: 1, under_powered: 0 },
      undecided: 0,
      unsized: 0,
      trend: [1, 1, 0],
    });
  });
});
