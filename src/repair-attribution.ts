import { foldSession, type LabelSignalOptions, timedRows } from "./judgement.js";
import { type ModelFitUnavailable, sessionFit, type Verdict } from "./model-fit.js";
import { bySession, isoDay } from "./repertoire.js";

/** Why a repair-heavy session needed its repairs, told apart from facts already held. */
export type RepairReading = "context" | "model" | "task_difficulty";

/**
 * `sessions` is every repair-heavy session in the window. `unread` is the part of it with no
 * reading, so `split` and `unread` add up to `sessions`: a session outside every row of the
 * reading table gets no reading rather than a default one, and so does one with no model verdict
 * to compare the work against.
 */
export interface RepairAttribution {
  sessions: number;
  split: Record<RepairReading, number>;
  unread: number;
}

const MIN_REPAIRS = 2;
const REPAIR_HEAVY_PERCENT = 25;
const LOW_CONTEXT_PERCENT = 15;
const OPEN_ENDED_PERCENT = 50;

const isRepairHeavy = (repairs: number, labeled: number): boolean =>
  repairs >= MIN_REPAIRS && repairs * 100 >= labeled * REPAIR_HEAVY_PERCENT;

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
 * Repair-heavy sessions by reading, from prompt labels under the caller's gated classifier
 * versions and the model-fit verdict. A session with a prompt no gated classifier labeled or
 * sized gets no reading, since that prompt could have changed the verdict. An empty denominator
 * is a reason, never a zero.
 */
export function repairAttribution(
  rows: readonly unknown[],
  options: LabelSignalOptions,
): RepairAttribution | ModelFitUnavailable {
  const since = isoDay(new Date(options.today.getTime() - options.days * 86_400_000));
  const sessions = bySession(timedRows(rows)).flatMap((events) => {
    const fold = foldSession(events, options.gatedClassifiers);
    return fold.day >= since ? [{ events, fold }] : [];
  });
  if (!sessions.some((s) => s.fold.labeled > 0)) return { reason: "needs_classifier_gate" };

  const heavy = sessions.filter((s) => isRepairHeavy(s.fold.repairs, s.fold.labeled));
  if (heavy.length === 0) return { reason: "insufficient_data" };
  const split: Record<RepairReading, number> = { context: 0, model: 0, task_difficulty: 0 };
  let usage = false;
  for (const { events, fold } of heavy) {
    const { verdict, hasUsage } = sessionFit(events, options.gatedClassifiers);
    usage ||= hasUsage;
    const read = verdict && reading(fold, verdict);
    if (read) split[read]++;
  }
  if (!usage) return { reason: "no_usage" };
  const read = split.context + split.model + split.task_difficulty;
  return { sessions: heavy.length, split, unread: heavy.length - read };
}
