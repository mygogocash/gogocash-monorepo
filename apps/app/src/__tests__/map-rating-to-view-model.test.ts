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

  it("given the design-parity fallback > then its rows carry destinations too", () => {
    const vm = mapRatingToViewModel(null);
    expect(vm.todoRows.length).toBeGreaterThan(0);
    for (const row of vm.todoRows) {
      expect(row.href).toBeTruthy();
      expect(row.href).not.toBe("/");
    }
  });
});
