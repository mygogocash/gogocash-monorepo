import { describe, expect, it } from "vitest";
import { isCheckWithdrawResponse } from "../api/walletTypes";
import {
  mapCheckWithdrawToWalletMetrics,
  resolveWalletListCheckMetricExtras,
} from "../api/walletMapper";

const fixtureMetrics = [
  {
    amount: "3,504.60",
    currency: "THB",
    hint: "tracking",
    label: "Total Accumulated",
    metricId: "totalEarned" as const,
    primary: true,
  },
  {
    amount: "633.60",
    currency: "THB",
    hint: "gogocash",
    label: "Withdrawable — GoGoCash",
    metricId: "gogocashWithdrawable" as const,
    primary: false,
  },
  {
    amount: "1.00",
    currency: "THB",
    hint: "mcb",
    label: "Withdrawable — MyCashback",
    metricId: "myCashback" as const,
    primary: false,
  },
  {
    amount: "1.00",
    currency: "THB",
    hint: "sent",
    label: "Already Withdrawn",
    metricId: "totalWithdrawn" as const,
    primary: false,
  },
] as const;

// Shape from WithdrawService.checkWithdraw (post a329c65 fresh-user fix).
const freshUserResponse = {
  MCBCashback: { availableTHB: 0, availableUSD: 0 },
  availableWithdrawMCBTHB: 0,
  availableWithdrawMCBUSD: 0,
  data: [],
  feeAmount: 1,
  feeAmountTHB: 30,
  feePercentage: 10,
  netAmount: 0,
  netAmountTHB: 0,
  totalPayoutTHB: 0,
  totalPayoutUSD: 0,
};

describe("isCheckWithdrawResponse", () => {
  it("given the live payload > then narrows", () => {
    expect(isCheckWithdrawResponse(freshUserResponse)).toBe(true);
  });

  it("given the wallet fixture, arrays, or null > then rejects", () => {
    expect(isCheckWithdrawResponse({ title: "x", metrics: [] })).toBe(false);
    expect(isCheckWithdrawResponse([])).toBe(false);
    expect(isCheckWithdrawResponse(null)).toBe(false);
  });
});

describe("resolveWalletListCheckMetricExtras", () => {
  it("sums pending conversion totalTHB (local currency) across pending-like statuses", () => {
    const extras = resolveWalletListCheckMetricExtras({
      allConversions: [],
      withdrawList: [],
      totalsByStatusAndCurrency: [
        { status: "pending", totalTHB: 1.31 },
        { status: "Pending", totalTHB: 0.03 },
        { status: "approved", totalTHB: 99 },
        { status: "rejected", totalTHB: 5 },
      ],
      withdrawSumThbApproved: { netAmount: 12.5, count: 1 },
    });

    expect(extras.pendingAmountTHB).toBeCloseTo(1.34, 5);
    expect(extras.withdrawnAmountTHB).toBe(12.5);
    expect(extras.approvedAmountTHB).toBe(99);
  });

  /**
   * #1874 leftover — quarantined is an app-owned hold, not store-pending
   * cashback. Pending means "can still become withdrawable." These rows cannot,
   * so they leave the pending accumulator and sit with rejected so the Failed
   * filter / rejected metric still account for the money.
   */
  it("given quarantined leftover rows > then they leave pending and sum into rejected", () => {
    const extras = resolveWalletListCheckMetricExtras({
      allConversions: [],
      withdrawList: [],
      totalsByStatusAndCurrency: [
        { status: "pending", totalTHB: 2 },
        { status: "quarantined", totalTHB: 5.5 },
        { status: "Quarantined", totalTHB: 0.5 },
        { status: "rejected", totalTHB: 1 },
      ],
      withdrawSumThbApproved: { netAmount: 0, count: 0 },
    });

    expect(extras.pendingAmountTHB).toBeCloseTo(2, 5);
    expect(extras.rejectedAmountTHB).toBeCloseTo(7, 5);
  });

  /**
   * Regression: `paid` is the same settled state as `approved`. It used to be
   * excluded from the approved bucket AND from the pending bucket, so its money
   * vanished from the wallet summary entirely — while the transaction list
   * still rendered the row as "Success".
   */
  it("given a legacy paid row > then it sums into approved, not pending, and never disappears", () => {
    const extras = resolveWalletListCheckMetricExtras({
      allConversions: [],
      withdrawList: [],
      totalsByStatusAndCurrency: [
        { status: "approved", totalTHB: 10 },
        { status: "paid", totalTHB: 40 },
        { status: "Paid", totalTHB: 2 },
        { status: "pending", totalTHB: 7 },
      ],
      withdrawSumThbApproved: { netAmount: 0, count: 0 },
    });

    expect(extras.approvedAmountTHB).toBeCloseTo(52, 5);
    expect(extras.pendingAmountTHB).toBeCloseTo(7, 5);
  });

  /**
   * Padded legacy values must not silently become "pending". Without a trim,
   * '  PAID  ' misses the approved check AND the rejected list, so it lands in
   * the pending accumulator — settled money reported as still-pending.
   */
  it("given padded status values > then they still sum into approved, not pending", () => {
    const extras = resolveWalletListCheckMetricExtras({
      allConversions: [],
      withdrawList: [],
      totalsByStatusAndCurrency: [
        { status: "  approved  ", totalTHB: 10 },
        { status: "  PAID  ", totalTHB: 40 },
        { status: "\tpaid\n", totalTHB: 2 },
        { status: " pending ", totalTHB: 7 },
      ],
      withdrawSumThbApproved: { netAmount: 0, count: 0 },
    });

    expect(extras.approvedAmountTHB).toBeCloseTo(52, 5);
    expect(extras.pendingAmountTHB).toBeCloseTo(7, 5);
  });

  it("returns empty extras for non list-check payloads", () => {
    expect(resolveWalletListCheckMetricExtras(null)).toEqual({});
    expect(resolveWalletListCheckMetricExtras({ netAmountTHB: 1 })).toEqual({});
  });

  it("resolveWalletListCheckMetricExtras > given list-check with empty status totals > then still publishes approvedAmountTHB 0", () => {
    // Empty totals must not omit approvedAmountTHB — omission used to trigger
    // the Total → netAmountTHB fallback and flicker after navigation.
    const extras = resolveWalletListCheckMetricExtras({
      allConversions: [],
      withdrawList: [],
      totalsByStatusAndCurrency: [],
      withdrawSumThbApproved: { netAmount: 0, count: 0 },
    });

    expect(extras).toEqual({
      approvedAmountTHB: 0,
      pendingAmountTHB: 0,
      // #1347 — rejected is published on the same terms as approved/pending:
      // always present once list-check resolves, including 0.
      rejectedAmountTHB: 0,
      // So are the figures that make the wallet add up: an API that does not
      // send them yet reads 0.
      walletAdjustmentAmountTHB: 0,
      withdrawalFeesAmountTHB: 0,
      withdrawalsInProgressAmountTHB: 0,
      withdrawnAmountTHB: 0,
    });
  });
});

describe("mapCheckWithdrawToWalletMetrics", () => {
  it("given a fresh user (all zeros) > then every metric reads 0.00 — fixture amounts never leak", () => {
    const metrics = mapCheckWithdrawToWalletMetrics(
      freshUserResponse,
      fixtureMetrics,
    );

    expect(metrics.map((m) => m.amount)).toEqual([
      "0.00",
      "0.00",
      "0.00",
      "0.00",
    ]);
    expect(metrics[0]).toMatchObject({
      currency: "THB",
      label: "Total Accumulated",
    metricId: "totalEarned" as const,
      primary: true,
    });
  });

  it("mapCheckWithdrawToWalletMetrics > given live net without list-check approved > then Total stays 0.00 (no netAmountTHB fallback)", () => {
    // #1196 — falling Total Accumulated back to withdrawable net painted the
    // wrong concept until list-check arrived, then flipped on remount/refetch.
    const metrics = mapCheckWithdrawToWalletMetrics(
      { ...freshUserResponse, netAmountTHB: 3504.6 },
      fixtureMetrics,
    );

    expect(metrics[0]?.amount).toBe("0.00");
    expect(metrics[1]?.amount).toBe("3,504.60");
  });

  it("#3106 > shows a balance cut to 2 decimals, never more than is there", () => {
    const metrics = mapCheckWithdrawToWalletMetrics(
      { ...freshUserResponse, netAmountTHB: 3504.609 },
      fixtureMetrics,
    );
    expect(metrics[1]?.amount).toBe("3,504.60");
  });

  it("mapCheckWithdrawToWalletMetrics > given #1158 extras > then maps accumulated / GGC / MCB / withdrawn", () => {
    const metrics = mapCheckWithdrawToWalletMetrics(
      { ...freshUserResponse, netAmountTHB: 80 },
      fixtureMetrics,
      {
        approvedAmountTHB: 4296.5723,
        withdrawnAmountTHB: 4007.571,
        myCashbackWithdrawableTHB: 50,
      },
    );

    expect(metrics.map((m) => m.amount)).toEqual([
      "4,296.57",
      "80.00",
      "50.00",
      "4,007.57",
    ]);
  });

  it("mapCheckWithdrawToWalletMetrics > given non-finite myCashbackWithdrawableTHB > then shows 0.00", () => {
    const metrics = mapCheckWithdrawToWalletMetrics(
      { ...freshUserResponse, netAmountTHB: 80 },
      fixtureMetrics,
      {
        approvedAmountTHB: 100,
        withdrawnAmountTHB: 20,
        myCashbackWithdrawableTHB: Number.NaN,
      },
    );

    expect(metrics[2]?.amount).toBe("0.00");
  });
  // #1226 — the Withdraw CTA decides on this number. `amount` is locale
  // formatted (grouping separators, and Thai digits under a Thai locale), so a
  // string compare against "0.00" is not a balance test.
  it("mapCheckWithdrawToWalletMetrics > given live figures > then each metric carries the unformatted amountTHB", () => {
    const metrics = mapCheckWithdrawToWalletMetrics(
      { ...freshUserResponse, netAmountTHB: 4007.57 },
      fixtureMetrics,
      { approvedAmountTHB: 100, withdrawnAmountTHB: 20 },
    );

    expect(metrics[1]?.amount).toBe("4,007.57");
    expect(metrics[1]?.amountTHB).toBe(4007.57);
    // Zero stays a real zero, so the CTA can be withheld without parsing copy.
    expect(metrics[2]?.amountTHB).toBe(0);
  });
});
