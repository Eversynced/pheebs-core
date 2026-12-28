import { type Fold, foldSession, type LabelSignalOptions, timedRows } from "./judgement.js";
import { type ModelFitUnavailable, sessionFit, type Verdict } from "./model-fit.js";
import { bySession, isoDay } from "./repertoire.js";

/** Why a repair-heavy session needed its repairs, told apart from facts already held. */
export type RepairReading = "context" | "model" | "task_difficulty";

/**
 * `sessions` is every session that is repair-heavy even when each unlabeled prompt counts as not a
 * repair. `unread` is the part of it with no reading, so `split` and `unread` add up to `sessions`:
 * a session outside every row of the reading table gets no reading rather than a default one, and
 * so does one with no model verdict to compare the work against. `with_unlabeled` is the sessions
 * left out that would be repair-heavy if their unlabeled prompts were repairs, so the true count of
 * repair-heavy sessions lies between `sessions` and `sessions + with_unlabeled`.
 */
export interface RepairAttribution {
  sessions: number;
  split: Record<RepairReading, number>;
  unread: number;
  with_unlabeled: number;
}

const MIN_REPAIRS = 2;
const REPAIR_HEAVY_PERCENT = 25;
const LOW_CONTEXT_PERCENT = 15;
const OPEN_ENDED_PERCENT = 50;

const isRepairHeavy = (repairs: number, prompts: number): boolean =>
  repairs >= MIN_REPAIRS && repairs * 100 >= prompts * REPAIR_HEAVY_PERCENT;

function reading(
  s: { labeled: number; contextDirection: number; sizing: number; openEnded: number },
  verdict: Verdict,
): RepairReading | undefined {
  if (s.contextDirection * 100 < s.labeled * LOW_CONTEXT_PERCENT) {
    return verdict === "under_powered" ? undefined : "context";
  }
  if (verdict === "under_powered") return "model";
  return s.openEnded * 100 >= s.sizing * OPEN_ENDED_PERCENT ? "task_difficulty" : undefined;
}

/**
 * The counts of a repair block before any reason replaces them. A team sum needs them, because a
 * developer whose own report answers a reason can still have sessions that belong in the total.
 */
export interface RepairCounts {
  counts: RepairAttribution;
  /** Some session in the window has a gated label. */
  labeled: boolean;
  /** Some repair-heavy session has a usage row. */
  usage: boolean;
}

export function repairCounts(rows: readonly unknown[], options: LabelSignalOptions): RepairCounts {
  const since = isoDay(new Date(options.today.getTime() - options.days * 86_400_000));
  const sessions = bySession(timedRows(rows)).flatMap((events) => {
    const fold = foldSession(events, options.gatedClassifiers);
    return fold.day >= since ? [{ events, fold }] : [];
  });
  const prompts = (f: Fold) => f.labeled + f.unlabeled;
  const heavy = sessions.filter((s) => isRepairHeavy(s.fold.repairs, prompts(s.fold)));
  const with_unlabeled = sessions.filter(
    (s) => !heavy.includes(s) && isRepairHeavy(s.fold.repairs + s.fold.unlabeled, prompts(s.fold)),
  ).length;
  const split: Record<RepairReading, number> = { context: 0, model: 0, task_difficulty: 0 };
  let usage = false;
  for (const { events, fold } of heavy) {
    const { verdict, hasUsage } = sessionFit(events, options.gatedClassifiers);
    usage ||= hasUsage;
    const read = verdict && reading(fold, verdict);
    if (read) split[read]++;
  }
  const read = split.context + split.model + split.task_difficulty;
  return {
    counts: { sessions: heavy.length, split, unread: heavy.length - read, with_unlabeled },
    labeled: sessions.some((s) => s.fold.labeled > 0),
    usage,
  };
}

/**
 * Repair-heavy sessions by reading, from prompt labels under the caller's gated classifier
 * versions and the model-fit verdict. A prompt with no gated label carries no signal: it is never a
 * repair, so a session counts as heavy only when it passes the bar without it, and the sessions
 * that would pass with it are reported in `with_unlabeled`. A session with a prompt no gated
 * classifier labeled or sized gets no reading, since that prompt could have changed the verdict. An
 * empty denominator is a reason, never a zero.
 */
export function repairAttribution(
  rows: readonly unknown[],
  options: LabelSignalOptions,
): RepairAttribution | ModelFitUnavailable {
  const { counts, labeled, usage } = repairCounts(rows, options);
  if (!labeled) return { reason: "needs_classifier_gate" };
  if (counts.sessions === 0) return { reason: "insufficient_data" };
  if (!usage) return { reason: "no_usage" };
  return counts;
}
