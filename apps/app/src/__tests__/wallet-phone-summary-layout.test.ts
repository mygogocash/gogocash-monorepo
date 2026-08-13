import { describe, expect, it } from "vitest";

import { resolveWalletPhoneSummaryLayout } from "@mobile/account/walletMetricIdentity";
import type { WalletMetricId } from "@mobile/api/walletMapper";

/*
 * Founder call 2026-08-13, after comparing three mockups: on a phone the summary drops
 * "Withdrawable — GoGoCash" and lays the rest out two-by-two, with a linked MyCashback
 * balance joining full-width at the BOTTOM.
 *
 * The dropped row is a duplicate on phone and only there: the hero card directly above
 * reads the same `gogocashWithdrawable` metric. On DESKTOP there is no hero card, and
 * that row is where the Withdraw CTA hangs — which is why this helper describes the
 * phone layout only and the desktop list is untouched.
 */
const metric = (metricId: WalletMetricId, label: string) => ({ label, metricId });

const ALL = [
  metric("gogocashWithdrawable", "Withdrawable — GoGoCash"),
  metric("pending", "Pending"),
  metric("rejected", "Rejected"),
  metric("myCashback", "MyCashback"),
  metric("totalEarned", "Total earned cashback"),
  metric("totalWithdrawn", "Total withdrawn"),
];

/** The four without a linked MyCashback account, in source order. */
const WITHOUT_LINK = ALL.filter((m) => m.metricId !== "myCashback");

describe("resolveWalletPhoneSummaryLayout", () => {
  it("given the hero shows it already > then the GoGoCash row is dropped", () => {
    const { grid, linked } = resolveWalletPhoneSummaryLayout(WITHOUT_LINK);

    expect(grid.map((m) => m.metricId)).not.toContain("gogocashWithdrawable");
    expect(linked).toBeUndefined();
  });

  it("given a member with no MyCashback link > then exactly four cells, in reading order", () => {
    const { grid } = resolveWalletPhoneSummaryLayout(WITHOUT_LINK);

    // Live movement first, lifetime totals second — the pairs the two-by-two encodes.
    expect(grid.map((m) => m.metricId)).toEqual([
      "pending",
      "rejected",
      "totalEarned",
      "totalWithdrawn",
    ]);
  });

  it("given a linked MyCashback account > then it joins at the bottom, not in the grid", () => {
    const { grid, linked } = resolveWalletPhoneSummaryLayout(ALL);

    // Source order puts MyCashback between `rejected` and `totalEarned`; leaving it
    // there would break the two-by-two into an odd row and bury a live balance among
    // lifetime totals.
    expect(grid.map((m) => m.metricId)).toEqual([
      "pending",
      "rejected",
      "totalEarned",
      "totalWithdrawn",
    ]);
    expect(linked?.metricId).toBe("myCashback");
  });

  it("given a metric the layout does not name > then it is kept, never silently dropped", () => {
    // A future row must surface rather than vanish: a missing money figure is the one
    // failure mode this helper must not have.
    const withNew = [...WITHOUT_LINK, metric("totalAccumulated" as WalletMetricId, "Something new")];

    expect(
      resolveWalletPhoneSummaryLayout(withNew).grid.map((m) => m.metricId),
    ).toContain("totalAccumulated");
  });

  it("given rows the backend omitted > then it lays out what it was given", () => {
    const { grid, linked } = resolveWalletPhoneSummaryLayout([
      metric("pending", "Pending"),
      metric("totalEarned", "Total earned cashback"),
    ]);

    expect(grid.map((m) => m.metricId)).toEqual(["pending", "totalEarned"]);
    expect(linked).toBeUndefined();
  });
});
