import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { mapRatingToViewModel } from "@mobile/rating/mapRatingToViewModel";
import {
  RATING_ROW_POINTS_TEMPLATE,
  fillPointsAndTier,
  fillProgressLabel,
  fillRowPoints,
  fillRowSubLabel,
} from "@mobile/rating/ratingCopy";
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
    // #1426 — the app's hand-written mirror omitted these five, so this literal
    // typechecked against a shape the API never actually returns. Now that the
    // type comes from @gogocash/contracts, the full payload is required.
    weighted_conversion: 62.5,
    weighted_spend: 62.5,
    weighted_referral: 62.5,
    weighted_age: 62.5,
    raw_total: 250,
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
    // #1426 — progressLabel is now a TEMPLATE, not a finished sentence, because
    // translateCopy keys on the whole English string. Assert the template AND
    // that filling it reproduces the exact copy the design parity e2e still
    // requires on /credit-score, so the English cannot regress.
    expect(vm.progressLabel).toBe("{current} / {max} pts");
    expect(fillProgressLabel(vm.progressLabel, { current: vm.score, max: vm.maxScore })).toBe(
      "160 / 1000 pts",
    );
    expect(
      fillPointsAndTier(vm.pointsToNextTier, {
        points: vm.pointsToNext,
        tier: vm.nextTier ?? vm.tier,
      }),
    ).toBe("41 more points to Silver");
  });

  it("given API rating > then maps score, next-tier copy, and verification rows", () => {
    const vm = mapRatingToViewModel(base);
    expect(vm.score).toBe(250);
    expect(vm.tier).toBe("Silver");
    expect(vm.heroProgressPercent).toBe(25);
    // Templates + live values must still fill to exactly the previous English.
    expect(fillProgressLabel(vm.progressLabel, { current: vm.score, max: vm.maxScore })).toBe(
      "250 / 1000 pts",
    );
    const tierForCopy = vm.nextTier ?? vm.tier;
    expect(
      fillPointsAndTier(vm.pointsToNextTier, { points: vm.pointsToNext, tier: tierForCopy }),
    ).toBe("251 more points to Gold");
    expect(fillPointsAndTier(vm.boostTitle, { points: vm.pointsToNext, tier: tierForCopy })).toBe(
      "You're 251 points from Gold!",
    );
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

/**
 * #1426 — the screen used to pick a to-do CTA destination with
 * `label === "Profile complete" ? "/profile/info" : "/"`, so 4 of the 5 possible
 * rows dumped the member on the home tab. The destination now travels with the
 * row.
 */
describe("to-do row CTA destinations", () => {
  it("given every to-do row > then none links to the home tab", () => {
    const allTodo = mapRatingToViewModel({
      ...base,
      verification: {
        email_verified: false,
        phone_verified: false,
        profile_complete: false,
      },
      monthly: { spend: 0, transactions: 0 },
    });

    expect(allTodo.todoRows).toHaveLength(5);
    for (const row of allTodo.todoRows) {
      // The literal that was the bug. A row must never send the member home.
      expect(row.href).not.toBe("/");
      expect(row.href).toMatch(/^\/(profile\/(info|verify-phone)|brand)$/);
    }
  });

  it("given each label > then it routes to the screen that can actually clear it", () => {
    const allTodo = mapRatingToViewModel({
      ...base,
      verification: {
        email_verified: false,
        phone_verified: false,
        profile_complete: false,
      },
      monthly: { spend: 0, transactions: 0 },
    });
    const hrefByLabel = Object.fromEntries(allTodo.todoRows.map((r) => [r.label, r.href]));

    expect(hrefByLabel).toEqual({
      // No email-verification route exists anywhere in apps/app/app, so this is
      // the least-bad landing rather than the correct one. See #1426.
      "Email verified": "/profile/info",
      "Phone verified": "/profile/verify-phone",
      "Profile complete": "/profile/info",
      // Spend and transaction counts only move by shopping.
      "Monthly spend ≥ ฿3,000": "/brand",
      "10+ transactions": "/brand",
    });
  });

  it("given a non-demo tier and delta > then the copy is still a resolvable template", () => {
    // THE #1426 BUG. Previously the view model composed "88 more points to
    // Platinum", a sentence nobody authored, so translateCopy's reverse lookup
    // missed and Thai silently rendered English. Only the demo's exact figures
    // ever translated. The template must not vary with the numbers.
    const vm = mapRatingToViewModel({
      ...base,
      score: 912,
      tier: "Gold",
      points_to_next: 88,
      next_tier: "Platinum",
      // Below the ฿3,000 target on purpose, so the row is still a to-do and
      // carries a sub-label; 1,234 also exercises comma grouping.
      monthly: { spend: 1_234, transactions: 4 },
    });

    expect(vm.pointsToNextTier).toBe("{points} more points to {tier}");
    expect(vm.boostTitle).toBe("You're {points} points from {tier}!");
    expect(vm.progressLabel).toBe("{current} / {max} pts");
    expect(vm.lockedBenefitsLabel).toBe("Unlock at {tier}");

    expect(
      fillPointsAndTier(vm.pointsToNextTier, { points: vm.pointsToNext, tier: vm.nextTier ?? "" }),
    ).toBe("88 more points to Platinum");

    // Grouped thousands, Arabic digits in both locales (house convention).
    const spendRow = vm.todoRows.find((r) => r.label === "Monthly spend ≥ ฿3,000");
    expect(spendRow?.subLabelTemplate).toBe("฿{amount} this month");
    expect(fillRowSubLabel(spendRow?.subLabelTemplate ?? "", spendRow?.subLabelValue ?? 0)).toBe(
      "฿1,234 this month",
    );

    // "pts" used to be rendered bare, never passed through tc() at all.
    expect(fillRowPoints(RATING_ROW_POINTS_TEMPLATE, spendRow?.pointsValue ?? 0)).toBe("+40 pts");
  });

  it("given Thai and a non-demo delta > then it actually renders Thai, not English", () => {
    // The regression test for #1426 proper. Before this change the view model
    // produced "88 more points to Platinum"; translateCopy's reverse lookup on
    // the whole English sentence missed, and a Thai member saw English. Only the
    // demo's own figures ("41 more points to Silver") ever resolved.
    //
    // Note the render suite CANNOT catch this: vitest.render.config.ts aliases
    // useCopy to an identity stub, so a green render run is no i18n evidence.
    const vm = mapRatingToViewModel({
      ...base,
      tier: "Gold",
      points_to_next: 88,
      next_tier: "Platinum",
    });

    const thaiTemplate = translateCopy(vm.pointsToNextTier, "th");
    expect(thaiTemplate).not.toBe(vm.pointsToNextTier);
    expect(thaiTemplate).toContain("{points}");
    expect(thaiTemplate).toContain("{tier}");

    const rendered = fillPointsAndTier(thaiTemplate, {
      points: vm.pointsToNext,
      tier: vm.nextTier ?? vm.tier,
    });
    expect(rendered).toBe("อีก 88 คะแนนถึง Platinum");
    // No placeholder may leak to a member.
    expect(rendered).not.toMatch(/\{[a-z]+\}/);
  });

  it("given Thai > then the unconditionally-English strings are translated too", () => {
    const vm = mapRatingToViewModel(base);

    // progressLabel and the row points were previously rendered with no tc() at
    // all, so "pts" was English even for the demo.
    expect(
      fillProgressLabel(translateCopy(vm.progressLabel, "th"), {
        current: vm.score,
        max: vm.maxScore,
      }),
    ).toBe("250 / 1000 คะแนน");
    expect(fillRowPoints(translateCopy(RATING_ROW_POINTS_TEMPLATE, "th"), 20)).toBe("+20 คะแนน");
  });

  it("given the top of the ladder > then it uses the no-next-tier templates", () => {
    const vm = mapRatingToViewModel({
      ...base,
      tier: "Platinum",
      points_to_next: 0,
      next_tier: null,
    });

    expect(vm.nextTier).toBeNull();
    expect(vm.pointsToNextTier).toBe("You're at {tier}!");
    expect(vm.boostTitle).toBe("You're a {tier} member!");
    expect(
      fillPointsAndTier(vm.pointsToNextTier, { points: vm.pointsToNext, tier: vm.tier }),
    ).toBe("You're at Platinum!");
  });

  it("given the design-parity fallback > then its rows carry destinations too", () => {
    const vm = mapRatingToViewModel(null);
    expect(vm.todoRows.length).toBeGreaterThan(0);
    for (const row of vm.todoRows) {
      expect(row.href).toBeTruthy();
      expect(row.href).not.toBe("/");
    }
  });
});
