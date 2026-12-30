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
