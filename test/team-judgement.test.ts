import { describe, expect, it } from "vitest";
import { repairAttribution } from "../src/repair-attribution.js";
import { buildLocalReport } from "../src/report.js";
import { teamSince } from "../src/team.js";
import { teamJudgement } from "../src/team-judgement.js";

const TODAY = new Date("2026-10-19T12:00:00Z");
const GATED = new Set(["cb-test"]);
const base = { days: 30, today: TODAY, since: teamSince(30, TODAY), gatedClassifiers: GATED };
const KEYS = [
  "verification_coverage",
  "pushback_rate",
  "refinement_to_repair",
  "wholesale_accept",
  "model_fit",
] as const;

type Fields = Record<string, unknown>;
type Step = [string, Fields?];

// One session in order, an hour apart.
function session(id: string, day: string, ...steps: Step[]): Fields[] {
  return steps.map(([event, fields], i) => ({
    timestamp: `${day}T${String(8 + i).padStart(2, "0")}:00:00.000Z`,
    event,
    ai_tool: "claude_code",
    codebase: "acme/app",
    session_id: id,
    version: "1.4.0",
    ...fields,
  }));
}

const prompt = (intent: string, scope?: string): Step => [
  "prompt_submitted",
  { prompt_intent: intent, classifier_version: "cb-test", ...(scope && { task_scope: scope }) },
];
const edit: Step = ["tool_use_completed", { tool_intent: "edit", lines_changed: 5 }];
const usage: Step = [
  "session_token_usage",
  { model: "claude-sonnet-5", input_tokens: 10, output_tokens: 5, usage_source: "transcript" },
];

const DAY = "2026-10-13";
// A labeled session that ends in pushback, or in approval.
const pushed = (id: string, day = DAY) =>
  session(id, day, prompt("task"), edit, prompt("pushback"));
const approved = (id: string, day = DAY) =>
  session(id, day, prompt("task"), edit, prompt("approval"));
const repairSession = (id: string, ...after: Step[]) =>
  session(
    id,
    DAY,
    prompt("task", "bounded"),
    prompt("repair", "bounded"),
    prompt("repair", "bounded"),
    prompt("approval"),
    ...after,
  );
const repairHeavy = (id: string) => repairSession(id, usage);
// Repair-heavy with no usage row: the developer's own report answers no_usage.
const noUsage = (id: string) => repairSession(id);
const unlabeled = (id: string) =>
  session(id, DAY, ["prompt_submitted"], ["prompt_submitted"], ["prompt_submitted"]);

const only =
  (...names: string[]) =>
  (developer: string) =>
    names.includes(developer);
const nobody = () => false;

function ownValues(rows: Fields[]) {
  const signals = buildLocalReport(rows, base).sections.judgement_signals as unknown as Record<
    string,
    { value?: number } | undefined
  >;
  return KEYS.flatMap((key) => {
    const value = signals[key]?.value;
    return value === undefined ? [] : [{ key, value }];
  });
}

function pushbackMedian(section: ReturnType<typeof teamJudgement>) {
  const view = section.signals_by_engineer;
  if (!view.enabled) throw new Error("expected signals by engineer");
  return view.median.find((m) => m.key === "pushback_rate");
}

describe("teamJudgement", () => {
  it("gives each named developer the values of their own report and never names a withheld one", () => {
    const al = [...approved("a1"), ...pushed("a2")];
    const bea = pushed("b1");
    const events = new Map([
      ["bea", bea],
      ["al", al],
      ["cy", pushed("c1")],
    ]);
    const section = teamJudgement(events, { ...base, withheld: only("cy") });
    expect(section.signals_by_engineer).toMatchObject({
      enabled: true,
      engineers: [
        { developer: "al", signals: ownValues(al) },
        { developer: "bea", signals: ownValues(bea) },
      ],
      engineers_named: 2,
      engineers_withheld: 1,
    });
  });

  it("counts every withheld developer, so the count does not move with the window", () => {
    const events = new Map([
      ["al", pushed("a1")],
      ["cy", pushed("c1", "2026-10-06")],
    ]);
    const options = { ...base, withheld: only("cy") };
    for (const days of [10, 18]) {
      expect(teamJudgement(events, { ...options, days }).signals_by_engineer).toMatchObject({
        engineers_withheld: 1,
      });
    }
  });

  it("answers the same whether or not a withheld developer worked inside the window", () => {
    const named = { al: repairHeavy("a1"), bea: repairHeavy("b1") };
    // Old enough that a short window leaves it out and a long one takes it in.
    const theirs = session(
      "c1",
      "2026-10-06",
      prompt("task", "bounded"),
      prompt("repair", "bounded"),
      prompt("repair", "bounded"),
      prompt("approval"),
      usage,
    );
    const withWork = new Map(Object.entries({ ...named, cy: theirs }));
    const withNone = new Map(Object.entries({ ...named, cy: [] }));
    for (const days of [10, 18]) {
      const options = { ...base, days, withheld: only("cy") };
      expect(teamJudgement(withWork, options)).toEqual(teamJudgement(withNone, options));
    }
  });

  it("takes the median over named developers only, and only once three of them have a value", () => {
    const events = new Map([
      ["al", approved("a1")],
      ["bea", [...approved("b1"), ...pushed("b2")]],
      ["cy", pushed("c1")],
      ["di", pushed("d1")],
    ]);
    // Over the three named: 0, 0.5, 1. With the withheld one it would read 0.75.
    expect(pushbackMedian(teamJudgement(events, { ...base, withheld: only("di") }))).toEqual({
      key: "pushback_rate",
      value: 0.5,
    });

    const two = new Map([
      ["al", approved("a1")],
      ["bea", pushed("b1")],
    ]);
    const view = teamJudgement(two, { ...base, withheld: nobody }).signals_by_engineer;
    expect(view).toMatchObject({ enabled: true, median: [] });
  });

  it("takes the mean of the middle two values when the count is even", () => {
    const events = new Map([
      ["al", approved("a1")],
      ["bea", approved("b1")],
      ["cy", pushed("c1")],
      ["di", pushed("d1")],
    ]);
    expect(pushbackMedian(teamJudgement(events, { ...base, withheld: nobody }))).toEqual({
      key: "pushback_rate",
      value: 0.5,
    });
  });

  it("names nobody when only withheld developers have data", () => {
    const events = new Map<string, Fields[]>([
      ["al", []],
      ["cy", pushed("c1")],
      ["di", approved("d1")],
    ]);
    expect(
      teamJudgement(events, { ...base, withheld: only("cy", "di") }).signals_by_engineer,
    ).toEqual({ enabled: false, reason: "insufficient_data" });
  });

  it("plots a weekly median only for weeks where three named developers have a value", () => {
    const W1 = "2026-10-06";
    const W2 = "2026-10-13";
    const events = new Map([
      ["al", [...approved("a1", W1), ...approved("a2", W2)]],
      ["bea", [...pushed("b1", W1), ...pushed("b2", W2)]],
      ["cy", [...pushed("c1", W1), ...approved("c2", W2)]],
      // Only in the first week, so the second has two named values for the moment it adds.
      ["di", approved("d1", "2026-09-29")],
    ]);
    const view = teamJudgement(events, { ...base, withheld: nobody }).median_movement;
    if (!view.enabled) throw new Error("expected median movement");
    // Week of 10-06: 0, 1, 1 → 1. Week of 10-13: 0, 1, 0 → 0. Week of 09-29: one value, skipped.
    expect(view.signals.find((s) => s.key === "pushback_rate")).toEqual({
      key: "pushback_rate",
      unit: "share",
      trend: [1, 0],
    });
  });

  it("sums the repair attribution of named developers only", () => {
    const rows = {
      al: repairHeavy("a1"),
      bea: [...repairHeavy("b1"), ...repairHeavy("b2")],
      cy: repairHeavy("c1"),
      di: repairHeavy("d1"),
    };
    const own = [rows.al, rows.bea].map((r) => repairAttribution(r, base));
    const blocks = own.filter((b) => "sessions" in b);
    expect(blocks).toHaveLength(2);
    const sum = (pick: (b: (typeof blocks)[number]) => number) =>
      blocks.reduce((n, b) => n + pick(b), 0);

    const section = teamJudgement(new Map(Object.entries(rows)), {
      ...base,
      withheld: only("cy", "di"),
    });
    expect(section.repair_attribution).toEqual({
      enabled: true,
      sessions: sum((b) => b.sessions),
      split: {
        context: sum((b) => b.split.context),
        model: sum((b) => b.split.model),
        task_difficulty: sum((b) => b.split.task_difficulty),
      },
      unread: sum((b) => b.unread),
      with_unlabeled: sum((b) => b.with_unlabeled),
    });
  });

  it("answers zeros for a team with labeled work and nothing repair-heavy", () => {
    const calm = new Map([
      ["al", approved("a1")],
      ["bea", pushed("b1")],
    ]);
    expect(teamJudgement(calm, { ...base, withheld: nobody }).repair_attribution).toEqual({
      enabled: true,
      sessions: 0,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 0,
      with_unlabeled: 0,
    });
  });

  it("sums the repair-heavy sessions nobody could read", () => {
    const unsized = (id: string) =>
      session(
        id,
        DAY,
        prompt("task", "bounded"),
        prompt("repair"),
        prompt("repair", "bounded"),
        prompt("approval"),
        usage,
      );
    const rows = { al: unsized("a1"), bea: [...unsized("b1"), ...repairHeavy("b2")] };
    const own = Object.values(rows).map((r) => repairAttribution(r, base));
    const unread = own.reduce((n, b) => n + ("unread" in b ? b.unread : 0), 0);
    expect(unread).toBeGreaterThan(0);
    const section = teamJudgement(new Map(Object.entries(rows)), { ...base, withheld: nobody });
    expect(section.repair_attribution).toMatchObject({ enabled: true, unread });
  });

  it("answers no repair attribution when only withheld developers were measured", () => {
    const events = new Map([
      ["al", []],
      ["cy", repairHeavy("c1")],
      ["di", repairHeavy("d1")],
    ]);
    expect(
      teamJudgement(events, { ...base, withheld: only("cy", "di") }).repair_attribution,
    ).toEqual({
      enabled: false,
      reason: "insufficient_data",
    });
  });

  it("counts the repair-heavy sessions of a developer whose own report gives a reason", () => {
    const rows = { al: repairHeavy("a1"), bea: noUsage("b1") };
    expect(repairAttribution(rows.bea, base)).toEqual({ reason: "no_usage" });
    const al = repairAttribution(rows.al, base);
    if (!("sessions" in al)) throw new Error("expected a block");

    const section = teamJudgement(new Map(Object.entries(rows)), { ...base, withheld: nobody });
    expect(section.repair_attribution).toEqual({
      enabled: true,
      ...al,
      sessions: al.sessions + 1,
      unread: al.unread + 1,
    });
  });

  it("counts repair-heavy sessions as unread when no developer has usage", () => {
    const events = new Map([
      ["al", noUsage("a1")],
      ["bea", noUsage("b1")],
    ]);
    expect(teamJudgement(events, { ...base, withheld: nobody }).repair_attribution).toEqual({
      enabled: true,
      sessions: 2,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 2,
      with_unlabeled: 0,
    });
  });

  it("counts with_unlabeled for developers whose own report gives a reason", () => {
    const calmWithGap = [...approved("a1"), ...unlabeled("a2")];
    const neverLabeled = unlabeled("b1");
    expect(repairAttribution(calmWithGap, base)).toEqual({ reason: "insufficient_data" });
    expect(repairAttribution(neverLabeled, base)).toEqual({ reason: "needs_classifier_gate" });
    const events = new Map([
      ["al", calmWithGap],
      ["bea", neverLabeled],
    ]);
    expect(teamJudgement(events, { ...base, withheld: nobody }).repair_attribution).toMatchObject({
      enabled: true,
      sessions: 0,
      with_unlabeled: 2,
    });
  });

  it("answers no repair attribution when no named developer has a gated label", () => {
    const events = new Map([
      ["al", unlabeled("a1")],
      ["cy", noUsage("c1")],
    ]);
    expect(teamJudgement(events, { ...base, withheld: only("cy") }).repair_attribution).toEqual({
      enabled: false,
      reason: "insufficient_data",
    });
  });

  it("leaves a withheld developer's sessions without usage out of the sum", () => {
    const events = new Map([
      ["al", approved("a1")],
      ["cy", [...noUsage("c1"), ...unlabeled("c2")]],
    ]);
    expect(teamJudgement(events, { ...base, withheld: only("cy") }).repair_attribution).toEqual({
      enabled: true,
      sessions: 0,
      split: { context: 0, model: 0, task_difficulty: 0 },
      unread: 0,
      with_unlabeled: 0,
    });
  });
});
