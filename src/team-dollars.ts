import { CLASSES, foldFit, type ModelClass, type SessionFit, verdictOf } from "./model-fit.js";
import {
  BASIS,
  candidates,
  cents,
  costOf,
  type PriceOptions,
  type Pricer,
  safe,
  total,
} from "./priced.js";
import { field, isoDay, type Timed } from "./repertoire.js";

export interface ClassCount {
  class: ModelClass;
  sessions: number;
}

export interface DollarCoverage {
  complete: number;
  incomplete: number;
  no_telemetry: number;
  unpriced: number;
}

export type DollarSavings =
  | {
      enabled: true;
      basis: string;
      coverage: DollarCoverage;
      /** These three are absent when no session is complete. */
      opportunity?: number;
      spend?: number;
      distribution?: { actual: ClassCount[]; as_sized: ClassCount[] };
    }
  | { enabled: false; reason: "insufficient_data" | "not_implemented"; basis: string };

interface Priced {
  spend: number;
  opportunity: number;
  actual: ModelClass;
  asSized: ModelClass;
}

type Reading = Priced | Exclude<keyof DollarCoverage, "complete">;

// The buckets are tried in this order, so a gap in what arrived is reported before one in the
// caller's prices.
function read(s: SessionFit, pricer: Pricer): Reading {
  if (!s.hasUsage) return "no_telemetry";
  if (!s.sized || s.widest === undefined) return "incomplete";
  const verdict = verdictOf(s);
  const spend = costOf(s, pricer);
  if (verdict === undefined || spend === undefined) return "unpriced";
  let opportunity = 0;
  if (verdict === "over_provisioned") {
    // The first candidate is the class the work was sized for, priced high as `pricedFit` does.
    const cheaper = pricer(candidates(s)[0], s.day, total(s.tokens.values()), "high");
    if (cheaper === undefined) return "unpriced";
    opportunity = spend - cheaper;
  }
  return {
    spend,
    opportunity,
    actual: CLASSES[s.ranks.reduce((a, b) => Math.max(a, b))],
    asSized: CLASSES[s.widest],
  };
}

const byClass = (of: ModelClass[]): ClassCount[] =>
  CLASSES.flatMap((c) => {
    const sessions = of.filter((x) => x === c).length;
    return sessions ? [{ class: c, sessions }] : [];
  });

/**
 * The model-fit gap across the team in dollars, always beside how much of the team's work it covers.
 * It is handed named developers only, so no figure and no availability here depends on a withheld
 * one.
 */
export function dollarSavings(
  histories: Timed[][][],
  {
    days,
    today,
    gatedClassifiers,
    prices,
  }: { days: number; today: Date; gatedClassifiers: ReadonlySet<string>; prices?: PriceOptions },
): DollarSavings {
  if (!prices) return { enabled: false, reason: "not_implemented", basis: BASIS };
  const since = isoDay(new Date(today.getTime() - days * 86_400_000));
  const pricer = safe(prices.pricer);
  // A session with no prompt has no work to size.
  const readings = histories
    .flat()
    .filter((events) => events.some((t) => field(t.row, "event") === "prompt_submitted"))
    .map((events) => foldFit(events, gatedClassifiers))
    .filter((s) => s.day >= since)
    .map((s) => read(s, pricer));
  if (readings.length === 0) return { enabled: false, reason: "insufficient_data", basis: BASIS };

  const complete = readings.filter((r) => typeof r !== "string");
  const gap = (name: Reading) => readings.filter((r) => r === name).length;
  const coverage = {
    complete: complete.length,
    incomplete: gap("incomplete"),
    no_telemetry: gap("no_telemetry"),
    unpriced: gap("unpriced"),
  };
  if (complete.length === 0) return { enabled: true, basis: BASIS, coverage };
  const sum = (key: "spend" | "opportunity") => cents(complete.reduce((n, r) => n + r[key], 0));
  return {
    enabled: true,
    basis: BASIS,
    coverage,
    opportunity: sum("opportunity"),
    spend: sum("spend"),
    distribution: {
      actual: byClass(complete.map((r) => r.actual)),
      as_sized: byClass(complete.map((r) => r.asSized)),
    },
  };
}
