import {
  type LabelSignalOptions,
  type Signal,
  signal,
  timedRows,
  type Unavailable,
} from "./judgement.js";
import { bySession, canonicalModel, field, isoDay, type Row, type Timed } from "./repertoire.js";

/** How much model a piece of work is worth, smallest first. */
export type ModelClass = "small" | "medium" | "large" | "frontier";

/** The size of the work a prompt asks for, as the classifier's codebook names it. */
export type TaskScope = "mechanical" | "bounded" | "cross_cutting" | "open_ended";

// Same length and order: the class a piece of work is worth sits at its scope's rank, so a scope's
// index is also the rank of the class it recommends.
export const CLASSES: readonly ModelClass[] = ["small", "medium", "large", "frontier"];
export const SCOPES: readonly TaskScope[] = [
  "mechanical",
  "bounded",
  "cross_cutting",
  "open_ended",
];

// A row here wins over the family in the name, so a release that breaks from its family can be listed.
const MODEL_CLASSES: ReadonlyMap<string, ModelClass> = new Map([
  ["claude-fable-5-1", "frontier"],
  ["claude-fable-5-2", "frontier"],
  ["claude-opus-5", "large"],
  ["claude-opus-5-5", "large"],
  ["claude-opus-5-6", "large"],
  ["claude-sonnet-5", "medium"],
  ["claude-sonnet-5-5", "medium"],
  ["claude-sonnet-5-6", "medium"],
  ["claude-haiku-4-5", "small"],
  ["claude-haiku-5-5", "small"],
]);

const FAMILY = /^claude-(opus|sonnet|haiku|fable)(-|$)/;
const FAMILY_CLASSES: Readonly<Record<string, ModelClass>> = {
  haiku: "small",
  sonnet: "medium",
  opus: "large",
  fable: "frontier",
};

// The model a cheaper-class suggestion is priced as, one per class.
export const CANDIDATE_MODELS: Readonly<Record<ModelClass, string>> = {
  small: "claude-haiku-5-5",
  medium: "claude-sonnet-5-5",
  large: "claude-opus-5-5",
  frontier: "claude-fable-5-2",
};

/**
 * The class of a model id: the table's, else its Claude family's, else undefined. The id is read the
 * way the repertoire reads it, so one model's spellings are one model.
 */
export function modelClass(model: string): ModelClass | undefined {
  const id = canonicalModel(model);
  if (id === undefined) return undefined;
  const family = FAMILY.exec(id)?.[1];
  return MODEL_CLASSES.get(id) ?? (family ? FAMILY_CLASSES[family] : undefined);
}

/**
 * Why the fit is missing. `no_usage` means no session in the window has a usage row, so no model is
 * known, as opposed to `insufficient_data`, where models are known but nothing could be judged.
 */
export interface ModelFitUnavailable {
  reason: Unavailable["reason"] | "no_usage";
}

/**
 * Whether the models a session ran on matched the size of its work. `sessions` is the denominator:
 * the sessions that could be judged. `undecided` counts sessions whose prompts were all sized but
 * that could not be judged (no usage rows, no task or repair prompt, or a model with no class).
 * `unsized` counts every other session in the window: one with a prompt no gated classifier sized,
 * or with no labeled prompt at all. Neither is ever read as a miss, and the split, `undecided` and
 * `unsized` add up to every session in the window.
 */
export interface ModelFit extends Signal {
  unit: "share";
  sessions: number;
  split: { fit: number; over_provisioned: number; under_powered: number };
  undecided: number;
  unsized: number;
}

export type Verdict = keyof ModelFit["split"];

export interface TokenCounts {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface SessionFit {
  day: string;
  labeled: number;
  /** False once any prompt is unlabeled or lacks the scope its intent needs. */
  sized: boolean;
  widest: number | undefined;
  ranks: number[];
  offTable: boolean;
  hasUsage: boolean;
  tokens: Map<string, TokenCounts>;
  countsComplete: boolean;
  /** Whether any event carried an effort: without one, a 0 would claim a measurement nobody made. */
  hasEffort: boolean;
  highEffort: boolean;
}

const SIZING_INTENTS = new Set(["task", "repair"]);
const HIGH_EFFORTS = new Set(["xhigh", "max"]);

// Read off every event, since a harness records effort on tool events as well as prompts.
function countEffort(fold: SessionFit, row: Row): void {
  const effort = field(row, "effort")?.trim();
  if (!effort) return;
  fold.hasEffort = true;
  if (HIGH_EFFORTS.has(effort)) fold.highEffort = true;
}

function countPrompt(fold: SessionFit, row: Row, gated: ReadonlySet<string>): void {
  const version = field(row, "classifier_version");
  const intent = field(row, "prompt_intent");
  // A scope under a version the caller did not gate, or with no intent, is no label at all.
  if (!version || !gated.has(version) || !intent) {
    fold.sized = false;
    return;
  }
  fold.labeled++;
  if (!SIZING_INTENTS.has(intent)) return;
  const scope = SCOPES.indexOf(field(row, "task_scope") as TaskScope);
  if (scope < 0) fold.sized = false;
  else fold.widest = Math.max(fold.widest ?? scope, scope);
}

const count = (row: Row, key: string): number => {
  const n = Number(field(row, key));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

const hasCount = (row: Row, key: string): boolean => {
  const text = field(row, key) ?? "";
  return /^[0-9]+$/.test(text) && Number.isSafeInteger(Number(text));
};

/** The one test for a usage row a cache share may count, so the priced block and the tokens section agree. */
export const hasCacheCounts = (row: Row): boolean =>
  ["input_tokens", "cache_read_tokens", "cache_write_tokens"].every((k) => hasCount(row, k));

function addTokens(fold: SessionFit, model: string, row: Row): void {
  if (!hasCacheCounts(row)) fold.countsComplete = false;
  const seen = fold.tokens.get(model) ?? { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  seen.input += count(row, "input_tokens");
  seen.output += count(row, "output_tokens");
  seen.cache_read += count(row, "cache_read_tokens");
  seen.cache_write += count(row, "cache_write_tokens");
  fold.tokens.set(model, seen);
}

function countUsage(fold: SessionFit, row: Row): void {
  const model = field(row, "model");
  if (!model?.trim()) return;
  fold.hasUsage = true;
  addTokens(fold, model, row);
  const cls = modelClass(model);
  if (cls === undefined) fold.offTable = true;
  else fold.ranks.push(CLASSES.indexOf(cls));
}

// Dated by its first event of any kind, so usage the flusher writes after the session ended does
// not move it into a later window.
export function foldFit(events: Timed[], gated: ReadonlySet<string>): SessionFit {
  const fold: SessionFit = {
    day: events[0].day,
    labeled: 0,
    sized: true,
    widest: undefined,
    ranks: [],
    offTable: false,
    hasUsage: false,
    tokens: new Map(),
    countsComplete: true,
    hasEffort: false,
    highEffort: false,
  };
  for (const { row } of events) {
    const event = field(row, "event");
    if (event === "prompt_submitted") countPrompt(fold, row, gated);
    else if (event === "session_token_usage") countUsage(fold, row);
    countEffort(fold, row);
  }
  return fold;
}

/** The rank of the biggest model the session used. */
export const largestRank = (s: SessionFit): number => s.ranks.reduce((a, b) => Math.max(a, b));

// Over when any model ran above the work, since one of them was more than it needed; under only
// when every model ran below it.
export function verdictOf(s: SessionFit): Verdict | undefined {
  const { widest } = s;
  if (widest === undefined || s.offTable || s.ranks.length === 0) return undefined;
  if (s.ranks.some((r) => r > widest)) return "over_provisioned";
  return s.ranks.some((r) => r >= widest) ? "fit" : "under_powered";
}

// A prompt nobody sized could have been the largest, so an unsized session gets no verdict.
export const judgedVerdict = (s: SessionFit): Verdict | undefined =>
  s.sized ? verdictOf(s) : undefined;

/**
 * The cheapest class that handles the largest scope of a session's task and repair prompts, only
 * for a session model fit judges, so these counts add up to its `sessions`.
 */
export function recommendedClass(s: SessionFit): ModelClass | undefined {
  return s.widest !== undefined && judgedVerdict(s) ? CLASSES[s.widest] : undefined;
}

/**
 * The verdict of one session's events, undefined when it is unsized or cannot be judged, and
 * whether it has a usage row at all, which tells a missing model from an unjudgeable one.
 */
export function sessionFit(
  events: Timed[],
  gated: ReadonlySet<string>,
): { verdict: Verdict | undefined; hasUsage: boolean } {
  const fold = foldFit(events, gated);
  return { verdict: judgedVerdict(fold), hasUsage: fold.hasUsage };
}

interface Judged {
  day: string;
  verdict: Verdict;
}

const fitShare = (of: Judged[]): number | undefined =>
  of.length ? of.filter((s) => s.verdict === "fit").length / of.length : undefined;

/**
 * The share of judged sessions whose models were no bigger than the work needed and at least as
 * big. A session counts only when every one of its prompts is sized under a gated classifier
 * version, because a prompt nobody sized could have been the largest. An empty denominator is a
 * reason, never a zero.
 */
export function modelFit(
  rows: readonly unknown[],
  options: LabelSignalOptions,
): ModelFit | ModelFitUnavailable {
  const since = isoDay(new Date(options.today.getTime() - options.days * 86_400_000));
  const sessions = bySession(timedRows(rows))
    .map((events) => foldFit(events, options.gatedClassifiers))
    .filter((s) => s.day >= since);
  if (!sessions.some((s) => s.labeled > 0)) return { reason: "needs_classifier_gate" };
  if (!sessions.some((s) => s.hasUsage)) return { reason: "no_usage" };

  const sized = sessions.filter((s) => s.sized && s.labeled > 0);
  const judged: Judged[] = [];
  for (const s of sized) {
    const verdict = verdictOf(s);
    if (verdict) judged.push({ day: s.day, verdict });
  }
  const share = signal(judged, "share", fitShare);
  if (!("value" in share)) return share;
  const count = (v: Verdict) => judged.filter((s) => s.verdict === v).length;
  return {
    ...share,
    unit: "share",
    sessions: judged.length,
    split: {
      fit: count("fit"),
      over_provisioned: count("over_provisioned"),
      under_powered: count("under_powered"),
    },
    undecided: sized.length - judged.length,
    unsized: sessions.length - sized.length,
  };
}
