import { describe, expect, it } from "vitest";

import { GUIDE, GUIDE_PLATINUM_STOPS } from "@mobile/design/guide/guideTokens";
import type { UserRatingTier } from "@mobile/rating/types";
import {
  scoreArcPath,
  scoreLadderFill,
  scorePerksByTier,
  scoreSheetPerks,
  scoreTierIndex,
  scoreTierLook,
  scoreTierStatus,
  scoreTodoAction,
  scoreTodoProgress,
} from "@mobile/screens/guide/score/scoreGuideModel";
import { RATING_SPEND_SUB_TEMPLATE, RATING_TXN_SUB_TEMPLATE } from "@mobile/rating/ratingCopy";

/*
 * My Rating Score, look B (owner, 2026-10-16): earn tab way 1, levels tab
 * "A with icon C", perks tab B, and Platinum drawn as a gradient.
 */

const TIERS: readonly UserRatingTier[] = [
  { benefit_keys: ["cashback_every_purchase", "standard_payout", "all_quests"], max_score: 200, min_score: 0, name: "Bronze", color: "#CD7F32" },
  {
    benefit_keys: ["cashback_every_purchase", "standard_payout", "all_quests", "priority_support", "exclusive_quests"],
    max_score: 500,
    min_score: 201,
    name: "Silver",
    color: "#C0C0C0",
  },
  {
    benefit_keys: ["cashback_every_purchase", "standard_payout", "all_quests", "priority_support", "exclusive_quests", "exclusive_offers"],
    max_score: 800,
    min_score: 501,
    name: "Gold",
    color: "#FFD700",
  },
  {
    benefit_keys: [
      "cashback_every_purchase",
      "standard_payout",
      "all_quests",
      "priority_support",
      "exclusive_quests",
      "exclusive_offers",
      "vip_support",
      "early_access",
    ],
    max_score: 1000,
    min_score: 801,
    name: "Platinum",
    color: "#E5E4E2",
  },
];

describe("My Rating Score look B · model", () => {
  it("scoreTierLook > given each level > the guide's medal colours, and Platinum a gradient (owner, 2026-10-16)", () => {
    expect(scoreTierLook("Bronze")).toEqual({ color: GUIDE.bronze, kind: "solid" });
    expect(scoreTierLook("Silver")).toEqual({ color: GUIDE.silver, kind: "solid" });
    expect(scoreTierLook("Gold")).toEqual({ color: GUIDE.gold, kind: "solid" });
    expect(scoreTierLook("Platinum")).toEqual({ kind: "gradient", stops: GUIDE_PLATINUM_STOPS });
  });

  it("scoreTierLook > given a level the app does not know > Green, never a guess at a metal", () => {
    expect(scoreTierLook("Diamond")).toEqual({ color: GUIDE.green, kind: "solid" });
  });

  it("scoreTierIndex > given the member's level name > its place on the ladder, -1 when unknown", () => {
    expect(scoreTierIndex(TIERS, "Bronze")).toBe(0);
    expect(scoreTierIndex(TIERS, "Gold")).toBe(2);
    expect(scoreTierIndex(TIERS, "none")).toBe(-1);
  });

  it("scoreLadderFill > given 160 points > the green line stops 80% of the way from Bronze to Silver", () => {
    expect(scoreLadderFill(TIERS, 160)).toBeCloseTo(160 / 201 / 3, 5);
  });

  it("scoreLadderFill > given the top level or an empty ladder > full, or nothing", () => {
    expect(scoreLadderFill(TIERS, 905)).toBe(1);
    expect(scoreLadderFill([], 160)).toBe(0);
  });

  it("scoreTierStatus > given a Bronze member > Bronze is theirs, Silver shows the points to go, higher levels are locked", () => {
    expect(scoreTierStatus(TIERS, 0, 160)).toEqual({ kind: "current" });
    expect(scoreTierStatus(TIERS, 1, 160)).toEqual({ kind: "next", points: 41 });
    expect(scoreTierStatus(TIERS, 2, 160)).toEqual({ kind: "locked", points: 341 });
    expect(scoreTierStatus(TIERS, 3, 160)).toEqual({ kind: "locked", points: 641 });
  });

  it("scoreTierStatus > given a Gold member > Bronze and Silver are behind them", () => {
    expect(scoreTierStatus(TIERS, 0, 560)).toEqual({ kind: "passed" });
    expect(scoreTierStatus(TIERS, 2, 560)).toEqual({ kind: "current" });
  });

  it("scorePerksByTier > given the cumulative ladder > each level lists only the perks it adds", () => {
    expect(scorePerksByTier(TIERS).map((level) => level.added)).toEqual([
      ["cashback_every_purchase", "standard_payout", "all_quests"],
      ["priority_support", "exclusive_quests"],
      ["exclusive_offers"],
      ["vip_support", "early_access"],
    ]);
  });

  it("scorePerksByTier > given a perk this build cannot name > it is left out, never shown as a raw key", () => {
    const withUnknown = [{ ...TIERS[0], benefit_keys: [...TIERS[0].benefit_keys, "moon_trip"] }];
    expect(scorePerksByTier(withUnknown)[0].added).toEqual(["cashback_every_purchase", "standard_payout", "all_quests"]);
  });

  it("scoreSheetPerks > given Silver for a Bronze member > all Silver perks, the two it adds marked new", () => {
    expect(scoreSheetPerks(TIERS, 1, 0)).toEqual([
      { isNew: false, key: "cashback_every_purchase" },
      { isNew: false, key: "standard_payout" },
      { isNew: false, key: "all_quests" },
      { isNew: true, key: "priority_support" },
      { isNew: true, key: "exclusive_quests" },
    ]);
  });

  it("scoreSheetPerks > given the member's own level > nothing is new", () => {
    expect(scoreSheetPerks(TIERS, 0, 0).some((perk) => perk.isNew)).toBe(false);
  });

  it("scoreTodoAction > given where a to-do row goes > its button words: shops, phone, else the profile", () => {
    expect(scoreTodoAction("/brand")).toBe("Go shop");
    expect(scoreTodoAction("/profile/verify-phone")).toBe("Verify phone");
    expect(scoreTodoAction("/profile/info")).toBe("Complete profile");
  });

  it("scoreTodoProgress > given the spend and transaction rows > how far along this month, capped at full", () => {
    expect(scoreTodoProgress({ subLabelTemplate: RATING_SPEND_SUB_TEMPLATE, subLabelValue: 1500 })).toBe(0.5);
    expect(scoreTodoProgress({ subLabelTemplate: RATING_TXN_SUB_TEMPLATE, subLabelValue: 12 })).toBe(1);
  });

  it("scoreTodoProgress > given a row with no running figure > no bar", () => {
    expect(scoreTodoProgress({})).toBeNull();
  });

  it("scoreArcPath > given the whole half circle > from the left end over the top to the right end", () => {
    expect(scoreArcPath({ cx: 140, cy: 125, r: 112 }, 0, 1)).toBe("M 28 125 A 112 112 0 0 1 252 125");
  });
});
