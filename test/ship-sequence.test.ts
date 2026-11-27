import { describe, expect, it } from "vitest";
import { GATED_SHIP_SEQUENCE } from "../src/ship-sequence.js";

describe("GATED_SHIP_SEQUENCE", () => {
  it("matches a test followed only by && links up to a write action", () => {
    for (const sequence of [
      "test_run && push",
      "test_run && other && commit",
      "other && test_run && vcs && pr_create",
    ]) {
      expect(GATED_SHIP_SEQUENCE.test(sequence)).toBe(true);
    }
  });

  it("rejects the ship before the test, or a test not linked by &&", () => {
    for (const sequence of [
      "push && test_run",
      "test_run ; push",
      "test_run | other && push",
      "test_run || push",
      "test_run & push",
      "test_run && other ; push",
      "build && push",
      "push",
    ]) {
      expect(GATED_SHIP_SEQUENCE.test(sequence)).toBe(false);
    }
  });
});
