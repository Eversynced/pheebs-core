import { describe, expect, it } from "vitest";
import { discloses } from "../src/team.js";

const withheld = (developer: string) => developer.startsWith("x");

describe("discloses", () => {
  it("holds for a population with no withheld developer or with at least two", () => {
    expect(discloses(withheld, ["al", "bea"])).toBe(true);
    expect(discloses(withheld, ["al", "xa", "xb"])).toBe(true);
  });

  it("fails when any population holds exactly one withheld developer, counted once", () => {
    expect(discloses(withheld, ["al", "xa"])).toBe(false);
    expect(discloses(withheld, ["xa", "xa"])).toBe(false);
    expect(discloses(withheld, ["xa", "xb"], ["al", "xa"])).toBe(false);
  });
});
