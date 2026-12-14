import { timedRows } from "./judgement.js";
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
  cache: { input: number; read: number; write: number; seen: boolean };
}

// A share built from a row missing one of its three counts would read the missing one as 0.
function tallyCache(cache: Tally["cache"], counts: Record<Count, number | undefined>): void {
  const { input, cache_read: read, cache_write: write } = counts;
  if (input === undefined || read === undefined || write === undefined) return;
  cache.seen = true;
  cache.input += input;
  cache.read += read;
  cache.write += write;
}

function tallyRow(t: Tally, row: Record<string, unknown>, day: string, model: string): void {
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
  tallyCache(t.cache, counts);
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
  const read = t.cache.input + t.cache.read + t.cache.write;
  if (t.cache.seen && read > 0) section.cache_share = t.cache.read / read;
  return section;
}

/**
 * Tokens by model, output per UTC day of the event, the share of output from subagents and the
 * share of input read from cache, over usage rows in the last `days` days. Each row is a delta,
 * so rows are summed. A row's day is its event time, which is when the transcript was read, so a
 * session that crosses midnight lands on its last day. Only Claude Code rows count, because an
 * old log may hold another tool's usage, which counts cache tokens differently. The cache share
 * uses only rows that carry all three counts, so it can differ from a share worked out from
 * `by_model`.
 */
export function tokensSection(rows: readonly unknown[], days: number, today: Date): TokensSection {
  const since = isoDay(new Date(today.getTime() - days * 86_400_000));
  const until = isoDay(today);
  const t: Tally = {
    models: new Map(),
    perDay: new Map(),
    sessions: new Set(),
    cache: { input: 0, read: 0, write: 0, seen: false },
  };
  for (const { row, day } of timedRows(rows)) {
    const model = usageModel(row);
    if (!model || day < since || day > until) continue;
    t.sessions.add(field(row, "session_id") as string);
    tallyRow(t, row, day, model);
  }
  return t.sessions.size === 0 ? { enabled: false, reason: "no_usage" } : sectionOf(t);
}
