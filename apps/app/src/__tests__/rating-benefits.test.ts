import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  RATING_BENEFIT_COPY,
  ratingBenefitCopy,
  resolveBenefitCopy,
  splitTierBenefits,
} from "@mobile/rating/ratingBenefits";
import type { UserRatingTier } from "@mobile/rating/types";

const tier = (
  name: string,
  min_score: number,
  max_score: number,
  benefit_keys: string[],
): UserRatingTier => ({ name, min_score, max_score, color: "#000000", benefit_keys });

// Mirrors the API seed: keys are cumulative up the ladder.
const LADDER: UserRatingTier[] = [
  tier("Bronze", 0, 200, ["cashback_every_purchase", "standard_payout"]),
  tier("Silver", 201, 500, [
    "cashback_every_purchase",
    "standard_payout",
    "priority_support",
  ]),
  tier("Gold", 501, 800, [
    "cashback_every_purchase",
    "standard_payout",
    "priority_support",
    "exclusive_offers",
  ]),
];

describe("splitTierBenefits", () => {
  it("given a mid-ladder tier > then locked is every HIGHER benefit, deduped and in ladder order", () => {
    const { activeBenefits, lockedBenefits } = splitTierBenefits(LADDER, "Bronze");

    expect(activeBenefits).toEqual([
      "Cashback on every purchase",
      "Standard payout (2–5 days)",
    ]);
    // Union of Silver + Gold minus Bronze. `cashback_every_purchase` and
    // `standard_payout` repeat on every higher rung and must NOT appear twice, nor
    // appear as locked when the member already has them.
    expect(lockedBenefits).toEqual(["Priority customer support", "Exclusive offers"]);
  });

  it("given the top tier > then nothing is locked", () => {
    const { activeBenefits, lockedBenefits } = splitTierBenefits(LADDER, "Gold");
    expect(activeBenefits).toHaveLength(4);
    expect(lockedBenefits).toEqual([]);
  });

  it("given a tier name absent from the ladder > then claims no benefits", () => {
    // The API emits the sentinel 'none' from determineTier when no band matches,
    // and admin can rename a tier. Guessing at a rung would advertise perks the
    // member may not have.
    expect(splitTierBenefits(LADDER, "none")).toEqual({
      activeBenefits: [],
      lockedBenefits: [],
    });
  });

  it("given an empty ladder > then returns empty lists rather than throwing", () => {
    expect(splitTierBenefits([], "Bronze")).toEqual({
      activeBenefits: [],
      lockedBenefits: [],
    });
  });
});

describe("benefit key resolution", () => {
  it("given a key this build does not know > then it is skipped, never rendered raw", () => {
    // Admin can add a key to the config that an installed app has never heard of.
    // Showing `some_future_perk` to a member is worse than one fewer row.
    expect(ratingBenefitCopy("some_future_perk")).toBeNull();
    expect(resolveBenefitCopy(["cashback_every_purchase", "some_future_perk"])).toEqual([
      "Cashback on every purchase",
    ]);
  });

  it("given every known key > then its English copy has a Thai translation", () => {
    // The whole point of keys over API prose: this copy lives in the catalog, so
    // it survives translation. A key whose copy falls back to English defeats it.
    for (const [key, english] of Object.entries(RATING_BENEFIT_COPY)) {
      const thai = translateCopy(english, "th");
      expect(thai, `benefit key "${key}" (${english}) has no Thai`).not.toBe(english);
    }
  });
});
