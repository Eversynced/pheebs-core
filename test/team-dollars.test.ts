import { describe, expect, it } from "vitest";
import type { Pricer } from "../src/priced.js";
import { teamSince } from "../src/team.js";
import { teamJudgement } from "../src/team-judgement.js";

const TODAY = new Date("2026-10-19T12:00:00Z");
const BASIS = "API list-price equivalent, estimated upper bound";
const DAY = "2026-10-13";

// Per million tokens: input, output. A session of `use` costs 1.5, 4.5 and 7.5.
const TABLE: Record<string, [number, number]> = {
  "claude-haiku-5-5": [1, 5],
  "claude-sonnet-5-5": [3, 15],
  "claude-opus-5-5": [5, 25],
};
const pricer: Pricer = (model, _day, t) => {
  const p = TABLE[model];
  return p && (t.input * p[0] + t.output * p[1]) / 1e6;
};
const prices = { pricer, asOf: "2026-10-10" };
const base = {
  days: 10,
  today: TODAY,
  since: teamSince(10, TODAY),
  gatedClassifiers: new Set(["cb-test"]),
  prices,
};

type Fields = Record<string, unknown>;
const ev = (id: string, i: number, event: string, fields: Fields, day = DAY): Fields => ({
  timestamp: `${day}T08:${String(i).padStart(2, "0")}:00.000Z`,
  event,
  ai_tool: "claude_code",
  session_id: id,
  ...fields,
});
const ask = (id: string, scope?: string, day?: string) =>
  ev(
    id,
    0,
    "prompt_submitted",
    { prompt_intent: "task", classifier_version: "cb-test", ...(scope && { task_scope: scope }) },
    day,
  );
const use = (id: string, model: string, day?: string) =>
  ev(
    id,
    1,
    "session_token_usage",
    {
      model,
      input_tokens: 1_000_000,
      output_tokens: 100_000,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    },
    day,
  );
const ran = (id: string, scope: string, model: string, day?: string) => [
  ask(id, scope, day),
  use(id, model, day),
];

const only =
  (...names: string[]) =>
  (developer: string) =>
    names.includes(developer);
const nobody = () => false;

const savings = (team: Record<string, Fields[]>, more: Partial<typeof base> = {}, out = nobody) =>
  teamJudgement(new Map(Object.entries(team)), { ...base, ...more, withheld: out }).dollar_savings;

const coverage = (complete: number, incomplete = 0, no_telemetry = 0, unpriced = 0) => ({
  complete,
  incomplete,
  no_telemetry,
  unpriced,
});

describe("teamJudgement dollar_savings", () => {
  it("prices the complete sessions of named developers, with the coverage beside them", () => {
    const team = {
      al: [
        ...ran("over", "bounded", "claude-opus-5-5"),
        ...ran("fit", "bounded", "claude-sonnet-5-5"),
        ask("silent", "bounded"),
      ],
      bea: [
        ...ran("under", "bounded", "claude-haiku-5-5"),
        ask("open"),
        use("open", "claude-opus-5-5"),
        ...ran("odd", "bounded", "mystery-model"),
      ],
    };
    expect(savings(team)).toEqual({
      enabled: true,
      basis: BASIS,
      coverage: coverage(3, 1, 1, 1),
      opportunity: 3,
      spend: 13.5,
      distribution: {
        actual: [
          { class: "small", sessions: 1 },
          { class: "medium", sessions: 1 },
          { class: "large", sessions: 1 },
        ],
        as_sized: [{ class: "medium", sessions: 3 }],
      },
    });
  });

  it("answers the same with or without a withheld developer's events, over either window", () => {
    const al = ran("a1", "bounded", "claude-opus-5-5");
    const theirs = [
      ...ran("c1", "bounded", "claude-opus-5-5", "2026-10-06"),
      ...ran("c2", "bounded", "mystery-model"),
      ask("c3", "bounded"),
    ];
    const out = only("cy");
    for (const days of [10, 18]) {
      const view = savings({ al, cy: theirs }, { days }, out);
      expect(view).toEqual(savings({ al, cy: [] }, { days }, out));
      expect(view).toMatchObject({ coverage: coverage(1) });
    }
  });

  it("is insufficient data without a named session that sent a prompt in the window", () => {
    const team = {
      al: [
        use("usage-only", "claude-opus-5-5"),
        // Dated by its first event, as model fit is.
        ask("early", "bounded", "2026-10-08"),
        use("early", "claude-opus-5-5"),
      ],
      cy: ran("c1", "bounded", "claude-opus-5-5"),
    };
    expect(savings(team, {}, only("cy"))).toEqual({
      enabled: false,
      reason: "insufficient_data",
      basis: BASIS,
    });
  });

  it("says it is not implemented when the caller has no prices", () => {
    const al = ran("a1", "bounded", "claude-opus-5-5");
    expect(savings({ al }, { prices: undefined })).toEqual({
      enabled: false,
      reason: "not_implemented",
      basis: BASIS,
    });
  });

  it("reports coverage and no dollars when nothing is complete", () => {
    expect(savings({ al: [ask("a1", "bounded")] })).toEqual({
      enabled: true,
      basis: BASIS,
      coverage: coverage(0, 0, 1),
    });
  });

  it("puts a session in the first bucket it fails", () => {
    const only_ = (rows: Fields[]) => savings({ al: rows });
    // No usage beats no scope; no scope beats an unknown model.
    expect(only_([ask("a1")])).toMatchObject({ coverage: coverage(0, 0, 1) });
    expect(only_([ask("a2"), use("a2", "mystery-model")])).toMatchObject({
      coverage: coverage(0, 1),
    });
  });

  it("counts a session unpriced when the pricer cannot price what ran or the cheaper class", () => {
    const without =
      (missing: string): Pricer =>
      (model, ...rest) =>
        model === missing ? undefined : pricer(model, ...rest);
    const al = ran("a1", "bounded", "claude-opus-5-5");
    for (const model of ["claude-opus-5-5", "claude-sonnet-5-5"]) {
      const view = savings({ al }, { prices: { ...prices, pricer: without(model) } });
      expect(view).toEqual({ enabled: true, basis: BASIS, coverage: coverage(0, 0, 0, 1) });
    }
  });

  it("prices what ran low and the cheaper class high, and keeps a negative opportunity", () => {
    const tiered: Pricer = (model, _day, _t, bound) =>
      model === "claude-opus-5-5" ? (bound === "low" ? 2 : 100) : bound === "high" ? 2.25 : 0;
    const al = ran("a1", "bounded", "claude-opus-5-5");
    expect(savings({ al }, { prices: { ...prices, pricer: tiered } })).toMatchObject({
      spend: 2,
      opportunity: -0.25,
    });
  });
});
