import { type ClientVersion, isoDay, windowStart } from "./repertoire.js";

/**
 * The oldest day a team report can ask for, counted back from `today`. A caller that refuses a
 * `since` older than 367 days still accepts it when midnight passes mid-fetch.
 */
export const MAX_HISTORY_DAYS = 366;

/** Days back to the first day of the window before the last `days`, both ends counted. */
export const windowBeforeDaysBack = (days: number): number => 2 * days + 1;

/**
 * First UTC day of the events a team report over `days` reads: the earliest of the window before
 * this one (wholesale watch) and the model's 28-day window (repertoire), capped at
 * MAX_HISTORY_DAYS. The caller fetches from it and passes it as `since`.
 */
export function teamSince(days: number, today: Date): string {
  const back = Math.min(windowBeforeDaysBack(days), MAX_HISTORY_DAYS);
  const windowBefore = isoDay(new Date(today.getTime() - back * 86_400_000));
  return [windowBefore, windowStart(today)].sort()[0];
}

/**
 * Each developer's own rows, keyed by the handle the team report names them by. Every key is in the
 * cohort, with rows or with none: a developer with no rows in the window still counts, as
 * insufficient data throughout.
 */
export type TeamEvents = ReadonlyMap<string, readonly unknown[]>;

export interface TeamOptions {
  /** Passed in, never read from a clock, so the same events give the same report. */
  today: Date;
  /**
   * Who is never named, never in a median and never in the repair sum. The caller decides who
   * that is (for example an opted-out developer other than the one asking); core holds no access
   * policy.
   */
  withheld: (developer: string) => boolean;
  /**
   * Whose log was written on Windows, as `windows` says it for a single report. The caller says it
   * because events carry no platform. Defaults to nobody.
   */
  windows?: (developer: string) => boolean;
  /**
   * First UTC day the events cover: what the caller fetched from. The wholesale watch leaves the
   * window before this one out when it starts earlier, rather than read it short.
   */
  since: string;
  /**
   * Each developer's client versions with the day each was first seen, over all their history
   * rather than only the fetched rows, so the 28-day observability check does not depend on how
   * far back the events go. Merged with what the rows show, earliest day winning. Defaults to none.
   */
  clientVersions?: (developer: string) => readonly ClientVersion[];
}

export interface ViewUnavailable {
  enabled: false;
  reason: "insufficient_data";
}

/**
 * Whether figures drawn from these populations give no withheld developer away: each population
 * holds none of them, or at least two, who are then a sum nobody can split. It reads who is in a
 * population and never their values.
 */
export function discloses(
  withheld: (developer: string) => boolean,
  ...populations: Iterable<string>[]
): boolean {
  return populations.every((population) => {
    const hidden = new Set([...population].filter(withheld)).size;
    return hidden !== 1;
  });
}

/** Whether a codebase id names one shared repo: a local folder name can match between strangers. */
export const isRepo = (codebase: string): boolean =>
  codebase !== "" && codebase !== "unknown" && !codebase.startsWith("local/");
