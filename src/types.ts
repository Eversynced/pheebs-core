import type { PushbackRate, RefinementToRepair, WholesaleAccept } from "./judgement.js";
import type { ModelFit } from "./model-fit.js";
import type { PricedFit, PriceOptions } from "./priced.js";
import type { RepairAttribution } from "./repair-attribution.js";
import type { Competency } from "./repertoire.js";
import type { TokensSection } from "./tokens.js";

export type { Competency, CompetencyState, PracticeState } from "./repertoire.js";

export type RepertoireSection =
  | { enabled: false; reason: "insufficient_data" }
  | {
      enabled: true;
      sessions: number;
      active_weeks: number;
      // Absent, never 0 / 0, when nothing can be judged.
      coverage_index?: { recurring: number; applicable: number };
      artifact_breadth: number;
      compaction: { auto: number; manual: number };
      competencies: Competency[];
      // Local only: sessions whose split-phase delivery the log cannot decide.
      unknown_model_sessions?: number;
    };

/**
 * Of the sessions with an AI edit in the window from a client that records a sub-agent's role, how
 * many ran a review sub-agent after an edit in that same session. Absent when there are none, so
 * `sessions` is never 0.
 */
export interface ReviewPass {
  sessions: number;
  reviewed: number;
}

export type VerificationCoverage = {
  value: number;
  unit: "share";
  trend?: number[];
  review_pass?: ReviewPass;
};

export type SignalName =
  | "verification_coverage"
  | "pushback_rate"
  | "refinement_to_repair"
  | "wholesale_accept"
  | "model_fit"
  | "repair_attribution";

/** `no_usage` is only for the two signals that need to know which model ran. */
export type SignalReason = "insufficient_data" | "needs_classifier_gate" | "no_usage";

/**
 * Each signal is either a key with its value or a key of `unavailable` with the reason it is
 * missing, never both and never neither, so a missing value is never read as zero.
 */
export interface JudgementSignals {
  enabled: true;
  verification_coverage?: VerificationCoverage;
  pushback_rate?: PushbackRate;
  refinement_to_repair?: RefinementToRepair;
  wholesale_accept?: WholesaleAccept;
  model_fit?: ModelFit & { priced?: PricedFit };
  repair_attribution?: RepairAttribution;
  unavailable: Partial<Record<SignalName, SignalReason>>;
}

export interface LocalReport {
  local: true;
  days: number;
  sections: {
    repertoire: RepertoireSection;
    judgement_signals: JudgementSignals;
    tokens: TokensSection;
  };
}

export interface ReportOptions {
  /** Whole days of at least 1 for verification coverage; repertoire runs over its own four weeks. */
  days: number;
  /** Passed in, never read from a clock, so the same events give the same report. */
  today: Date;
  /** The log was written on Windows, where some detectors are unverified. Defaults to false. */
  windows?: boolean;
  /**
   * Classifier versions whose labels count. The caller owns the list; absent means none, so the
   * signals built on prompt labels report `needs_classifier_gate`, except `verification_coverage`,
   * which then counts tool checks only.
   */
  gatedClassifiers?: ReadonlySet<string>;
  /** Prices for the dollar block of model fit; absent means that block is left out. */
  prices?: PriceOptions;
}
