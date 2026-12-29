import { describe, expect, it } from "vitest";
import { buildLocalReport, type Pricer, pricedFit } from "../src/index.js";

const TODAY = new Date("2026-10-19T12:00:00.000Z");
const GATED = new Set(["cb-test"]);
const options = { days: 30, today: TODAY, gatedClassifiers: GATED };

// Per million tokens: input, output, cache read, cache write.
const TABLE: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [5, 25, 0.5, 6.25],
  "claude-sonnet-5-5": [3, 15, 0.3, 3.75],
  "claude-haiku-5-5": [1, 5, 0.1, 1.25],
};
const pricer: Pricer = (model, _day, t) => {
  const p = TABLE[model];
  if (!p) return undefined;
  return (t.input * p[0] + t.output * p[1] + t.cache_read * p[2] + t.cache_write * p[3]) / 1e6;
};
const prices = { pricer, asOf: "2026-10-10" };
const priced = (rows: unknown[], p = prices) => pricedFit(rows, { ...options, prices: p });

type Fields = Record<string, unknown>;
const ev = (id: string, i: number, event: string, fields: Fields = {}, day = "2026-10-13") => ({
  timestamp: `${day}T08:${String(i).padStart(2, "0")}:00.000Z`,
  event,
  ai_tool: "claude_code",
  session_id: id,
  ...fields,
});
const ask = (id: string, i: number, intent: string, scope?: string, day?: string) =>
  ev(
    id,
    i,
    "prompt_submitted",
    { prompt_intent: intent, classifier_version: "cb-test", ...(scope && { task_scope: scope }) },
    day,
  );
const use = (id: string, i: number, model: string, tokens: Partial<Record<string, number>> = {}) =>
  ev(id, i, "session_token_usage", {
    model,
    input_tokens: 1_000_000,
    output_tokens: 100_000,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    ...tokens,
  });

// Work that needs a medium model, run on a large one: the sonnet candidate is enough, haiku is not.
const over = (id: string) => [ask(id, 0, "task", "bounded"), use(id, 1, "claude-opus-5-5")];
const actual = (1_000_000 * 5 + 100_000 * 25) / 1e6;
const cents = (n: number) => Math.round(n * 100) / 100;
const viaSonnet = (1_000_000 * 3 + 100_000 * 15) / 1e6;

describe("pricedFit savings", () => {
  it("prices the cheaper model that is enough and leaves out one below the work", () => {
    expect(priced(over("a")).savings).toEqual([
      { model: "claude-sonnet-5-5", usd: actual - viaSonnet, sessions: 1 },
    ]);
  });

  it("sums a candidate across sessions and rounds to cents", () => {
    const rows = [
      ...over("a"),
      ...over("b"),
      ask("c", 0, "task", "bounded"),
      use("c", 1, "claude-opus-5-5", { input_tokens: 333_333 }),
    ];
    const [row] = priced(rows).savings;
    expect(row.sessions).toBe(3);
    expect(row.usd).toBe(7.67);
  });

  it("offers every class from the work's class up to just under what ran", () => {
    const rows = [ask("a", 0, "task", "mechanical"), use("a", 1, "claude-opus-5-5")];
    expect(priced(rows).savings.map((s) => s.model)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
    ]);
  });

  it("offers nothing to a session that ran on no more than its work needed", () => {
    const rows = [
      ask("a", 0, "task", "bounded"),
      use("a", 1, "claude-sonnet-5-5"),
      ask("b", 0, "task", "cross_cutting"),
      use("b", 1, "claude-sonnet-5-5"),
    ];
    expect(priced(rows)).toMatchObject({ savings: [], unpriced: 0 });
  });

  it("takes the biggest model a session used as what ran", () => {
    const rows = [
      ask("a", 0, "task", "mechanical"),
      use("a", 1, "claude-haiku-5-5", { input_tokens: 0, output_tokens: 0 }),
      use("a", 2, "claude-opus-5-5"),
    ];
    expect(priced(rows).savings.map((s) => s.model)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
    ]);
  });

  it("shows no saving where the cheaper model costs as much or more", () => {
    const dear: Pricer = (model, day, t, bound) =>
      model === "claude-sonnet-5-5" ? 100 : pricer(model, day, t, bound);
    expect(priced(over("a"), { pricer: dear, asOf: "2026-10-10" }).savings).toEqual([]);
    const same: Pricer = (model, day, t, bound) =>
      model === "claude-sonnet-5-5" ? actual : pricer(model, day, t, bound);
    expect(priced(over("a"), { pricer: same, asOf: "2026-10-10" }).savings).toEqual([]);
  });

  it("rounds before deciding a saving is there, and nets a losing session against a winning one", () => {
    const dust: Pricer = (model, day, t, bound) =>
      model === "claude-sonnet-5-5" ? actual - 1e-12 : pricer(model, day, t, bound);
    expect(priced(over("a"), { pricer: dust, asOf: "2026-10-10" }).savings).toEqual([]);
    const second = [
      ask("b", 0, "task", "bounded"),
      use("b", 1, "claude-opus-5-5", { input_tokens: 10, output_tokens: 0 }),
    ];
    const mixed: Pricer = (model, day, t, bound) =>
      model === "claude-sonnet-5-5" && t.input === 10 ? 1 : pricer(model, day, t, bound);
    expect(
      priced([...over("a"), ...second], { pricer: mixed, asOf: "2026-10-10" }).savings,
    ).toEqual([
      {
        model: "claude-sonnet-5-5",
        usd: cents(actual - viaSonnet + (10 * 5) / 1e6 - 1),
        sessions: 2,
      },
    ]);
  });

  it("treats a pricer that throws or returns a negative as no price", () => {
    const boom: Pricer = (model, day, t, bound) => {
      if (model === "claude-sonnet-5-5") throw new Error("no table");
      return pricer(model, day, t, bound);
    };
    const negative: Pricer = (model, day, t, bound) =>
      model === "claude-sonnet-5-5" ? -5 : pricer(model, day, t, bound);
    for (const bad of [boom, negative]) {
      expect(priced(over("a"), { pricer: bad, asOf: "2026-10-10" })).toMatchObject({
        savings: [],
        unpriced: 1,
      });
    }
  });

  it("treats a price that is not a finite number as no price", () => {
    const bad: Pricer = (model, day, t, bound) =>
      model === "claude-sonnet-5-5" ? Number.NaN : pricer(model, day, t, bound);
    expect(priced(over("a"), { pricer: bad, asOf: "2026-10-10" })).toMatchObject({
      savings: [],
      unpriced: 1,
    });
  });

  it("prices what ran at its lowest tier and the cheaper model at its highest", () => {
    const asked: string[] = [];
    const tiered: Pricer = (model, day, t, bound) => {
      asked.push(`${model}:${bound}`);
      const base = pricer(model, day, t, bound);
      return base === undefined ? undefined : base * (bound === "high" ? 1.5 : 1);
    };
    const got = priced(over("a"), { pricer: tiered, asOf: "2026-10-10" });
    expect(got.savings).toEqual([
      { model: "claude-sonnet-5-5", usd: cents(actual - viaSonnet * 1.5), sessions: 1 },
    ]);
    expect(new Set(asked)).toEqual(new Set(["claude-opus-5-5:low", "claude-sonnet-5-5:high"]));
  });

  it("leaves out a session no one sized, or with no task or repair prompt, or a model with no class", () => {
    const rows = [
      ask("unsized", 0, "task", "bounded"),
      ask("unsized", 1, "task"),
      use("unsized", 2, "claude-opus-5-5"),
      ask("approval", 0, "approval"),
      use("approval", 1, "claude-opus-5-5"),
      ask("other", 0, "task", "bounded"),
      use("other", 1, "grok-4.7"),
    ];
    expect(priced(rows)).toMatchObject({ savings: [], unpriced: 0 });
  });

  it("leaves out a session that also ran a model with no class, since its top class is unknown", () => {
    const rows = [
      ask("a", 0, "task", "mechanical"),
      use("a", 1, "claude-opus-5-5"),
      use("a", 2, "grok-4.7"),
    ];
    expect(priced(rows)).toMatchObject({ savings: [], unpriced: 0 });
  });

  it("prices the cheaper model on every token type, cache included", () => {
    const rows = [
      ask("a", 0, "task", "bounded"),
      use("a", 1, "claude-opus-5-5", {
        cache_read_tokens: 2_000_000,
        cache_write_tokens: 1_000_000,
      }),
    ];
    const actualUsd = actual + (2_000_000 * 0.5 + 1_000_000 * 6.25) / 1e6;
    const sonnetUsd = viaSonnet + (2_000_000 * 0.3 + 1_000_000 * 3.75) / 1e6;
    expect(priced(rows).savings).toEqual([
      { model: "claude-sonnet-5-5", usd: cents(actualUsd - sonnetUsd), sessions: 1 },
    ]);
  });

  it("counts a session it cannot price instead of saving zero for it", () => {
    const tiered: Pricer = (model, day, t, bound) =>
      model === "claude-opus-5-5" ? undefined : pricer(model, day, t, bound);
    const noCandidate: Pricer = (model, day, t, bound) =>
      model === "claude-sonnet-5-5" ? undefined : pricer(model, day, t, bound);
    expect(priced(over("a"), { pricer: tiered, asOf: "2026-10-10" })).toMatchObject({
      savings: [],
      unpriced: 1,
    });
    expect(priced(over("a"), { pricer: noCandidate, asOf: "2026-10-10" })).toMatchObject({
      savings: [],
      unpriced: 1,
    });
    expect(priced([...over("a"), ...over("b")], { pricer: noCandidate, asOf: "x" }).unpriced).toBe(
      2,
    );
  });

  it("prices on the day the session started", () => {
    const days: string[] = [];
    const spy: Pricer = (m, day, t, bound) => {
      days.push(day);
      return pricer(m, day, t, bound);
    };
    priced(over("a"), { pricer: spy, asOf: "2026-10-10" });
    expect(new Set(days)).toEqual(new Set(["2026-10-13"]));
  });

  it("leaves out a session outside the window", () => {
    const old = [
      ask("a", 0, "task", "bounded", "2026-08-01"),
      ev(
        "a",
        1,
        "session_token_usage",
        { model: "claude-opus-5-5", input_tokens: 5 },
        "2026-08-01",
      ),
    ];
    expect(priced(old).savings).toEqual([]);
  });
});

describe("pricedFit cache", () => {
  const cached = (id: string, t: Partial<Record<string, number>>) => [
    ask(id, 0, "approval"),
    use(id, 1, "claude-sonnet-5-5", t),
  ];

  it("rebuilds each share from summed tokens, not from per-session shares", () => {
    const rows = [
      ...cached("a", { input_tokens: 100, cache_read_tokens: 300, cache_write_tokens: 400 }),
      ...cached("b", { input_tokens: 900, cache_read_tokens: 100, cache_write_tokens: 0 }),
    ];
    const { cache } = priced(rows);
    expect(cache?.hit_share).toBe(400 / 1800);
    expect(cache).not.toHaveProperty("unreused_write_share");
  });

  it("reads the hit share over input, reads and writes, since input leaves out the cache writes", () => {
    const rows = cached("a", {
      input_tokens: 200,
      cache_read_tokens: 50_000,
      cache_write_tokens: 500_000,
    });
    expect(priced(rows).cache?.hit_share).toBe(50_000 / 550_200);
  });

  it("leaves a session with no input, cache read or cache write count out of every cache share, and the cache out when none is left", () => {
    const full = cached("a", {
      input_tokens: 100,
      cache_read_tokens: 300,
      cache_write_tokens: 100,
    });
    const noRead = cached("b", { input_tokens: 900, cache_read_tokens: undefined });
    const noWrite = cached("c", { input_tokens: 900, cache_write_tokens: undefined });
    const bad = cached("d", { input_tokens: 900, cache_read_tokens: -5 });
    const noInput = cached("e", { input_tokens: undefined, cache_read_tokens: 700 });
    const all = [...full, ...noRead, ...noWrite, ...bad, ...noInput];
    expect(priced(all).cache?.hit_share).toBe(300 / 500);
    expect(priced([...noRead, ...noWrite, ...bad, ...noInput]).cache).toBeUndefined();
    expect(priced([...full, ...noRead]).cache).toEqual(priced(full).cache);
  });

  it("states each share as a fraction of its own whole", () => {
    // 1M input at 3 and 1M cache reads at 0.3: the cache is 0.3 of 3.3.
    const mixed = cached("a", {
      input_tokens: 1_000_000,
      output_tokens: 0,
      cache_read_tokens: 1_000_000,
      cache_write_tokens: 500_000,
    });
    expect(priced(mixed).cache).toEqual({
      hit_share: 0.4,
      share_of_cost: (0.3 + 1.875) / (3 + 0.3 + 1.875),
    });
    const reads = cached("b", {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 10,
      cache_write_tokens: 40,
    });
    expect(priced(reads).cache).toMatchObject({ hit_share: 0.2 });
  });

  it("takes the cost share over sessions that could be priced, and omits what has no denominator", () => {
    const rows = [
      ...cached("a", {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 1_000_000,
        cache_write_tokens: 0,
      }),
      ...cached("b", {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 1_000_000,
        cache_write_tokens: 0,
      }),
      ask("c", 0, "approval"),
      use("c", 1, "grok-4.7", { input_tokens: 5_000_000 }),
    ];
    expect(priced(rows).cache).toMatchObject({ share_of_cost: 1, hit_share: 2 / 7 });
    const none = [
      ask("n", 0, "approval"),
      use("n", 1, "claude-sonnet-5-5", { input_tokens: 0, output_tokens: 0 }),
    ];
    expect(priced(none).cache).toBeUndefined();
    const noWrites = cached("w", { input_tokens: 10, cache_read_tokens: 0, cache_write_tokens: 0 });
    expect(priced(noWrites).cache).toEqual({ hit_share: 0, share_of_cost: 0 });
  });
});

describe("pricedFit cache cost share when only part of a session prices", () => {
  it("leaves a session out of the cost share when its cache cannot be priced, not counting it as free", () => {
    const noCachePrice: Pricer = (model, day, t, bound) =>
      t.input === 0 && t.output === 0 ? undefined : pricer(model, day, t, bound);
    const rows = [
      ask("a", 0, "approval"),
      use("a", 1, "claude-sonnet-5-5", {
        input_tokens: 1_000_000,
        output_tokens: 0,
        cache_read_tokens: 1_000_000,
      }),
    ];
    const got = priced(rows, { pricer: noCachePrice, asOf: "2026-10-10" });
    expect(got.cache).toEqual({ hit_share: 0.5 });
  });
});

describe("pricedFit cache cost share on a tiered model", () => {
  it("prices what ran at its lowest tier", () => {
    const asked = new Set<string>();
    const tiered: Pricer = (model, day, t, bound) => {
      asked.add(bound);
      return pricer(model, day, t, bound);
    };
    const rows = [
      ask("a", 0, "approval"),
      use("a", 1, "claude-sonnet-5-5", { cache_read_tokens: 1_000_000 }),
    ];
    priced(rows, { pricer: tiered, asOf: "2026-10-10" });
    expect(asked).toEqual(new Set(["low"]));
  });
});

describe("pricedFit sessions by recommended class", () => {
  const classes = (rows: unknown[], p = prices) => priced(rows, p).sessions_by_recommended_class;
  const session = (id: string, scope: string, model = "claude-opus-5-5", day?: string) => [
    ask(id, 0, "task", scope, day),
    ev(id, 1, "session_token_usage", { model }, day),
  ];

  it("counts each complete session under the class of its largest scope, smallest class first", () => {
    const rows = [
      ...session("a", "open_ended"),
      ...session("b", "mechanical"),
      ...session("c", "mechanical"),
      ...session("d", "cross_cutting"),
      ...session("e", "mechanical"),
      ask("e", 2, "repair", "bounded"),
      ask("e", 3, "task", "mechanical"),
    ];
    expect(classes(rows)).toEqual([
      { class: "small", sessions: 2 },
      { class: "medium", sessions: 1 },
      { class: "large", sessions: 1 },
      { class: "frontier", sessions: 1 },
    ]);
  });

  it("counts a session whatever ran it and whether or not it can be priced", () => {
    const rows = [
      ...session("under", "cross_cutting", "claude-haiku-5-5"),
      ...session("fit", "bounded", "claude-sonnet-5-5"),
    ];
    const none: Pricer = () => undefined;
    expect(classes(rows, { pricer: none, asOf: "2026-10-10" })).toEqual([
      { class: "medium", sessions: 1 },
      { class: "large", sessions: 1 },
    ]);
  });

  it("is left out when no session in the window is complete", () => {
    const rows = [
      ...session("unlisted", "bounded", "grok-4.7"),
      ...session("unsized", "bounded"),
      ask("unsized", 2, "task"),
      ask("approval", 0, "approval"),
      use("approval", 1, "claude-opus-5-5"),
      ask("no-usage", 0, "task", "bounded"),
      ...session("old", "bounded", "claude-opus-5-5", "2026-08-01"),
    ];
    expect(priced(rows)).not.toHaveProperty("sessions_by_recommended_class");
    expect(priced([])).not.toHaveProperty("sessions_by_recommended_class");
  });

  it("adds up to the sessions model_fit judges", () => {
    const rows = [
      ...session("a", "bounded"),
      ...session("b", "mechanical"),
      ...session("unlisted", "bounded", "grok-4.7"),
      ...session("unsized", "bounded"),
      ask("unsized", 2, "task"),
    ];
    const fit = buildLocalReport(rows, {
      days: 30,
      today: TODAY,
      gatedClassifiers: GATED,
      prices,
    }).sections.judgement_signals.model_fit;
    const counted = fit?.priced?.sessions_by_recommended_class?.reduce((n, c) => n + c.sessions, 0);
    expect(fit?.sessions).toBe(2);
    expect(counted).toBe(2);
  });
});

describe("pricedFit effort suggestions", () => {
  const suggested = (rows: unknown[]) => priced(rows).effort_suggestions;
  // A large model on bounded work is over-provisioned; a medium one fits it.
  const session = (id: string, model: string, effort?: string, day?: string) => [
    ask(id, 0, "task", "bounded", day),
    ev(id, 1, "session_token_usage", { model }, day),
    ev(id, 2, "tool_use_completed", { ...(effort !== undefined && { effort }) }, day),
  ];
  const over = (id: string, effort?: string) => session(id, "claude-opus-5-5", effort);
  const fits = (id: string, effort?: string) => session(id, "claude-sonnet-5-5", effort);

  it("counts each over-provisioned session with any xhigh or max event, priced or not", () => {
    const rows = [
      ...over("a", "xhigh"),
      ev("a", 3, "tool_use_completed", { effort: "low" }),
      ...over("b", "low"),
      ev("b", 3, "prompt_submitted", {
        prompt_intent: "approval",
        classifier_version: "cb-test",
        effort: "max",
      }),
      ...over("c", "high"),
    ];
    expect(suggested(rows)).toBe(2);
    const none: Pricer = () => undefined;
    expect(priced(rows, { pricer: none, asOf: "2026-10-10" }).effort_suggestions).toBe(2);
  });

  it("does not count a high-effort session that is not judged over-provisioned", () => {
    const rows = [
      ...fits("fit", "max"),
      ...session("under", "claude-haiku-5-5", "max"),
      ...over("unsized", "max"),
      ask("unsized", 3, "task"),
      ...session("unlisted", "grok-4.7", "max"),
    ];
    expect(suggested(rows)).toBe(0);
  });

  it("is left out when no session in the window carries an effort label", () => {
    const rows = [
      ...over("a"),
      ...over("blank", "  "),
      ...session("old", "claude-opus-5-5", "max", "2026-08-01"),
    ];
    expect(priced(rows)).not.toHaveProperty("effort_suggestions");
  });

  it("sends 0 when sessions carry effort labels and none is high", () => {
    expect(suggested([...over("a", "medium"), ...over("b")])).toBe(0);
  });
});

describe("pricedFit scope distribution", () => {
  it("counts gated prompts in the window by scope, in the scope order", () => {
    const rows = [
      ask("a", 0, "task", "open_ended"),
      ask("a", 1, "task", "bounded"),
      ask("a", 2, "repair", "bounded"),
      ask("a", 3, "approval"),
      ev("a", 4, "prompt_submitted", {
        prompt_intent: "task",
        classifier_version: "other",
        task_scope: "mechanical",
      }),
      ask("b", 0, "task", "mechanical", "2026-08-01"),
      ev("a", 6, "tool_use_completed", {
        classifier_version: "cb-test",
        task_scope: "cross_cutting",
      }),
      ev("a", 5, "prompt_submitted", {
        prompt_intent: "task",
        classifier_version: "cb-test",
        task_scope: "huge",
      }),
    ];
    expect(priced(rows).scope_distribution).toEqual([
      { scope: "bounded", prompts: 2 },
      { scope: "open_ended", prompts: 1 },
    ]);
    expect(priced([use("a", 0, "claude-sonnet-5-5")]).scope_distribution).toBeUndefined();
  });
});

describe("pricedFit provenance", () => {
  it("states its basis and the age of the prices, stale after 45 days", () => {
    const at = (asOf: string) => priced(over("a"), { pricer, asOf }).price_data;
    expect(at("2026-09-04")).toEqual({ as_of: "2026-09-04", stale: false });
    expect(at("2026-09-03")).toEqual({ as_of: "2026-09-03", stale: true });
    expect(at("not a date")).toEqual({ as_of: "not a date", stale: true });
    expect(at("2026-10-20")).toEqual({ as_of: "2026-10-20", stale: true });
    expect(priced(over("a")).basis).toBe("API list-price equivalent, estimated upper bound");
  });
});

describe("the report's priced block", () => {
  const rows = over("a");
  const report = (extra = {}) =>
    buildLocalReport(rows, { days: 30, today: TODAY, gatedClassifiers: GATED, ...extra }).sections
      .judgement_signals;

  it("sits under model_fit when the caller passes prices, and nowhere else", () => {
    expect(report().model_fit).toBeDefined();
    expect(report().model_fit).not.toHaveProperty("priced");
    expect(report({ prices }).model_fit?.priced).toEqual(priced(rows));
  });

  it("is absent when model_fit is, whatever the caller passes", () => {
    const got = buildLocalReport([], { days: 30, today: TODAY, gatedClassifiers: GATED, prices });
    expect(got.sections.judgement_signals).not.toHaveProperty("model_fit");
  });
});
