import { isLabeled } from "./judgement.js";
import {
  atLeast,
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
import type { ReviewPass } from "./types.js";

export type Coverage =
  | { value: number; unit: "share"; trend?: number[] }
  | { reason: "insufficient_data" };

interface Session {
  day: string;
  edited: boolean;
  verified: boolean;
  reviewed: boolean;
  recordsRole: boolean;
}

// The first client to record a sub-agent's role, on every harness. A session from an earlier one,
// or with no version on any row, could not have shown a review, so it is left out of the review
// pass rather than read as unreviewed.
const ROLE_SINCE = "0.8.0";

function recordsRole(events: Timed[]): boolean {
  const versions = events.flatMap(({ row }) => field(row, "version") || []);
  return versions.length > 0 && versions.every((v) => atLeast(v, ROLE_SINCE));
}

function asksForCheck(row: Row, gated: ReadonlySet<string>): boolean {
  return field(row, "requests_verification") === "true" && isLabeled(row, gated);
}

function sessionOf(events: Timed[], gated: ReadonlySet<string>): Session {
  const session: Session = {
    day: "",
    edited: false,
    verified: false,
    reviewed: false,
    recordsRole: recordsRole(events),
  };
  for (const { row, day } of events) {
    if (day > session.day) session.day = day;
    // Only what followed an edit: a check or a review before any change saw nothing the AI wrote.
    if (session.edited) markFollowUp(session, row, gated);
    if (field(row, "event") === "tool_use_completed" && field(row, "tool_intent") === "edit")
      session.edited = true;
  }
  return session;
}

function markFollowUp(session: Session, row: Row, gated: ReadonlySet<string>): void {
  const event = field(row, "event");
  if (TOOL_OUTCOMES.has(event ?? "") && VERIFY_INTENTS.has(field(row, "tool_intent") ?? ""))
    session.verified = true;
  if (event === "prompt_submitted" && asksForCheck(row, gated)) session.verified = true;
  if (event === "subagent_spawned" && field(row, "role") === "review") session.reviewed = true;
}

// A session belongs to the day it ended on, and it is read whole, even where it began earlier.
function editedSessions(
  rows: unknown[],
  days: number,
  today: Date,
  gated: ReadonlySet<string>,
): Session[] {
  const since = isoDay(new Date(today.getTime() - days * 86_400_000));

  const timed: Timed[] = [];
  for (const value of rows) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const row = value as Row;
    const at = Date.parse(field(row, "timestamp") ?? "");
    if (Number.isFinite(at) && inSession(row)) timed.push({ row, at, day: isoDay(new Date(at)) });
  }

  return bySession(timed)
    .map((events) => sessionOf(events, gated))
    .filter((s) => s.edited && s.day >= since);
}

/**
 * Of the sessions with an AI edit, the share where a check followed an edit, read under the
 * definition a backend uses for the same signal, over the same `days` window and weekly trend.
 *
 * A check counts whether the agent ran it or the engineer asked for it. The asking half rests on
 * a prompt label, so it counts only under a classifier version in `gated`, the caller's list, and
 * any other request carries no signal and is ignored. A session verified only by an ignored request
 * reads as unverified, so the share can only read low. Without a gated version the tool half is the
 * whole answer.
 */
export function verificationCoverage(
  rows: unknown[],
  days: number,
  today: Date,
  gated: ReadonlySet<string>,
): Coverage {
  const edited = editedSessions(rows, days, today, gated);
  if (edited.length === 0) return { reason: "insufficient_data" };

  const share = (of: Session[]) => of.filter((s) => s.verified).length / of.length;
  const weeks = new Map<string, Session[]>();
  for (const s of edited) weeks.set(weekOf(s.day), [...(weeks.get(weekOf(s.day)) ?? []), s]);
  const trend = [...weeks.keys()].sort().map((w) => share(weeks.get(w) as Session[]));

  return { value: share(edited), unit: "share", ...(trend.length >= 2 && { trend }) };
}

/**
 * Of the same edited sessions, those from a client that records a sub-agent's role, and how many
 * of them ran a review sub-agent after an edit, credited only to the session the review ran in.
 * Undefined when there are none, never 0 of 0.
 */
export function reviewPass(rows: unknown[], days: number, today: Date): ReviewPass | undefined {
  const edited = editedSessions(rows, days, today, new Set()).filter((s) => s.recordsRole);
  if (edited.length === 0) return undefined;
  return { sessions: edited.length, reviewed: edited.filter((s) => s.reviewed).length };
}
