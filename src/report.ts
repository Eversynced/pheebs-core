import { type LabelSignalOptions, labelSignals } from "./judgement.js";
import { modelFit } from "./model-fit.js";
import { type PriceOptions, pricedFit } from "./priced.js";
import { repairAttribution } from "./repair-attribution.js";
import { repertoireSection } from "./repertoire.js";
import { tokensSection } from "./tokens.js";
import type { JudgementSignals, LocalReport, ReportOptions, SignalName } from "./types.js";
import { reviewPass, verificationCoverage } from "./verification.js";

/**
 * Bumped with `x-schema-version` in schema/local-report.schema.json when a key of the report is
 * added, removed or changes meaning. It is not a key of the report: a report must stay
 * byte-identical for the same events, and a consumer reads the version from the package.
 */
export const REPORT_SCHEMA_VERSION = "2";

/**
 * The report a backend's `/insights` would answer, built from events alone, in the shape of a
 * backend's insights answer, so one reader can draw either. `local` marks it for a script reading the JSON.
 *
 * Every judgement signal is a key with its value or a reason in `unavailable`. The ones built on
 * prompt labels count only labels under `gatedClassifiers`, which the caller owns.
 *
 * Rows are untrusted: one of the wrong shape is skipped, never thrown on. The options are the
 * caller's to get right: `days` a whole number of at least 1 and `today` a valid date, or the
 * date arithmetic throws a RangeError.
 */
export function buildLocalReport(
  events: readonly unknown[],
  { days, today, windows = false, gatedClassifiers = new Set(), prices }: ReportOptions,
): LocalReport {
  const rows = [...events];
  const labelOptions = { days, today, gatedClassifiers };
  const judged: Record<Exclude<SignalName, "verification_coverage">, object> = {
    ...labelSignals(rows, labelOptions),
    model_fit: withPrices(rows, modelFit(rows, labelOptions), labelOptions, prices),
    repair_attribution: repairAttribution(rows, labelOptions),
  };
  return {
    local: true,
    days,
    sections: {
      repertoire: repertoireSection(rows, today, windows),
      judgement_signals: judgementSignals({
        verification_coverage: withReviewPass(
          verificationCoverage(rows, days, today, gatedClassifiers),
          reviewPass(rows, days, today),
        ),
        ...judged,
      }),
      tokens: tokensSection(rows, days, today),
    },
  };
}

function withPrices(
  rows: readonly unknown[],
  fit: ReturnType<typeof modelFit>,
  options: LabelSignalOptions,
  prices: PriceOptions | undefined,
) {
  if (!prices || "reason" in fit) return fit;
  return { ...fit, priced: pricedFit(rows, { ...options, prices }) };
}

function withReviewPass(
  coverage: ReturnType<typeof verificationCoverage>,
  review: ReturnType<typeof reviewPass>,
) {
  if ("reason" in coverage || !review) return coverage;
  return { ...coverage, review_pass: review };
}

function judgementSignals(results: Record<SignalName, object>): JudgementSignals {
  const signals: Record<string, unknown> = { enabled: true };
  const unavailable: Record<string, unknown> = {};
  for (const [name, result] of Object.entries(results)) {
    if ("reason" in result) unavailable[name] = result.reason;
    else signals[name] = result;
  }
  return { ...signals, unavailable } as unknown as JudgementSignals;
}
