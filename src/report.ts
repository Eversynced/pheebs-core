import { repertoireSection } from "./repertoire.js";
import type { LocalReport, ReportOptions } from "./types.js";
import { verificationCoverage } from "./verification.js";

/**
 * Bumped with `x-schema-version` in schema/local-report.schema.json when a key of the report is
 * added, removed or changes meaning. It is not a key of the report: a report must stay
 * byte-identical for the same events, and a consumer reads the version from the package.
 */
export const REPORT_SCHEMA_VERSION = "1";

/**
 * The report a backend's `/insights` would answer, built from events alone, in the shape of a
 * backend's insights answer, so one reader can draw either. `local` marks it for a script reading the JSON.
 *
 * Of the judgement signals only verification coverage can come from the events, since its checks
 * are tool events. The other four rest on prompt labels from a classifier and on telemetry
 * exported to a backend. `unavailable` names why each one is missing.
 *
 * Rows are untrusted: one of the wrong shape is skipped, never thrown on. The options are the
 * caller's to get right: `days` a whole number of at least 1 and `today` a valid date, or the
 * date arithmetic throws a RangeError.
 */
export function buildLocalReport(
  events: readonly unknown[],
  { days, today, windows = false }: ReportOptions,
): LocalReport {
  const rows = [...events];
  const coverage = verificationCoverage(rows, days, today);
  return {
    local: true,
    days,
    sections: {
      repertoire: repertoireSection(rows, today, windows),
      judgement_signals: {
        enabled: true,
        ...("value" in coverage && { verification_coverage: coverage }),
        unavailable: {
          ...("reason" in coverage && { verification_coverage: coverage.reason }),
          pushback_rate: "needs_backend",
          refinement_to_repair: "needs_backend",
          wholesale_accept: "needs_backend",
          model_fit: "needs_backend",
        },
      },
    },
  };
}
