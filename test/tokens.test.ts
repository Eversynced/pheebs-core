import { describe, expect, it } from "vitest";
import { buildLocalReport, pricedFit } from "../src/index.js";

const TODAY = new Date("2026-10-19T12:00:00.000Z");
const options = { days: 30, today: TODAY };
const tokensOf = (rows: unknown[], days = 30) =>
  buildLocalReport(rows, { days, today: TODAY }).sections.tokens;

type Fields = Record<string, unknown>;
const use = (session: string, day: string, fields: Fields = {}) => ({
  timestamp: `${day}T08:00:00.000Z`,
  event: "session_token_usage",
  ai_tool: "claude_code",
  session_id: session,
  model: "claude-opus-5-5",
  from_subagent: false,
  input_tokens: 100,
  output_tokens: 40,
  cache_read_tokens: 800,
  cache_write_tokens: 60,
  ...fields,
});

describe("tokens section", () => {
  it("says no_usage when the window has no usage row", () => {
    expect(tokensOf([])).toEqual({ enabled: false, reason: "no_usage" });
    expect(tokensOf([use("a", "2026-08-01")])).toEqual({ enabled: false, reason: "no_usage" });
  });

  it("sums the deltas of one model across rows and sessions", () => {
    const t = tokensOf([use("a", "2026-10-13"), use("a", "2026-10-13"), use("b", "2026-10-14")]);
    expect(t).toMatchObject({
      enabled: true,
      sessions: 2,
      by_model: [
        { model: "claude-opus-5-5", input: 300, output: 120, cache_read: 2400, cache_write: 180 },
      ],
    });
  });

  it("lists models by output, largest first, one model under its spellings", () => {
    const t = tokensOf([
      use("a", "2026-10-13", { model: "claude-sonnet-5-5", output_tokens: 900 }),
      use("a", "2026-10-13", { model: "claude-opus-5-5", output_tokens: 10 }),
      use("a", "2026-10-13", { model: "claude-opus-5-5[1m]", output_tokens: 10 }),
    ]);
    expect(t).toMatchObject({
      by_model: [
        { model: "claude-sonnet-5-5", output: 900 },
        { model: "claude-opus-5-5", output: 20 },
      ],
    });
  });

  it("leaves a count out when no row carried it, never 0", () => {
    const t = tokensOf([
      use("a", "2026-10-13", { cache_read_tokens: undefined, cache_write_tokens: undefined }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.by_model[0]).toEqual({ model: "claude-opus-5-5", input: 100, output: 40 });
    expect(t.cache_share).toBeUndefined();
  });

  it("keeps a real 0 as 0 and a garbage count as absent", () => {
    const t = tokensOf([
      use("a", "2026-10-13", { cache_write_tokens: 0, cache_read_tokens: "x", input_tokens: -5 }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.by_model[0]).toEqual({ model: "claude-opus-5-5", output: 40, cache_write: 0 });
  });

  it("buckets output per day by the event's day, ascending", () => {
    const t = tokensOf([
      use("a", "2026-10-14", { output_tokens: 5 }),
      use("b", "2026-10-13", { output_tokens: 7 }),
      use("c", "2026-10-13", { output_tokens: 1 }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.per_day).toEqual([
      { day: "2026-10-13", output: 8 },
      { day: "2026-10-14", output: 5 },
    ]);
  });

  it("is the subagent share of output tokens, absent when no output was counted", () => {
    const t = tokensOf([
      use("a", "2026-10-13", { output_tokens: 75 }),
      use("a", "2026-10-13", { output_tokens: 25, from_subagent: true }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.subagent_share).toBe(0.25);
    const none = tokensOf([use("a", "2026-10-13", { output_tokens: 0, from_subagent: true })]);
    if (!none.enabled) throw new Error("expected tokens");
    expect(none.subagent_share).toBeUndefined();
  });

  it("is cache read over input plus cache read plus cache write", () => {
    const t = tokensOf([
      use("a", "2026-10-13", {
        input_tokens: 100,
        cache_read_tokens: 800,
        cache_write_tokens: 100,
      }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.cache_share).toBe(0.8);
  });

  it("counts only rows inside the window, and skips rows of the wrong shape", () => {
    const t = tokensOf([
      use("old", "2026-08-01"),
      use("a", "2026-10-13"),
      use("scan", "2026-10-13"),
      use("b", "2026-10-13", { model: "" }),
      null,
      "x",
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.sessions).toBe(1);
  });

  it("leaves the cache share out when a session misses one of its three counts, or all are 0", () => {
    const partial = tokensOf([use("a", "2026-10-13", { input_tokens: undefined })]);
    if (!partial.enabled) throw new Error("expected tokens");
    expect(partial.cache_share).toBeUndefined();
    const zero = tokensOf([
      use("a", "2026-10-13", { input_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }),
    ]);
    if (!zero.enabled) throw new Error("expected tokens");
    expect(zero.cache_share).toBeUndefined();
  });

  it("leaves a whole session out of the cache share when any of its rows misses a count, as the priced block does", () => {
    const t = tokensOf([
      use("full", "2026-10-13", {
        input_tokens: 100,
        cache_read_tokens: 300,
        cache_write_tokens: 100,
      }),
      use("part", "2026-10-13", {
        input_tokens: 100,
        cache_read_tokens: 700,
        cache_write_tokens: 100,
      }),
      use("part", "2026-10-14", { input_tokens: 900, cache_read_tokens: undefined }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.cache_share).toBe(300 / 500);
  });

  it("reads the cache share the way the priced block reads hit_share, string counts and unsafe integers included", () => {
    const rows = [
      use("full", "2026-10-13", {
        input_tokens: 100,
        cache_read_tokens: 300,
        cache_write_tokens: 100,
      }),
      use("text", "2026-10-13", {
        input_tokens: "200",
        cache_read_tokens: "300",
        cache_write_tokens: "0",
      }),
      use("part", "2026-10-13", { input_tokens: 900, cache_read_tokens: undefined }),
      use("huge", "2026-10-13", {
        input_tokens: 5,
        cache_read_tokens: "9".repeat(30),
        cache_write_tokens: 1,
      }),
    ];
    const t = tokensOf(rows);
    if (!t.enabled) throw new Error("expected tokens");
    const priced = pricedFit(rows, {
      ...options,
      gatedClassifiers: new Set(),
      prices: { pricer: () => undefined, asOf: "2026-10-10" },
    });
    expect(t.cache_share).toBe(600 / 1000);
    expect(priced.cache?.hit_share).toBe(t.cache_share);
  });

  it("skips a future-dated row and a model that is not a string", () => {
    const t = tokensOf([
      use("a", "2026-10-13"),
      use("b", "2026-10-25"),
      use("c", "2026-10-13", { model: 5 }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.sessions).toBe(1);
  });

  it("counts only Claude Code rows", () => {
    const t = tokensOf([use("a", "2026-10-13"), use("b", "2026-10-13", { ai_tool: "codex" })]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.sessions).toBe(1);
  });

  it("orders equal-output models by name", () => {
    const t = tokensOf([
      use("a", "2026-10-13", { model: "claude-sonnet-5-5" }),
      use("a", "2026-10-13", { model: "claude-opus-5-5" }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.by_model.map((m) => m.model)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
  });

  it("counts only session_token_usage rows", () => {
    const t = tokensOf([
      use("a", "2026-10-13"),
      use("a", "2026-10-13", { event: "prompt_submitted", output_tokens: 999 }),
    ]);
    if (!t.enabled) throw new Error("expected tokens");
    expect(t.by_model[0].output).toBe(40);
  });

  it("builds the same report for the same events", () => {
    const rows = [use("a", "2026-10-13"), use("b", "2026-10-14", { from_subagent: true })];
    expect(JSON.stringify(buildLocalReport(rows, options))).toBe(
      JSON.stringify(buildLocalReport([...rows].reverse(), options)),
    );
  });
});
