import { type LabelSignalOptions, timedRows } from "./judgement.js";
import {
  CANDIDATE_MODELS,
  CLASSES,
  foldFit,
  judgedVerdict,
  largestRank,
  type ModelClass,
  recommendedClass,
  SCOPES,
  type SessionFit,
  type TaskScope,
  type TokenCounts,
} from "./model-fit.js";
import { bySession, field, isoDay } from "./repertoire.js";

export type { TokenCounts } from "./model-fit.js";

/**
 * Which end of a tiered price to answer with: the lowest tier or the highest. A total cannot say
 * which tier each request hit, so a model priced by tier is bounded, not known. An untiered model
 * answers the same for both.
 */
export type PriceBound = "low" | "high";

/**
 * What a model's tokens cost in USD on a day, within the bound asked for, or undefined when it
 * cannot say: a model it has no price for. A price must be a finite number; anything else is
 * treated as no price. The caller owns the price data, so core depends on none.
 */
export type Pricer = (
  model: string,
  day: string,
  tokens: TokenCounts,
  bound: PriceBound,
) => number | undefined;

export interface PriceOptions {
  pricer: Pricer;
  /** The day the caller's prices were current, `YYYY-MM-DD`. */
  asOf: string;
}

export const BASIS = "API list-price equivalent, estimated upper bound";

const STALE_AFTER_DAYS = 45;

export interface PricedFit {
  basis: string;
  /**
   * The sessions model fit judges, by the class their largest scope was worth. No price is
   * needed. A class with no session has no row, and the key is omitted when none was judged.
   */
  sessions_by_recommended_class?: ClassCount[];
  /**
   * Sessions judged over-provisioned that also ran at `xhigh` or `max` effort on any event. No
   * price is needed. Omitted when no session in the window records an effort, so 0 is measured.
   */
  effort_suggestions?: number;
  /**
   * Per cheaper model that would have been enough, and only where it saves money. What ran is
   * priced at its lowest tier and the cheaper model at its highest, so a saving on a tiered model
   * is a lower bound: the real one is at least this much. `sessions` counts every session netted
   * in, including one whose own saving was negative.
   */
  savings: { model: string; usd: number; sessions: number }[];
  /** Sessions with a cheaper model that would have been enough, where the pricer could not price what ran or any candidate. */
  unpriced: number;
  /**
   * Over the sessions whose usage rows all carry an input, cache read and cache write count; one
   * without is left out, since a missing count would read as zero. `hit_share` is reads over input, reads
   * and writes. Omitted when no session is left.
   */
  cache?: { hit_share?: number; share_of_cost?: number };
  scope_distribution?: { scope: TaskScope; prompts: number }[];
  price_data: { as_of: string; stale: boolean };
}

export interface ClassCount {
  class: ModelClass;
  sessions: number;
}

const ZERO: TokenCounts = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
// A pricer is caller code: a throw, a negative or a figure that is not finite is no price, never a
// total that reads as real or takes the whole report down.
export const safe =
  (pricer: Pricer): Pricer =>
  (...args) => {
    try {
      const usd = pricer(...args);
      return usd !== undefined && Number.isFinite(usd) && usd >= 0 ? usd : undefined;
    } catch {
      return undefined;
    }
  };
export const cents = (n: number): number => Math.round(n * 100) / 100;

export function total(tokens: Iterable<TokenCounts>): TokenCounts {
  const sum = { ...ZERO };
  for (const t of tokens) {
    sum.input += t.input;
    sum.output += t.output;
    sum.cache_read += t.cache_read;
    sum.cache_write += t.cache_write;
  }
  return sum;
}

// Undefined as soon as one model cannot be priced, since a partial sum reads as a real total.
export function costOf(
  s: SessionFit,
  pricer: Pricer,
  pick: (t: TokenCounts) => TokenCounts = (t) => t,
): number | undefined {
  let usd = 0;
  for (const [model, tokens] of s.tokens) {
    const part = pricer(model, s.day, pick(tokens), "low");
    if (part === undefined) return undefined;
    usd += part;
  }
  return usd;
}

const cacheOnly = (t: TokenCounts): TokenCounts => ({
  ...ZERO,
  cache_read: t.cache_read,
  cache_write: t.cache_write,
});

// The classes a session could have run on instead: below the biggest model it used, and no lower
// than its work needed. Only a session whose every prompt is sized and every model has a class has
// either bound.
function candidates(s: SessionFit): string[] {
  if (!s.sized || s.widest === undefined || s.offTable || s.tokens.size === 0) return [];
  return CLASSES.slice(s.widest, largestRank(s)).map((c) => CANDIDATE_MODELS[c]);
}

function savingsOf(sessions: SessionFit[], pricer: Pricer) {
  const byModel = new Map<string, { usd: number; sessions: number }>();
  let unpriced = 0;
  for (const s of sessions) {
    const options = candidates(s);
    if (options.length === 0) continue;
    const actual = costOf(s, pricer);
    const tokens = total(s.tokens.values());
    const costs = options.map((model) => ({ model, usd: pricer(model, s.day, tokens, "high") }));
    const known = costs.flatMap((c) =>
      c.usd === undefined ? [] : [{ model: c.model, usd: c.usd }],
    );
    if (actual === undefined || known.length < costs.length) {
      unpriced++;
      continue;
    }
    // Netted across sessions: a session whose saving is negative still counts, so the total is a
    // floor of the real one and not the sum of the sessions that happened to look good.
    for (const { model, usd } of known) {
      const acc = byModel.get(model) ?? { usd: 0, sessions: 0 };
      acc.usd += actual - usd;
      acc.sessions++;
      byModel.set(model, acc);
    }
  }
  const order = CLASSES.map((c) => CANDIDATE_MODELS[c]);
  const savings = order.flatMap((model) => {
    const acc = byModel.get(model);
    const usd = acc && cents(acc.usd);
    return acc && usd !== undefined && usd > 0 ? [{ model, usd, sessions: acc.sessions }] : [];
  });
  return { savings, unpriced };
}

// Each share is rebuilt from summed tokens, since an average of per-session shares would weigh a
// short session like a long one. A share with no denominator is left out, not zeroed.
function cacheOf(all: SessionFit[], pricer: Pricer): PricedFit["cache"] {
  const sessions = all.filter((s) => s.countsComplete);
  const t = total(sessions.flatMap((s) => [...s.tokens.values()]));
  let cacheUsd = 0;
  let totalUsd = 0;
  for (const s of sessions) {
    const all = costOf(s, pricer);
    const cache = costOf(s, pricer, cacheOnly);
    if (all === undefined || cache === undefined) continue;
    totalUsd += all;
    cacheUsd += cache;
  }
  const out: NonNullable<PricedFit["cache"]> = {};
  const prompted = t.input + t.cache_read + t.cache_write;
  if (prompted > 0) out.hit_share = t.cache_read / prompted;
  if (totalUsd > 0) out.share_of_cost = Math.min(cacheUsd / totalUsd, 1);
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Sessions per class, smallest class first; a class with none has no row. */
export const byClass = (of: (ModelClass | undefined)[]): ClassCount[] =>
  CLASSES.flatMap((cls) => {
    const sessions = of.filter((c) => c === cls).length;
    return sessions ? [{ class: cls, sessions }] : [];
  });

function classesOf(all: SessionFit[]): PricedFit["sessions_by_recommended_class"] {
  const out = byClass(all.map(recommendedClass));
  return out.length > 0 ? out : undefined;
}

// Over-provisioned is what says the work did not call for the effort, so no second rule can
// disagree with model fit.
function effortOf(all: SessionFit[]): number | undefined {
  if (!all.some((s) => s.hasEffort)) return undefined;
  return all.filter((s) => s.highEffort && judgedVerdict(s) === "over_provisioned").length;
}

// Counted per prompt, on the day it was asked: a scope is a fact about one prompt, so a long session
// that began before the window still contributes the prompts it asked inside it.
function scopesOf(
  rows: readonly unknown[],
  since: string,
  gated: ReadonlySet<string>,
): PricedFit["scope_distribution"] {
  const counts = new Map<TaskScope, number>();
  for (const { row, day } of timedRows(rows)) {
    if (day < since || field(row, "event") !== "prompt_submitted") continue;
    const version = field(row, "classifier_version");
    const scope = SCOPES.find((s) => s === field(row, "task_scope"));
    if (!version || !gated.has(version) || !scope) continue;
    counts.set(scope, (counts.get(scope) ?? 0) + 1);
  }
  const out = SCOPES.flatMap((scope) => {
    const prompts = counts.get(scope);
    return prompts ? [{ scope, prompts }] : [];
  });
  return out.length > 0 ? out : undefined;
}

function priceData(asOf: string, today: Date): PricedFit["price_data"] {
  const at = Date.parse(`${asOf}T00:00:00Z`);
  const age = (Date.parse(`${isoDay(today)}T00:00:00Z`) - at) / 86_400_000;
  return { as_of: asOf, stale: !(age >= 0 && age <= STALE_AFTER_DAYS) };
}

/**
 * Model fit in dollars: what a cheaper model that was enough would have saved, the class each
 * session's work was worth, where high effort went past it, the cache's share of the work, and the
 * scopes the prompts asked for.
 * Every dollar figure is an API list-price equivalent, an upper bound, since a seat-based plan
 * saves nothing and a cheaper model's own token count is unknowable.
 */
export function pricedFit(
  rows: readonly unknown[],
  options: LabelSignalOptions & { prices: PriceOptions },
): PricedFit {
  const since = isoDay(new Date(options.today.getTime() - options.days * 86_400_000));
  const sessions = bySession(timedRows(rows))
    .map((events) => foldFit(events, options.gatedClassifiers))
    .filter((s) => s.day >= since);
  const { asOf } = options.prices;
  const pricer = safe(options.prices.pricer);
  const used = sessions.filter((s) => s.hasUsage);
  const cache = cacheOf(used, pricer);
  const sessions_by_recommended_class = classesOf(sessions);
  const effort_suggestions = effortOf(sessions);
  const scope_distribution = scopesOf(rows, since, options.gatedClassifiers);
  return {
    basis: BASIS,
    ...(sessions_by_recommended_class && { sessions_by_recommended_class }),
    ...savingsOf(used, pricer),
    ...(effort_suggestions !== undefined && { effort_suggestions }),
    ...(cache && { cache }),
    ...(scope_distribution && { scope_distribution }),
    price_data: priceData(asOf, options.today),
  };
}
