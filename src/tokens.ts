import { timedRows } from "./judgement.js";
import { hasCacheCounts } from "./model-fit.js";
import { canonicalModel, field, isoDay } from "./repertoire.js";

export interface ModelTokens {
  model: string;
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}

/**
 * Tokens the transcripts counted, as facts. A count no row carried is a missing key, never 0,
 * because a transcript that lacks a field says nothing about it. `no_usage` means the window holds
 * no usage row at all.
 */
export type TokensSection =
  | { enabled: false; reason: "no_usage" }
  | {
      enabled: true;
      sessions: number;
      by_model: ModelTokens[];
      per_day: { day: string; output: number }[];
      subagent_share?: number;
      cache_share?: number;
    };

const KEYS = [
  ["input", "input_tokens"],
  ["output", "output_tokens"],
  ["cache_read", "cache_read_tokens"],
  ["cache_write", "cache_write_tokens"],
] as const;

type Count = (typeof KEYS)[number][0];

const countOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

// Not localeCompare: the order must be the same on every machine.
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const add = (total: number | undefined, n: number | undefined) =>
  n === undefined ? total : (total ?? 0) + n;

interface Tally {
  models: Map<string, ModelTokens>;
  perDay: Map<string, number>;
  sessions: Set<string>;
  output?: number;
  subagent?: number;
  cache: Map<string, CacheCounts>;
}

interface CacheCounts {
  input: number;
  read: number;
  write: number;
  complete: boolean;
}

function tallyCache(t: Tally, session: string, row: Record<string, unknown>): void {
  const seen = t.cache.get(session) ?? { input: 0, read: 0, write: 0, complete: true };
  t.cache.set(session, seen);
  if (!hasCacheCounts(row)) {
    seen.complete = false;
    return;
  }
  seen.input += Number(field(row, "input_tokens"));
  seen.read += Number(field(row, "cache_read_tokens"));
  seen.write += Number(field(row, "cache_write_tokens"));
}

function cacheShare(cache: Tally["cache"]): number | undefined {
  let reads = 0;
  let prompted = 0;
  for (const s of cache.values()) {
    if (!s.complete) continue;
    reads += s.read;
    prompted += s.input + s.read + s.write;
  }
  return prompted > 0 ? reads / prompted : undefined;
}

function tallyRow(
  t: Tally,
  row: Record<string, unknown>,
  day: string,
  model: string,
  session: string,
): void {
  const id = canonicalModel(model) ?? model;
  const entry: ModelTokens = t.models.get(id) ?? { model: id };
  t.models.set(id, entry);
  const counts = {} as Record<Count, number | undefined>;
  for (const [key, source] of KEYS) {
    counts[key] = countOf(row[source]);
    const total = add(entry[key], counts[key]);
    if (total !== undefined) entry[key] = total;
  }
  if (counts.output !== undefined) {
    t.perDay.set(day, (t.perDay.get(day) ?? 0) + counts.output);
    t.output = add(t.output, counts.output);
    if (row.from_subagent === true) t.subagent = add(t.subagent, counts.output);
  }
  tallyCache(t, session, row);
}

/** The model of a Claude Code usage row, or undefined for any other row or one with no model. */
function usageModel(row: Record<string, unknown>): string | undefined {
  if (field(row, "event") !== "session_token_usage") return undefined;
  if (field(row, "ai_tool") !== "claude_code") return undefined;
  return typeof row.model === "string" ? row.model.trim() || undefined : undefined;
}

function sectionOf(t: Tally): TokensSection {
  const section: TokensSection = {
    enabled: true,
    sessions: t.sessions.size,
    by_model: [...t.models.values()].sort(
      (a, b) => (b.output ?? 0) - (a.output ?? 0) || byText(a.model, b.model),
    ),
    per_day: [...t.perDay]
      .sort(([a], [b]) => byText(a, b))
      .map(([day, output]) => ({ day, output })),
  };
  if (t.output) section.subagent_share = (t.subagent ?? 0) / t.output;
  const share = cacheShare(t.cache);
  if (share !== undefined) section.cache_share = share;
  return section;
}

/**
 * Tokens by model, output per UTC day of the event, the share of output from subagents and the
 * share of input read from cache, over usage rows in the last `days` days. Each row is a delta,
 * so rows are summed. A row's day is its event time, which is when the transcript was read, so a
 * session that crosses midnight lands on its last day. Only Claude Code rows count, because an
 * old log may hold another tool's usage, which counts cache tokens differently. The cache share
 * uses only sessions whose every row carries all three counts, so it can differ from a share
 * worked out from `by_model`. It equals the priced block's `hit_share` over the same Claude Code
 * rows, but the two scope their rows differently: this one dates each row by its own day and keeps
 * Claude Code only, the priced block dates a whole session by its first event and keeps every tool.
 */
export function tokensSection(rows: readonly unknown[], days: number, today: Date): TokensSection {
  const since = isoDay(new Date(today.getTime() - days * 86_400_000));
  const until = isoDay(today);
  const t: Tally = {
    models: new Map(),
    perDay: new Map(),
    sessions: new Set(),
    cache: new Map(),
  };
  for (const { row, day } of timedRows(rows)) {
    const model = usageModel(row);
    if (!model || day < since || day > until) continue;
    const session = field(row, "session_id") as string;
    t.sessions.add(session);
    tallyRow(t, row, day, model, session);
  }
  return t.sessions.size === 0 ? { enabled: false, reason: "no_usage" } : sectionOf(t);
}
