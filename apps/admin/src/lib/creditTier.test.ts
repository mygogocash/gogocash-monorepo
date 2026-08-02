import { describe, it, expect } from "vitest";
import { tierFromScore, CREDIT_TIER_BADGE } from "./creditTier";

// #959 — must match API default CreditScoreConfig tiers
// (Bronze 0–200 / Silver 201–500 / Gold 501–800 / Platinum 801–1000).

describe("tierFromScore", () => {
  it("given a score in [0, 200] > returns bronze", () => {
    expect(tierFromScore(0)).toBe("bronze");
    expect(tierFromScore(200)).toBe("bronze");
  });

  it("given a score in [201, 500] > returns silver", () => {
    expect(tierFromScore(201)).toBe("silver");
    expect(tierFromScore(500)).toBe("silver");
  });

  it("given a score in [501, 800] > returns gold", () => {
    expect(tierFromScore(501)).toBe("gold");
    expect(tierFromScore(800)).toBe("gold");
  });

  it("given a score in [801, 1000] > returns platinum", () => {
    expect(tierFromScore(801)).toBe("platinum");
    expect(tierFromScore(1000)).toBe("platinum");
  });
});

describe("CREDIT_TIER_BADGE", () => {
  it("has a class string for every tier", () => {
    for (const tier of ["bronze", "silver", "gold", "platinum"] as const) {
      expect(CREDIT_TIER_BADGE[tier]).toMatch(/bg-.+ text-.+/);
    }
  });
});
