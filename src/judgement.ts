import {
  bySession,
  field,
  inSession,
  isoDay,
  type Row,
  type Timed,
  TOOL_OUTCOMES,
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
 * Lines, not sessions, are the weight: a session that changed a lot says more about review
 * attention than one that changed a line. `sessions` is the population and `unchallenged` the part
 * of it that shipped unchecked, so a reader can see the share's denominator.
 */
export interface WholesaleAccept extends Signal {
  unit: "share";
  sessions: number;
  unchallenged: number;
}

/** `sessions` is the decided population and `with_pushback` the part of it with a pushback. */
export interface PushbackRate extends Signal {
  unit: "share";
  sessions: number;
  with_pushback: number;
}

export interface RefinementToRepair extends Signal {
  unit: "ratio";
  repairs: number;
  refinements: number;
}

export interface LabelSignals {
  pushback_rate: PushbackRate | Unavailable;
  refinement_to_repair: RefinementToRepair | Unavailable;
  wholesale_accept: WholesaleAccept | Unavailable;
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
  // Kept apart because one unlabeled prompt takes a session out of the pushback share, unless a
  // gated pushback already decides it.
  labeled: number;
  unlabeled: number;
  pushbacks: number;
  repairs: number;
  /** A direction or pushback after a check had passed: the engineer steering past green. */
  refinements: number;
  /** The least tool name seen, so one session is never split between tools. */
  tool: string | undefined;
  edits: number;
  lines: number;
  /** An edit carried a line count: without one, the session has no weight to put in a share. */
  measured: boolean;
  /** A check, passed or failed, after an edit; or a labeled prompt asking for one after an edit. */
  verifiedByTool: boolean;
  verifiedByRequest: boolean;
  lastEditAt: number;
  lastPromptAt: number;
  lastPromptIntent: string | undefined;
}

const isVerify = (row: Row): boolean =>
  TOOL_OUTCOMES.has(field(row, "event") ?? "") &&
  VERIFY_INTENTS.has(field(row, "tool_intent") ?? "");

const isCheck = (row: Row): boolean =>
  isVerify(row) && field(row, "event") === "tool_use_completed";

const isEdit = (row: Row): boolean =>
  field(row, "event") === "tool_use_completed" && field(row, "tool_intent") === "edit";

// Only a plain count weighs anything: a negative, fractional or non-numeric value is not a line count.
function linesOf(row: Row): number | undefined {
  const lines = field(row, "lines_changed") ?? "";
  const count = /^[0-9]+$/.test(lines) ? Number(lines) : undefined;
  return count !== undefined && Number.isSafeInteger(count) ? count : undefined;
}

function countPrompt(fold: Fold, ev: Timed, gated: ReadonlySet<string>, passed: boolean): void {
  const { row } = ev;
  const version = field(row, "classifier_version");
  const intent = field(row, "prompt_intent");
  fold.lastPromptAt = ev.at;
  fold.lastPromptIntent = intent;
  // A version with no intent carries no label. "unclassified" is a class the classifier returns on
  // purpose, so it is a labeled prompt.
  if (!version || !gated.has(version) || !intent) {
    fold.unlabeled++;
    return;
  }
  fold.labeled++;
  if (fold.edits > 0 && field(row, "requests_verification") === "true")
    fold.verifiedByRequest = true;
  if (intent === "pushback") fold.pushbacks++;
  if (intent === "repair") fold.repairs++;
  if (passed && (intent === "direction" || intent === "pushback")) fold.refinements++;
}

const emptyFold = (): Fold => ({
  day: "",
  labeled: 0,
  unlabeled: 0,
  pushbacks: 0,
  repairs: 0,
  refinements: 0,
  tool: undefined,
  edits: 0,
  lines: 0,
  measured: false,
  verifiedByTool: false,
  verifiedByRequest: false,
  lastEditAt: Number.NEGATIVE_INFINITY,
  lastPromptAt: Number.NEGATIVE_INFINITY,
  lastPromptIntent: undefined,
});

// The clearest pushback there is, and one that no prompt label carries.
const isInterrupt = (row: Row): boolean =>
  field(row, "event") === "tool_use_failed" && field(row, "is_interrupt") === "true";

function countTool(fold: Fold, row: Row): void {
  const tool = field(row, "ai_tool");
  if (tool !== undefined && (fold.tool === undefined || tool < fold.tool)) fold.tool = tool;
}

function countEdit(fold: Fold, ev: Timed): void {
  fold.edits++;
  const lines = linesOf(ev.row);
  if (lines !== undefined) {
    fold.lines += lines;
    fold.measured = true;
  }
  fold.lastEditAt = ev.at;
}

// One pass in time order, because a refinement depends on what came before it. Kept apart from
// the signals so a signal that needs another count adds a field here and nothing else.
function foldSession(events: Timed[], gated: ReadonlySet<string>): Fold {
  const fold = emptyFold();
  // The state is "working": a check passed and nothing has failed or changed since.
  let passed = false;
  for (const ev of events) {
    if (ev.day > fold.day) fold.day = ev.day;
    countTool(fold, ev.row);
    if (isInterrupt(ev.row)) fold.pushbacks++;
    if (isEdit(ev.row)) {
      countEdit(fold, ev);
      passed = false;
    } else if (isVerify(ev.row)) {
      if (fold.edits > 0) fold.verifiedByTool = true;
      passed = isCheck(ev.row);
    } else if (field(ev.row, "event") === "prompt_submitted") countPrompt(fold, ev, gated, passed);
  }
  return fold;
}

// A pushback, a repair, a check, or a request for one means someone looked; so does a last word
// that came after the last edit and was not an approval.
const endsQuietly = (s: Fold): boolean =>
  s.labeled + s.unlabeled === 0 ||
  s.lastPromptIntent === "approval" ||
  s.lastPromptAt <= s.lastEditAt;

// Only a session whose every prompt is labeled can say nothing was pushed back or repaired.
const unchallenged = (s: Fold): boolean =>
  s.labeled > 0 &&
  s.unlabeled === 0 &&
  s.pushbacks === 0 &&
  s.repairs === 0 &&
  !s.verifiedByTool &&
  !s.verifiedByRequest &&
  endsQuietly(s);

const decided = (of: Fold[]): Fold[] =>
  of.filter((s) => s.pushbacks > 0 || (s.labeled > 0 && s.unlabeled === 0));

const pushbackShare = (of: Fold[]): number | undefined => {
  const all = decided(of);
  return all.length ? all.filter((s) => s.pushbacks > 0).length / all.length : undefined;
};

const sum = (of: Fold[], key: "repairs" | "refinements"): number =>
  of.reduce((n, s) => n + s[key], 0);

const refinementRatio = (of: Fold[]): number | undefined => {
  const repairs = sum(of, "repairs");
  return repairs ? sum(of, "refinements") / repairs : undefined;
};

const wholesaleShare = (of: Fold[]): number | undefined => {
  const all = of.reduce((n, s) => n + s.lines, 0);
  if (all === 0) return undefined;
  return of.filter(unchallenged).reduce((n, s) => n + s.lines, 0) / all;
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
  const population = decided(sessions);
  return {
    pushback_rate:
      "value" in pushback
        ? {
            ...pushback,
            unit: "share",
            sessions: population.length,
            with_pushback: population.filter((s) => s.pushbacks > 0).length,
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
    wholesale_accept: wholesaleAccept(sessions),
  };
}

/**
 * The share of decided sessions with a pushback, and refinements per repair, both from
 * prompt labels under the caller's gated classifier versions.
 *
 * A prompt with no gated label might have been a pushback, so a session holding one is decided only
 * by a gated pushback, and is otherwise left out of the share rather than counted as clean. The
 * ratio sums over every session with a label, since a refinement or repair that was labeled is a
 * fact whatever the session's other prompts were. An empty denominator is a reason, never a zero.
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
  const sessions = bySession(timed)
    .map((events) => foldSession(events, options.gatedClassifiers))
    .filter((s) => s.day >= since);
  const labeled = sessions.filter((s) => s.labeled > 0);
  if (labeled.length === 0) {
    return {
      pushback_rate: { reason: "needs_classifier_gate" },
      refinement_to_repair: { reason: "needs_classifier_gate" },
      wholesale_accept: { reason: "needs_classifier_gate" },
    };
  }
  return countedSignals(sessions, labeled);
}

// Only Claude Code reports the lines that weigh a session, and a session that reported none is
// left out of the counts too, so they describe the same sessions as the value.
function wholesaleAccept(sessions: Fold[]): WholesaleAccept | Unavailable {
  const accepted = sessions.filter((s) => s.measured && s.tool === "claude_code");
  const share = signal(accepted, "share", wholesaleShare);
  if (!("value" in share)) return share;
  return {
    ...share,
    unit: "share",
    sessions: accepted.length,
    unchallenged: accepted.filter(unchallenged).length,
  };
}
