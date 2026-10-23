import { describe, expect, it } from "vitest";

import {
  mapCheckWithdrawToWalletMetrics,
  resolveWalletListCheckMetricExtras,
} from "@mobile/api/walletMapper";
import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";
import {
  WALLET_GUIDE_LEDGER_METRICS,
  walletGuideLedgerMoney,
} from "@mobile/screens/guide/wallet/walletGuideModel";

/**
 * The wallet's numbers did not add up (production, 2026-10-24): Total earned
 * ฿406.36, Withdrawable ฿306.36, Withdrawn ฿80.00. The member's one withdrawal
 * was ฿100 gross, ฿80 net — the ฿20 withdrawal fee came off the balance and
 * showed nowhere. list-check now reports the fee, the withdrawals still in
 * progress (at their gross amount) and the net balance adjustment, so
 *
 *   earned − withdrawn − fees − in progress + adjustments = withdrawable.
 */

const PRODUCTION_LIST_CHECK = {
  allConversions: [],
  withdrawList: [],
  totalsByStatusAndCurrency: [{ status: "approved", totalTHB: 406.36 }],
  withdrawSumThbApproved: { netAmount: 80, count: 1 },
  withdrawFeeSumThbApproved: { feeAmount: 20, count: 1 },
  withdrawSumThbInProgress: { grossAmount: 0, count: 0 },
  walletAdjustmentSumThb: { netAmount: 0, count: 0 },
};

const CHECK = {
  netAmount: 8.55,
  netAmountTHB: 306.36,
  totalPayoutTHB: 306.36,
  totalPayoutUSD: 8.55,
};

const ALL_FIXTURES = [
  ...webWalletCashbackSummary.metrics,
  ...WALLET_GUIDE_LEDGER_METRICS,
];

function byId(metrics: ReturnType<typeof mapCheckWithdrawToWalletMetrics>) {
  return Object.fromEntries(metrics.map((m) => [m.metricId, m]));
}

describe("resolveWalletListCheckMetricExtras > withdrawal fees, in progress, adjustments", () => {
  it("given the production example > then the fee is 20 and nothing is in progress or adjusted", () => {
    const extras = resolveWalletListCheckMetricExtras(PRODUCTION_LIST_CHECK);

    expect(extras.withdrawalFeesAmountTHB).toBe(20);
    expect(extras.withdrawalsInProgressAmountTHB).toBe(0);
    expect(extras.walletAdjustmentAmountTHB).toBe(0);
  });

  it("given an older API without the new fields > then each reads 0, not undefined and not a crash", () => {
    const { withdrawFeeSumThbApproved, withdrawSumThbInProgress, walletAdjustmentSumThb, ...older } =
      PRODUCTION_LIST_CHECK;
    void withdrawFeeSumThbApproved;
    void withdrawSumThbInProgress;
    void walletAdjustmentSumThb;

    const extras = resolveWalletListCheckMetricExtras(older);

    expect(extras.withdrawalFeesAmountTHB).toBe(0);
    expect(extras.withdrawalsInProgressAmountTHB).toBe(0);
    expect(extras.walletAdjustmentAmountTHB).toBe(0);
  });

  it("given malformed summaries > then garbage reads 0 and numeric strings are read", () => {
    const extras = resolveWalletListCheckMetricExtras({
      ...PRODUCTION_LIST_CHECK,
      withdrawFeeSumThbApproved: [20],
      withdrawSumThbInProgress: { grossAmount: "1,250.50" },
      walletAdjustmentSumThb: null,
    });

    expect(extras.withdrawalFeesAmountTHB).toBe(0);
    expect(extras.withdrawalsInProgressAmountTHB).toBe(1250.5);
    expect(extras.walletAdjustmentAmountTHB).toBe(0);
  });

  it("given a net debit adjustment > then the sign is kept", () => {
    const extras = resolveWalletListCheckMetricExtras({
      ...PRODUCTION_LIST_CHECK,
      walletAdjustmentSumThb: { netAmount: -6.36, count: 1 },
    });

    expect(extras.walletAdjustmentAmountTHB).toBe(-6.36);
  });
});

describe("mapCheckWithdrawToWalletMetrics > the new keyed rows (#1347 pattern)", () => {
  it("given the production example > then the figures on screen add up to the withdrawable balance", () => {
    const m = byId(
      mapCheckWithdrawToWalletMetrics(
        CHECK,
        ALL_FIXTURES,
        resolveWalletListCheckMetricExtras(PRODUCTION_LIST_CHECK),
      ),
    );

    expect(m.withdrawalFees?.amount).toBe("20.00");
    expect(m.withdrawalsInProgress?.amount).toBe("0.00");
    expect(m.walletAdjustments?.amount).toBe("0.00");
    const reconciled =
      (m.totalEarned?.amountTHB ?? NaN) -
      (m.totalWithdrawn?.amountTHB ?? NaN) -
      (m.withdrawalFees?.amountTHB ?? NaN) -
      (m.withdrawalsInProgress?.amountTHB ?? NaN) +
      (m.walletAdjustments?.amountTHB ?? NaN);
    expect(reconciled).toBeCloseTo(m.gogocashWithdrawable?.amountTHB ?? NaN, 6);
  });

  it("given the rows in any order > then each amount follows its metricId, not its position", () => {
    const shuffled = [...WALLET_GUIDE_LEDGER_METRICS].reverse();
    const metrics = mapCheckWithdrawToWalletMetrics(CHECK, shuffled, {
      walletAdjustmentAmountTHB: 15,
      withdrawalFeesAmountTHB: 20,
      withdrawalsInProgressAmountTHB: 50,
    });

    expect(metrics.map((m) => [m.metricId, m.amountTHB])).toEqual([
      ["walletAdjustments", 15],
      ["withdrawalsInProgress", 50],
      ["withdrawalFees", 20],
    ]);
  });

  it("given a net debit > then amountTHB keeps the sign and amount is the cut magnitude", () => {
    const m = byId(
      mapCheckWithdrawToWalletMetrics(CHECK, WALLET_GUIDE_LEDGER_METRICS, {
        walletAdjustmentAmountTHB: -6.369,
      }),
    );

    expect(m.walletAdjustments?.amountTHB).toBe(-6.369);
    expect(m.walletAdjustments?.amount).toBe("6.36");
  });

  it("given no list-check extras > then every new row is 0.00 — fixture amounts never leak", () => {
    const metrics = mapCheckWithdrawToWalletMetrics(CHECK, WALLET_GUIDE_LEDGER_METRICS);

    expect(metrics.map((m) => m.amount)).toEqual(["0.00", "0.00", "0.00"]);
    expect(metrics.map((m) => m.amountTHB)).toEqual([0, 0, 0]);
  });
});

describe("walletGuideLedgerMoney > what the Wallet's status grid shows", () => {
  const map = (extras: Parameters<typeof mapCheckWithdrawToWalletMetrics>[2]) =>
    mapCheckWithdrawToWalletMetrics(CHECK, ALL_FIXTURES, extras);

  it("given the production example > then fees read ฿20.00 and the other two tiles are hidden", () => {
    expect(walletGuideLedgerMoney(map(resolveWalletListCheckMetricExtras(PRODUCTION_LIST_CHECK)))).toEqual({
      adjustments: null,
      fees: "฿20.00",
      inProgress: null,
    });
  });

  it("given no fees yet > then the fee tile still shows ฿0.00", () => {
    expect(walletGuideLedgerMoney(map({})).fees).toBe("฿0.00");
  });

  it("given money in progress and adjustments > then both show, adjustments signed", () => {
    expect(
      walletGuideLedgerMoney(
        map({ walletAdjustmentAmountTHB: -6.36, withdrawalFeesAmountTHB: 20, withdrawalsInProgressAmountTHB: 1250.5 }),
      ),
    ).toEqual({ adjustments: "-฿6.36", fees: "฿20.00", inProgress: "฿1,250.50" });
    expect(walletGuideLedgerMoney(map({ walletAdjustmentAmountTHB: 15 })).adjustments).toBe("+฿15.00");
  });

  it("given an amount below one satang > then the tile stays hidden rather than showing ฿0.00", () => {
    const money = walletGuideLedgerMoney(
      map({ walletAdjustmentAmountTHB: -0.004, withdrawalsInProgressAmountTHB: 0.009 }),
    );
    expect(money.adjustments).toBeNull();
    expect(money.inProgress).toBeNull();
  });

  it("given the rows are missing (fixture build) > then fees read ฿0.00 and the rest stay hidden", () => {
    expect(walletGuideLedgerMoney(webWalletCashbackSummary.metrics)).toEqual({
      adjustments: null,
      fees: "฿0.00",
      inProgress: null,
    });
  });
});
