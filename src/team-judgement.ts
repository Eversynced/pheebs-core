import { timedRows } from "./judgement.js";
import type { PriceOptions } from "./priced.js";
import { type RepairAttribution, type RepairCounts, repairCounts } from "./repair-attribution.js";
import { bySession, isoDay, type Timed, weekOf } from "./repertoire.js";
import { buildLocalReport } from "./report.js";
import type { TeamEvents, TeamOptions, ViewUnavailable } from "./team.js";
import { type DollarSavings, dollarSavings } from "./team-dollars.js";
import { type WholesaleWatch, wholesaleWatch } from "./team-wholesale.js";
import type { JudgementSignals } from "./types.js";

export interface TeamJudgementOptions extends TeamOptions {
  /** Whole days, at least 1, as the developer's own report reads them. */
  days: number;
  /** Classifier versions whose labels count. The caller owns the list. */
  gatedClassifiers: ReadonlySet<string>;
  /** Prices for `dollar_savings`; absent means that view is not implemented. */
  prices?: PriceOptions;
}

/** The five columns of signals by engineer and the lines of median movement, in this order. */
export type SignalKey =
  | "verification_coverage"
  | "pushback_rate"
  | "refinement_to_repair"
  | "wholesale_accept"
  | "model_fit";

export interface SignalValue {
  key: SignalKey;
  value: number;
}

/**
 * Named developers as rows, the median last. A withheld developer is neither a row nor in the
 * median; `engineers_withheld` counts every withheld one, with a session in the window or without,
 * so `days` does not move the count.
 */
export interface SignalsByEngineer {
  enabled: true;
  signals: { key: SignalKey; unit: "share" | "ratio" }[];
  engineers: { developer: string; signals: SignalValue[] }[];
  /** Only keys with at least three named values; empty, never zeros, when none has. */
  median: SignalValue[];
  engineers_named: number;
  engineers_withheld: number;
}

/** Weekly team medians per signal; a week with fewer than three named values is skipped. */
export interface MedianMovement {
  enabled: true;
  signals: { key: SignalKey; unit: "share" | "ratio"; trend: number[] }[];
}

/**
 * The repair attribution counts of named developers, summed, including those of a developer whose
 * own report answers a reason. A withheld developer adds nothing.
 */
export type TeamRepairAttribution = { enabled: true } & RepairAttribution;

export interface TeamJudgementSection {
  enabled: true;
  signals_by_engineer: SignalsByEngineer | ViewUnavailable;
  median_movement: MedianMovement | ViewUnavailable;
  wholesale_watch: WholesaleWatch | ViewUnavailable;
  dollar_savings: DollarSavings;
  repair_attribution: TeamRepairAttribution | ViewUnavailable;
}

/**
 * The team's `judgement_signals` section over `days`, each developer read by the same rules as
 * their own report. Consent is the caller's: call this only for a team whose prompts may be read.
 */
export function teamJudgement(
  events: TeamEvents,
  options: TeamJudgementOptions,
): TeamJudgementSection {
  const { days, today, gatedClassifiers, withheld } = options;
  const report = { days, today, gatedClassifiers };
  const since = isoDay(new Date(today.getTime() - days * 86_400_000));
  const developers = [...events.keys()].sort().map((handle): Developer => {
    const rows = events.get(handle) ?? [];
    const history = bySession(timedRows(rows));
    return {
      handle,
      withheld: withheld(handle),
      signals: buildLocalReport(rows, report).sections.judgement_signals,
      repair: repairCounts(rows, report),
      sessions: history.filter((s) => endDay(s) >= since),
      history,
    };
  });
  const named = developers.filter((d) => !d.withheld);
  return {
    enabled: true,
    signals_by_engineer: signalsByEngineer(developers),
    median_movement: medianMovement(named, report),
    wholesale_watch: wholesaleWatch(
      named.map((d) => d.history),
      options,
    ),
    dollar_savings: dollarSavings(
      named.map((d) => d.history),
      options,
    ),
    repair_attribution: teamRepair(named),
  };
}

const UNITS = {
  verification_coverage: "share",
  pushback_rate: "share",
  refinement_to_repair: "ratio",
  wholesale_accept: "share",
  model_fit: "share",
} as const satisfies Record<SignalKey, "share" | "ratio">;
const KEYS = Object.keys(UNITS) as SignalKey[];

const MIN_MEDIAN_VALUES = 3;
const UNAVAILABLE: ViewUnavailable = { enabled: false, reason: "insufficient_data" };

interface Developer {
  handle: string;
  withheld: boolean;
  signals: JudgementSignals;
  repair: RepairCounts;
  /** Sessions that ended in the window, each in time order. */
  sessions: Timed[][];
  /** Every session, for the views that compare windows. */
  history: Timed[][];
}

// The day a developer's own report dates a session by; sessions are sorted by time.
const endDay = (session: Timed[]): string => session[session.length - 1].day;

function cellsOf(signals: JudgementSignals): SignalValue[] {
  return KEYS.flatMap((key) => {
    const value = signals[key]?.value;
    return value === undefined ? [] : [{ key, value }];
  });
}

function median(values: number[]): number | undefined {
  if (values.length < MIN_MEDIAN_VALUES) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function medians(rows: SignalValue[][]): SignalValue[] {
  return KEYS.flatMap((key) => {
    const value = median(
      rows.flatMap((row) => row.filter((c) => c.key === key).map((c) => c.value)),
    );
    return value === undefined ? [] : [{ key, value }];
  });
}

function signalsByEngineer(developers: Developer[]): SignalsByEngineer | ViewUnavailable {
  const engineers = developers
    .filter((d) => !d.withheld)
    .map((d) => ({ developer: d.handle, signals: cellsOf(d.signals) }))
    .filter((e) => e.signals.length > 0);
  if (engineers.length === 0) return UNAVAILABLE;
  return {
    enabled: true,
    signals: KEYS.map((key) => ({ key, unit: UNITS[key] })),
    engineers,
    median: medians(engineers.map((e) => e.signals)),
    engineers_named: engineers.length,
    engineers_withheld: developers.filter((d) => d.withheld).length,
  };
}

function byWeek(sessions: Timed[][]): Map<string, Timed[]> {
  const weeks = new Map<string, Timed[]>();
  for (const s of sessions) {
    const week = weekOf(endDay(s));
    const events = weeks.get(week);
    if (events) events.push(...s);
    else weeks.set(week, [...s]);
  }
  return weeks;
}

function medianMovement(
  named: Developer[],
  report: Pick<TeamJudgementOptions, "days" | "today" | "gatedClassifiers">,
): MedianMovement | ViewUnavailable {
  const weeks = new Map<string, SignalValue[][]>();
  for (const { sessions } of named) {
    for (const [week, events] of byWeek(sessions)) {
      const rows = events.map((t) => t.row);
      const cells = cellsOf(buildLocalReport(rows, report).sections.judgement_signals);
      weeks.set(week, [...(weeks.get(week) ?? []), cells]);
    }
  }
  const weekly = [...weeks.keys()].sort().map((week) => medians(weeks.get(week) ?? []));
  const signals = KEYS.flatMap((key) => {
    const trend = weekly.flatMap((m) => m.filter((c) => c.key === key).map((c) => c.value));
    return trend.length ? [{ key, unit: UNITS[key], trend }] : [];
  });
  return signals.length ? { enabled: true, signals } : UNAVAILABLE;
}

// Summed over named developers only: whether a withheld one was measured depends on `days`, so any
// rule that counted them would let a reader date their work by moving it. With no gated label among
// the named there is no answer rather than a zero.
function teamRepair(named: Developer[]): TeamRepairAttribution | ViewUnavailable {
  if (!named.some((d) => d.repair.labeled)) return UNAVAILABLE;
  const total: RepairAttribution = {
    sessions: 0,
    split: { context: 0, model: 0, task_difficulty: 0 },
    unread: 0,
    with_unlabeled: 0,
  };
  for (const { repair } of named) {
    total.sessions += repair.counts.sessions;
    total.split.context += repair.counts.split.context;
    total.split.model += repair.counts.split.model;
    total.split.task_difficulty += repair.counts.split.task_difficulty;
    total.unread += repair.counts.unread;
    total.with_unlabeled += repair.counts.with_unlabeled;
  }
  return { enabled: true, ...total };
}
