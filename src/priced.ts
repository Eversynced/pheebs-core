import { type LabelSignalOptions, timedRows } from "./judgement.js";
import {
  CANDIDATE_MODELS,
  CLASSES,
  foldFit,
  type SessionFit,
  type TokenCounts,
} from "./model-fit.js";
import { bySession, isoDay } from "./repertoire.js";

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
   * Per cheaper model that would have been enough, and only where it saves money. What ran is
   * priced at its lowest tier and the cheaper model at its highest, so a saving on a tiered model
   * is a lower bound: the real one is at least this much. `sessions` counts every session netted
   * in, including one whose own saving was negative.
   */
  savings: { model: string; usd: number; sessions: number }[];
  /** Sessions with a cheaper model that would have been enough, where the pricer could not price what ran or any candidate. */
  unpriced: number;
  price_data: { as_of: string; stale: boolean };
}

const ZERO: TokenCounts = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
// A pricer is caller code: a throw, a negative or a figure that is not finite is no price, never a
// total that reads as real or takes the whole report down.
const safe =
  (pricer: Pricer): Pricer =>
  (...args) => {
    try {
      const usd = pricer(...args);
      return usd !== undefined && Number.isFinite(usd) && usd >= 0 ? usd : undefined;
    } catch {
      return undefined;
    }
  };
const cents = (n: number): number => Math.round(n * 100) / 100;

function total(tokens: Iterable<TokenCounts>): TokenCounts {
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
function costOf(s: SessionFit, pricer: Pricer): number | undefined {
  let usd = 0;
  for (const [model, tokens] of s.tokens) {
    const part = pricer(model, s.day, tokens, "low");
    if (part === undefined) return undefined;
    usd += part;
  }
  return usd;
}

// The classes a session could have run on instead: below the biggest model it used, and no lower
// than its work needed. Only a session whose every prompt is sized and every model is listed has
// either bound.
function candidates(s: SessionFit): string[] {
  if (!s.sized || s.widest === undefined || s.offTable || s.tokens.size === 0) return [];
  const ran = Math.max(...s.ranks);
  return CLASSES.slice(s.widest, ran).map((c) => CANDIDATE_MODELS[c]);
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

function priceData(asOf: string, today: Date): PricedFit["price_data"] {
  const at = Date.parse(`${asOf}T00:00:00Z`);
  const age = (Date.parse(`${isoDay(today)}T00:00:00Z`) - at) / 86_400_000;
  return { as_of: asOf, stale: !(age >= 0 && age <= STALE_AFTER_DAYS) };
}

/**
 * Model fit in dollars: what a cheaper model that was enough would have saved. Every dollar figure is an API list-price
 * equivalent, an upper bound, since a seat-based plan saves nothing and a cheaper model's own
 * token count is unknowable.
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
  return {
    basis: BASIS,
    ...savingsOf(used, pricer),
    price_data: priceData(asOf, options.today),
  };
}
