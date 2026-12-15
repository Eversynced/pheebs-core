import {
  bySession,
  field,
  inSession,
  isoDay,
  type Row,
  type Timed,
  VERIFY_INTENTS,
  weekOf,
} from "./repertoire.js";

/** `trend` is omitted under two weekly points. */
export interface Signal {
  value: number;
  unit: "share" | "ratio";
  trend?: number[];
}

/**
 * Why a signal is missing, never rendered as zero.
 * - needs_classifier_gate: no prompt in the window carries a label under a gated classifier version.
 * - insufficient_data: labels exist, but the signal's denominator is empty (for example no repair
 *   at all, which has no finite refinement-to-repair ratio).
 */
export type LabelSignalReason = "needs_classifier_gate" | "insufficient_data";
export interface Unavailable {
  reason: LabelSignalReason;
}

/**
 * `sessions` is every session with a prompt, `with_pushback` the part of it with a gated pushback,
 * and `with_unlabeled` the part with at least one prompt that carries no gated label. An unlabeled
 * prompt counts as no pushback, so the rate can only read low, by at most `with_unlabeled` sessions.
 */
export interface PushbackRate extends Signal {
  unit: "share";
  sessions: number;
  with_pushback: number;
  with_unlabeled: number;
}

export interface RefinementToRepair extends Signal {
  unit: "ratio";
  repairs: number;
  refinements: number;
}

export interface LabelSignals {
  pushback_rate: PushbackRate | Unavailable;
  refinement_to_repair: RefinementToRepair | Unavailable;
}

export interface LabelSignalOptions {
  /** Whole days, at least 1. A session belongs to the day it ended on and is read whole. */
  days: number;
  /** Passed in so the same events always give the same answer. */
  today: Date;
  /**
   * Classifier versions whose labels count. The caller owns the list: core holds no opinion on
   * which classifier is trustworthy. A label under any other version, or none, is unlabeled.
   */
  gatedClassifiers: ReadonlySet<string>;
}

interface Fold {
  day: string;
  labeled: number;
  unlabeled: number;
  pushbacks: number;
  repairs: number;
  /** A direction or pushback after a check had passed: the engineer steering past green. */
  refinements: number;
}

const isCheck = (row: Row): boolean =>
  field(row, "event") === "tool_use_completed" &&
  VERIFY_INTENTS.has(field(row, "tool_intent") ?? "");

const breaksPass = (row: Row): boolean => {
  const intent = field(row, "tool_intent") ?? "";
  if (field(row, "event") === "tool_use_failed") return VERIFY_INTENTS.has(intent);
  return field(row, "event") === "tool_use_completed" && intent === "edit";
};

function countPrompt(fold: Fold, row: Row, gated: ReadonlySet<string>, passed: boolean): void {
  const version = field(row, "classifier_version");
  const intent = field(row, "prompt_intent");
  // A version with no intent carries no label. "unclassified" is a class the classifier returns on
  // purpose, so it is a labeled prompt.
  if (!version || !gated.has(version) || !intent) {
    fold.unlabeled++;
    return;
  }
  fold.labeled++;
  if (intent === "pushback") fold.pushbacks++;
  if (intent === "repair") fold.repairs++;
  if (passed && (intent === "direction" || intent === "pushback")) fold.refinements++;
}

// One pass in time order, because a refinement depends on what came before it. Kept apart from
// the signals so a signal that needs another count adds a field here and nothing else.
function foldSession(events: Timed[], gated: ReadonlySet<string>): Fold {
  const fold: Fold = {
    day: "",
    labeled: 0,
    unlabeled: 0,
    pushbacks: 0,
    repairs: 0,
    refinements: 0,
  };
  let passed = false;
  for (const { row, day } of events) {
    if (day > fold.day) fold.day = day;
    if (isCheck(row)) passed = true;
    else if (breaksPass(row)) passed = false;
    if (field(row, "event") === "prompt_submitted") countPrompt(fold, row, gated, passed);
  }
  return fold;
}

const pushbackShare = (of: Fold[]): number | undefined =>
  of.length ? of.filter((s) => s.pushbacks > 0).length / of.length : undefined;

const sum = (of: Fold[], key: "repairs" | "refinements"): number =>
  of.reduce((n, s) => n + s[key], 0);

const refinementRatio = (of: Fold[]): number | undefined => {
  const repairs = sum(of, "repairs");
  return repairs ? sum(of, "refinements") / repairs : undefined;
};

function signal(
  of: Fold[],
  unit: Signal["unit"],
  measure: (of: Fold[]) => number | undefined,
): Signal | Unavailable {
  const value = measure(of);
  if (value === undefined) return { reason: "insufficient_data" };
  const weeks = new Map<string, Fold[]>();
  for (const s of of) {
    const week = weekOf(s.day);
    weeks.set(week, [...(weeks.get(week) ?? []), s]);
  }
  const trend = [...weeks.keys()]
    .sort()
    .map((w) => measure(weeks.get(w) as Fold[]))
    .filter((v): v is number => v !== undefined);
  return { value, unit, ...(trend.length >= 2 && { trend }) };
}

function countedSignals(sessions: Fold[], labeled: Fold[]): LabelSignals {
  const pushback = signal(sessions, "share", pushbackShare);
  const refinement = signal(labeled, "ratio", refinementRatio);
  return {
    pushback_rate:
      "value" in pushback
        ? {
            ...pushback,
            unit: "share",
            sessions: sessions.length,
            with_pushback: sessions.filter((s) => s.pushbacks > 0).length,
            with_unlabeled: sessions.filter((s) => s.unlabeled > 0).length,
          }
        : pushback,
    refinement_to_repair:
      "value" in refinement
        ? {
            ...refinement,
            unit: "ratio",
            repairs: sum(labeled, "repairs"),
            refinements: sum(labeled, "refinements"),
          }
        : refinement,
  };
}

/**
 * The share of sessions with a pushback, and refinements per repair, both from prompt labels under
 * the caller's gated classifier versions.
 *
 * A prompt with no gated label carries no signal: it is not a pushback. Every session with a prompt
 * is in the share, so the value is a lower bound, and `with_unlabeled` says how many sessions could
 * hold the missing part. The ratio sums over every session with a label, since a refinement or
 * repair that was labeled is a fact whatever the session's other prompts were. An empty denominator
 * is a reason, never a zero.
 */
export function labelSignals(rows: readonly unknown[], options: LabelSignalOptions): LabelSignals {
  const since = isoDay(new Date(options.today.getTime() - options.days * 86_400_000));

  const timed: Timed[] = [];
  for (const value of rows) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const row = value as Row;
    const at = Date.parse(field(row, "timestamp") ?? "");
    if (Number.isFinite(at) && inSession(row)) timed.push({ row, at, day: isoDay(new Date(at)) });
  }

  // A session belongs to the day it ended on, and it is read whole, even where it began earlier.
  const inWindow = bySession(timed)
    .map((events) => foldSession(events, options.gatedClassifiers))
    .filter((s) => s.day >= since);
  const labeled = inWindow.filter((s) => s.labeled > 0);
  // A session with no prompt has nothing to push back on.
  const sessions = inWindow.filter((s) => s.labeled + s.unlabeled > 0);
  if (labeled.length === 0) {
    return {
      pushback_rate: { reason: "needs_classifier_gate" },
      refinement_to_repair: { reason: "needs_classifier_gate" },
    };
  }
  return countedSignals(sessions, labeled);
}
