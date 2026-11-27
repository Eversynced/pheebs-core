import type { Competency } from "./repertoire.js";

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

export type VerificationCoverage = { value: number; unit: "share"; trend?: number[] };

export interface JudgementSignals {
  enabled: true;
  verification_coverage?: VerificationCoverage;
  unavailable: {
    verification_coverage?: "insufficient_data" | "needs_classifier_gate";
    pushback_rate: "needs_backend";
    refinement_to_repair: "needs_backend";
    wholesale_accept: "needs_backend";
    model_fit: "needs_backend";
  };
}

export interface LocalReport {
  local: true;
  days: number;
  sections: { repertoire: RepertoireSection; judgement_signals: JudgementSignals };
}

export interface ReportOptions {
  /** Whole days of at least 1 for verification coverage; repertoire runs over its own four weeks. */
  days: number;
  /** Passed in, never read from a clock, so the same events give the same report. */
  today: Date;
  /** The log was written on Windows, where some detectors are unverified. Defaults to false. */
  windows?: boolean;
}
