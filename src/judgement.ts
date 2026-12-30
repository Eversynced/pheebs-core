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
 * - needs_classifier_gate: no session in the window has a prompt labeled under a gated classifier
 *   version, so nothing was measured.
 * - insufficient_data: labels exist, but the signal's denominator is empty (for example no repair
 *   at all, which has no finite refinement-to-repair ratio).
 */
export type LabelSignalReason = "needs_classifier_gate" | "insufficient_data";
export interface Unavailable {
  reason: LabelSignalReason;
}

/**
 * Lines, not sessions, are the weight: a session that changed a lot says more about review
 * attention than one that changed a line. `sessions` is the population, `unchallenged` the part of
 * it that shipped unchecked, and `with_unlabeled` the part with at least one prompt that carries no
 * gated label. A session whose prompts all lack a gated label was not measured and is left out; a
 * session with no prompt at all stays in. An unlabeled prompt is never counted as a challenge or a check, so the share can only
 * read high: it is an upper bound.
 */
export interface WholesaleAccept extends Signal {
  unit: "share";
  sessions: number;
  unchallenged: number;
  with_unlabeled: number;
}

/**
 * `sessions` is every session with at least one gated label, `with_pushback` the part of it with a
 * gated pushback, and `with_unlabeled` the part that also has a prompt carrying no gated label. An
 * unlabeled prompt counts as no pushback, so the rate can only read low, by at most `with_unlabeled`
 * sessions.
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

export interface Fold {
  day: string;
  labeled: number;
  unlabeled: number;
  pushbacks: number;
  repairs: number;
  contextDirection: number;
  sizing: number;
  openEnded: number;
  /** A direction or pushback after a check had passed: the engineer steering past green. */
  refinements: number;
  /** The least tool name seen, so one session is never split between tools. */
  tool: string | undefined;
  edits: number;
  lines: number;
  hasCountedLine: boolean;
  /** A check, passed or failed, after an edit; or a labeled prompt asking for one after an edit. */
  verifiedByTool: boolean;
  verifiedByRequest: boolean;
  lastEditAt: number;
  lastPromptAt: number;
  lastPromptIntent: string | undefined;
  lastPromptUnlabeled: boolean;
  interrupts: number;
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

function countShape(fold: Fold, row: Row, intent: string): void {
  if (intent === "context" || intent === "direction") fold.contextDirection++;
  if (intent !== "task" && intent !== "repair") return;
  fold.sizing++;
  if (field(row, "task_scope") === "open_ended") fold.openEnded++;
}

// A version with no intent carries no label. "unclassified" is a class the classifier returns on
// purpose, so it is a labeled prompt.
export function isLabeled(row: Row, gated: ReadonlySet<string>): boolean {
  const version = field(row, "classifier_version");
  return !!version && gated.has(version) && !!field(row, "prompt_intent");
}

function countPrompt(fold: Fold, ev: Timed, gated: ReadonlySet<string>, passed: boolean): void {
  const { row } = ev;
  const intent = field(row, "prompt_intent");
  fold.lastPromptAt = ev.at;
  fold.lastPromptIntent = intent;
  fold.lastPromptUnlabeled = false;
  if (!isLabeled(row, gated) || !intent) {
    fold.unlabeled++;
    fold.lastPromptUnlabeled = true;
    return;
  }
  fold.labeled++;
  if (fold.edits > 0 && field(row, "requests_verification") === "true")
    fold.verifiedByRequest = true;
  if (intent === "pushback") fold.pushbacks++;
  if (intent === "repair") fold.repairs++;
  countShape(fold, row, intent);
  if (passed && (intent === "direction" || intent === "pushback")) fold.refinements++;
}

const emptyFold = (): Fold => ({
  day: "",
  labeled: 0,
  unlabeled: 0,
  pushbacks: 0,
  repairs: 0,
  contextDirection: 0,
  sizing: 0,
  openEnded: 0,
  refinements: 0,
  tool: undefined,
  edits: 0,
  lines: 0,
  hasCountedLine: false,
  verifiedByTool: false,
  verifiedByRequest: false,
  lastEditAt: Number.NEGATIVE_INFINITY,
  lastPromptAt: Number.NEGATIVE_INFINITY,
  lastPromptIntent: undefined,
  lastPromptUnlabeled: false,
  interrupts: 0,
});

const isInterrupt = (row: Row): boolean =>
  field(row, "event") === "tool_use_failed" && field(row, "is_interrupt") === "true";

function countAny(fold: Fold, row: Row): void {
  const tool = field(row, "ai_tool");
  if (tool !== undefined && (fold.tool === undefined || tool < fold.tool)) fold.tool = tool;
  if (isInterrupt(row)) fold.interrupts++;
}

function countEdit(fold: Fold, ev: Timed): void {
  fold.edits++;
  const lines = linesOf(ev.row);
  if (lines !== undefined) {
    fold.lines += lines;
    fold.hasCountedLine = true;
  }
  fold.lastEditAt = ev.at;
}

// One pass in time order, because a refinement depends on what came before it. Kept apart from
// the signals so a signal that needs another count adds a field here and nothing else.
export function foldSession(events: Timed[], gated: ReadonlySet<string>): Fold {
  const fold = emptyFold();
  // The state is "working": a check passed and nothing has failed or changed since.
  let passed = false;
  for (const ev of events) {
    if (ev.day > fold.day) fold.day = ev.day;
    countAny(fold, ev.row);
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

// An unlabeled last word might have been a pushback, but reading it as quiet keeps the share an upper bound.
const lastWordCarriesNoChallenge = (s: Fold): boolean =>
  s.lastPromptUnlabeled || s.lastPromptIntent === "approval";

const endsQuietly = (s: Fold): boolean =>
  lastWordCarriesNoChallenge(s) || s.lastPromptAt <= s.lastEditAt;

export const unchallenged = (s: Fold): boolean =>
  s.pushbacks === 0 &&
  s.interrupts === 0 &&
  s.repairs === 0 &&
  !s.verifiedByTool &&
  !s.verifiedByRequest &&
  endsQuietly(s);

const pushbackShare = (of: Fold[]): number | undefined =>
  of.length ? of.filter((s) => s.pushbacks > 0).length / of.length : undefined;

const sum = (of: Fold[], key: "repairs" | "refinements"): number =>
  of.reduce((n, s) => n + s[key], 0);

const refinementRatio = (of: Fold[]): number | undefined => {
  const repairs = sum(of, "repairs");
  return repairs ? sum(of, "refinements") / repairs : undefined;
};

const sumLines = (of: Fold[]): number => of.reduce((n, s) => n + s.lines, 0);

/** Unchallenged over total AI-written lines; none when there are no lines. */
export const lineCount = (of: Fold[]): { unchallenged: number; total: number } | undefined => {
  const total = sumLines(of);
  return total ? { unchallenged: sumLines(of.filter(unchallenged)), total } : undefined;
};

const wholesaleShare = (of: Fold[]): number | undefined => {
  const lines = lineCount(of);
  return lines && lines.unchallenged / lines.total;
};

/** A value over `of` and its weekly trend; the weeks come from each item's `day`. */
export function signal<T extends { day: string }>(
  of: T[],
  unit: Signal["unit"],
  measure: (of: T[]) => number | undefined,
): Signal | Unavailable {
  const value = measure(of);
  if (value === undefined) return { reason: "insufficient_data" };
  const weeks = new Map<string, T[]>();
  for (const s of of) {
    const week = weekOf(s.day);
    weeks.set(week, [...(weeks.get(week) ?? []), s]);
  }
  const trend = [...weeks.keys()]
    .sort()
    .map((w) => measure(weeks.get(w) as T[]))
    .filter((v): v is number => v !== undefined);
  return { value, unit, ...(trend.length >= 2 && { trend }) };
}

export function timedRows(rows: readonly unknown[]): Timed[] {
  const timed: Timed[] = [];
  for (const value of rows) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const row = value as Row;
    const at = Date.parse(field(row, "timestamp") ?? "");
    if (Number.isFinite(at) && inSession(row)) timed.push({ row, at, day: isoDay(new Date(at)) });
  }
  return timed;
}

function countedSignals(all: Fold[], labeled: Fold[]): LabelSignals {
  const pushback = signal(labeled, "share", pushbackShare);
  const refinement = signal(labeled, "ratio", refinementRatio);
  return {
    pushback_rate:
      "value" in pushback
        ? {
            ...pushback,
            unit: "share",
            sessions: labeled.length,
            with_pushback: labeled.filter((s) => s.pushbacks > 0).length,
            with_unlabeled: labeled.filter((s) => s.unlabeled > 0).length,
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
    wholesale_accept: wholesaleAccept(all),
  };
}

/**
 * The three judgement signals over the sessions that ended in the window: the share with a
 * pushback and refinements per repair, from prompt labels under the caller's gated classifier
 * versions, and the share of changed lines that shipped unchallenged, from labels, checks,
 * interrupts and line counts.
 *
 * A prompt with no gated label carries no signal: it is never a pushback, a repair, a check or a
 * challenge. A session with no gated label at all was not measured, so pushback and refinement leave
 * it out, and wholesale accept does too unless it is silent, with no prompt at all. A partly labeled
 * session stays in, so the pushback rate can only read low and wholesale accept can only read high,
 * and each reports `with_unlabeled`, the sessions that could hold the missing part. An empty
 * denominator is a reason, never a zero.
 */
export function labelSignals(rows: readonly unknown[], options: LabelSignalOptions): LabelSignals {
  const since = isoDay(new Date(options.today.getTime() - options.days * 86_400_000));

  const timed = timedRows(rows);

  // A session belongs to the day it ended on, and it is read whole, even where it began earlier.
  const inWindow = bySession(timed)
    .map((events) => foldSession(events, options.gatedClassifiers))
    .filter((s) => s.day >= since);
  const labeled = inWindow.filter((s) => s.labeled > 0);
  if (labeled.length === 0) {
    return {
      pushback_rate: { reason: "needs_classifier_gate" },
      refinement_to_repair: { reason: "needs_classifier_gate" },
      wholesale_accept: { reason: "needs_classifier_gate" },
    };
  }
  return countedSignals(inWindow, labeled);
}

/**
 * The sessions wholesale accept is read over, out of a window's sessions. None when not one of them
 * has a gated label, since that window was not measured.
 */
export function wholesaleSessions<T extends Fold>(sessions: T[]): T[] {
  if (!sessions.some((s) => s.labeled > 0)) return [];
  return sessions.filter(
    (s) => s.hasCountedLine && s.tool === "claude_code" && (s.labeled > 0 || s.unlabeled === 0),
  );
}

function wholesaleAccept(sessions: Fold[]): WholesaleAccept | Unavailable {
  const accepted = wholesaleSessions(sessions);
  const share = signal(accepted, "share", wholesaleShare);
  if (!("value" in share)) return share;
  return {
    ...share,
    unit: "share",
    sessions: accepted.length,
    unchallenged: accepted.filter(unchallenged).length,
    with_unlabeled: accepted.filter((s) => s.unlabeled > 0).length,
  };
}
