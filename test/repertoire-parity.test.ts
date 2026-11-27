import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLocalReport } from "../src/index.js";

interface ParityCase {
  name: string;
  known_divergence?: boolean;
  /** What this client reports where it differs from `expected` only because it has no multi-harness practice. */
  client_expected?: Record<string, unknown>;
  /** A state only this client can report, such as undecided, so other implementations skip it. */
  client_only?: boolean;
  today: string;
  events: Record<string, unknown>[];
  expected: Record<string, unknown>;
}

// Any implementation of the section can run these events and expect the same result, so a
// Repertoire rule changed in one place alone fails a test.
const { cases } = JSON.parse(
  readFileSync(new URL("./fixtures/repertoire-parity.json", import.meta.url), "utf-8"),
) as { cases: ParityCase[] };

const sectionOf = ({ events, today }: ParityCase) =>
  buildLocalReport(events, { days: 30, today: new Date(today) }).sections.repertoire;

describe("repertoire section from the shared parity fixture", () => {
  it.each(cases.filter((c) => !c.known_divergence))("$name", (c) => {
    expect(sectionOf(c)).toEqual(c.client_expected ?? c.expected);
  });

  // The client still reads a plan on a model nothing names as Insufficient data, not Unobserved.
  it.fails.each(cases.filter((c) => c.known_divergence))("$name", (c) => {
    expect(sectionOf(c)).toEqual(c.expected);
  });
});
