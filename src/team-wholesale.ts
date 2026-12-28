import { type Fold, foldSession, unchallenged, wholesaleSessions } from "./judgement.js";
import { isoDay, type Timed } from "./repertoire.js";
import { isRepo, type ViewUnavailable } from "./team.js";

export interface UnchallengedCount {
  unchallenged: number;
  total: number;
}

/** A side with nothing in its denominator is left out. */
export interface WindowPair {
  this_window?: UnchallengedCount;
  last_window?: UnchallengedCount;
}

export interface WholesaleWatch {
  enabled: true;
  lines?: WindowPair;
  sessions: WindowPair;
  /** Absent when no labeled session edited anything, so not measured. */
  verification_requested_never_ran?: number;
  /** This window only, most unchallenged lines first, then by name. Absent when empty. */
  by_repo?: ({ codebase: string } & UnchallengedCount)[];
}

interface Read extends Fold {
  codebase: string | undefined;
}

// Text only, so nothing inside a malformed value reaches the report. The least name, so one session
// is never split between repos.
function codebaseOf(session: Timed[]): string | undefined {
  return session
    .flatMap(({ row }) =>
      typeof row.codebase === "string" && isRepo(row.codebase) ? [row.codebase] : [],
    )
    .sort()[0];
}

const sumLines = (of: Fold[]): number => of.reduce((n, s) => n + s.lines, 0);

const lineCount = (of: Fold[]): UnchallengedCount | undefined => {
  const total = sumLines(of);
  return total ? { unchallenged: sumLines(of.filter(unchallenged)), total } : undefined;
};

const sessionCount = (of: Fold[]): UnchallengedCount | undefined =>
  of.length ? { unchallenged: of.filter(unchallenged).length, total: of.length } : undefined;

function pair(
  now: UnchallengedCount | undefined,
  before: UnchallengedCount | undefined,
): WindowPair | undefined {
  if (!now && !before) return undefined;
  return { ...(now && { this_window: now }), ...(before && { last_window: before }) };
}

// Not localeCompare: the order must be the same on every machine.
function byRepo(sessions: Read[]): NonNullable<WholesaleWatch["by_repo"]> {
  const repos = new Map<string, Read[]>();
  for (const s of sessions) {
    if (!s.codebase) continue;
    const list = repos.get(s.codebase);
    if (list) list.push(s);
    else repos.set(s.codebase, [s]);
  }
  return [...repos]
    .flatMap(([codebase, of]) => {
      const count = lineCount(of);
      return count ? [{ codebase, ...count }] : [];
    })
    .sort((a, b) => b.unchallenged - a.unchallenged || (a.codebase < b.codebase ? -1 : 1));
}

/**
 * Unchallenged AI output across the team, this window against the one before. It is handed named
 * developers only, so no figure and no availability here depends on a withheld one.
 */
export function wholesaleWatch(
  histories: Timed[][][],
  {
    days,
    today,
    gatedClassifiers,
  }: { days: number; today: Date; gatedClassifiers: ReadonlySet<string> },
): WholesaleWatch | ViewUnavailable {
  const dayBack = (n: number) => isoDay(new Date(today.getTime() - n * 86_400_000));
  // The window runs from `days` back through today, so the one before is a day longer than `days`.
  const since = dayBack(days);
  const beforeSince = dayBack(2 * days + 1);

  const developers = histories.map((history) => {
    const read = history.map((events) => ({
      ...foldSession(events, gatedClassifiers),
      codebase: codebaseOf(events),
    }));
    const current = read.filter((s) => s.day >= since);
    return {
      edited: current.filter((s) => s.edits > 0 && s.labeled > 0),
      now: wholesaleSessions(current),
      before: wholesaleSessions(read.filter((s) => s.day >= beforeSince && s.day < since)),
    };
  });
  const edited = developers.flatMap((d) => d.edited);
  const now = developers.flatMap((d) => d.now);
  const before = developers.flatMap((d) => d.before);

  const thisWindow = sessionCount(now);
  if (!thisWindow) return { enabled: false, reason: "insufficient_data" };
  const lines = pair(lineCount(now), lineCount(before));
  const lastWindow = sessionCount(before);
  const repos = byRepo(now);
  return {
    enabled: true,
    ...(lines && { lines }),
    sessions: { this_window: thisWindow, ...(lastWindow && { last_window: lastWindow }) },
    ...(edited.length > 0 && {
      verification_requested_never_ran: edited.filter(
        (s) => s.verifiedByRequest && !s.verifiedByTool,
      ).length,
    }),
    ...(repos.length > 0 && { by_repo: repos }),
  };
}
