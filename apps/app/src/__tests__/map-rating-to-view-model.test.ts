import { describe, expect, it } from "vitest";

import { mapRatingToViewModel } from "@mobile/rating/mapRatingToViewModel";
import type { UserRatingResponse } from "@mobile/rating/types";

const base: UserRatingResponse = {
  score: 250,
  tier: "Silver",
  max_score: 1000,
  points_to_next: 251,
  next_tier: "Gold",
  breakdown: {
    conversion_count: 5,
    total_spend: 8000,
    referral_count: 1,
    account_age_days: 40,
    final_score: 250,
  },
  verification: {
    email_verified: true,
    phone_verified: false,
    profile_complete: true,
  },
  monthly: { spend: 1200, transactions: 3 },
};

describe("mapRatingToViewModel", () => {
  it("given null > then falls back to design-parity demo values", () => {
    const vm = mapRatingToViewModel(null);
    expect(vm.score).toBe(160);
    expect(vm.tier).toBe("Bronze");
    expect(vm.progressLabel).toBe("160 / 1000 pts");
  });

  it("given API rating > then maps score, next-tier copy, and verification rows", () => {
    const vm = mapRatingToViewModel(base);
    expect(vm.score).toBe(250);
    expect(vm.tier).toBe("Silver");
    expect(vm.progressLabel).toBe("250 / 1000 pts");
    expect(vm.heroProgressPercent).toBe(25);
    expect(vm.pointsToNextTier).toBe("251 more points to Gold");
    expect(vm.boostTitle).toBe("You're 251 points from Gold!");
    expect(vm.completeRows.map((r) => r.label)).toEqual(
      expect.arrayContaining(["Email verified", "Profile complete"]),
    );
    expect(vm.todoRows.map((r) => r.label)).toEqual(
      expect.arrayContaining([
        "Phone verified",
        "Monthly spend ≥ ฿3,000",
        "10+ transactions",
      ]),
    );
  });
});
