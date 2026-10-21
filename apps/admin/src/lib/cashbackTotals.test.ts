import { describe, it, expect } from "vitest";
import {
  ggcWithdrawableDisplay,
  mcbWalletDisplay,
  totalEarnedCashback,
} from "./cashbackTotals";

describe("ggcWithdrawableDisplay", () => {
  it("renders the netted figure to two decimals with a THB suffix", () => {
    expect(ggcWithdrawableDisplay({ netAmountTHB: 80 })).toBe("80.00 THB");
    expect(ggcWithdrawableDisplay({ netAmountTHB: 4296.5723 })).toBe(
      "4296.57 THB",
    );
    // Zero is a legitimate ANSWER when the API actually reports it — distinct
    // from not knowing, which must never render as zero.
    expect(ggcWithdrawableDisplay({ netAmountTHB: 0 })).toBe("0.00 THB");
  });

  it("cuts the figure to 2 decimals, never rounds (#3106)", () => {
    expect(ggcWithdrawableDisplay({ netAmountTHB: 24.958 })).toBe("24.95 THB");
    expect(ggcWithdrawableDisplay({ netAmountTHB: 0.1 + 0.2 })).toBe(
      "0.30 THB",
    );
    expect(ggcWithdrawableDisplay({ netAmountTHB: 97.87000000000012 })).toBe(
      "97.87 THB",
    );
  });

  it("never renders a number when the balance could not be read", () => {
    // The load-bearing assertion. `checkWithdraw` throws 503
    // MANUAL_CASHBACK_POLICY_UNRESOLVED for a member with an unverified manual
    // offer policy. "0.00 THB" there would tell an operator the member has no
    // withdrawable funds, and they could refuse a legitimate payout on it.
    expect(ggcWithdrawableDisplay({ isError: true })).toBe("Unavailable");
    expect(ggcWithdrawableDisplay({ isError: true, netAmountTHB: 999 })).toBe(
      "Unavailable",
    );
    for (const netAmountTHB of [null, undefined, NaN, Infinity]) {
      expect(ggcWithdrawableDisplay({ netAmountTHB })).toBe("Unavailable");
    }
  });

  it("shows a loading placeholder rather than a stale or zero figure", () => {
    expect(ggcWithdrawableDisplay({ isPending: true })).toBe("…");
    // Pending wins over a value, so a previous member's figure cannot flash while
    // the next one loads.
    expect(ggcWithdrawableDisplay({ isPending: true, netAmountTHB: 500 })).toBe(
      "…",
    );
  });
});

/**
 * These expectations changed deliberately, so a future reader does not "restore"
 * them: they used to encode the double-count as the contract (165 + 50 + 30 = 245).
 * The approved bucket is already GROSS lifetime cashback including money already
 * withdrawn, so adding settled withdrawals counted every GoGoCash-funded payout
 * twice. The withdrawal rows below are retained precisely so that a regression
 * re-adding them fails instead of passing unnoticed.
 */
describe("totalEarnedCashback", () => {
  it("given approved cashback and settled withdrawals > ignores the withdrawals", () => {
    const detail = {
      totalsByStatusAndCurrency: [
        { status: "approved", totalTHB: 165 },
        { status: "pending", totalTHB: 999 },
      ],
      withdrawList: [
        { status: "approved", amount_net: 50 },
        { status: "approved", amount_net: 30 },
      ],
    };
    // Lifetime earned is the approved bucket alone. Withdrawing does not reduce
    // what was earned, and it certainly does not increase it.
    expect(totalEarnedCashback(detail)).toBe(165);
  });

  it("given no approved conversion row > returns zero, never a withdrawal total", () => {
    const detail = {
      totalsByStatusAndCurrency: [{ status: "pending", totalTHB: 999 }],
      withdrawList: [{ status: "approved", amount_net: 40 }],
    };
    // A member with a settled withdrawal but no approved bucket is a data
    // inconsistency; reporting 40 "earned" would invent an earning record out of a
    // payout. Zero is the honest answer.
    expect(totalEarnedCashback(detail)).toBe(0);
  });

  it("ignores withdrawals of every status, settled or not", () => {
    const detail = {
      totalsByStatusAndCurrency: [{ status: "approved", totalTHB: 100 }],
      withdrawList: [
        { status: "pending", amount_net: 70 },
        { status: "rejected", amount_net: 20 },
        { status: "approved", amount_net: 10 },
        { status: "paid", amount_net: 15 },
        { status: "completed", amount_net: 25 },
      ],
    };
    // Also pins the settled-status question that made this function suspicious in
    // the first place: it used to match `=== "approved"` alone, so `paid` and
    // legacy `completed` were silently dropped. Now no withdrawal status matters,
    // so that inconsistency is gone rather than merely widened.
    expect(totalEarnedCashback(detail)).toBe(100);
  });

  it("given only the pending conversion bucket > returns zero", () => {
    const detail = {
      totalsByStatusAndCurrency: [{ status: "pending", totalTHB: 500 }],
      withdrawList: [],
    };
    // Pending cashback is not yet earned — the network can still reject it.
    expect(totalEarnedCashback(detail)).toBe(0);
  });

  it("given an approved row missing totalTHB > treats it as zero", () => {
    const detail = {
      totalsByStatusAndCurrency: [{ status: "approved" }],
      withdrawList: [{ status: "approved", amount_net: 40 }],
    };
    expect(totalEarnedCashback(detail)).toBe(0);
  });

  it("given null or undefined detail > returns zero", () => {
    expect(totalEarnedCashback(null)).toBe(0);
    expect(totalEarnedCashback(undefined)).toBe(0);
  });

  it("given empty rows > returns zero", () => {
    expect(
      totalEarnedCashback({ totalsByStatusAndCurrency: [], withdrawList: [] }),
    ).toBe(0);
  });
});

describe("mcbWalletDisplay", () => {
  /**
   * The reported row. A member held 565.09, requested 400.00, and nothing had
   * been paid — so the tile showing only "165.09 THB" looked like a wallet that
   * had been drained. All four figures now have to be on it.
   */
  const reportedRow = {
    totalMyCashbackTHB: 565.09,
    availableTHB: 165.09,
    withdrawnTHB: 0,
    pendingTHB: 400,
  };

  it("given a held balance > then states total, paid, on hold and what is left", () => {
    const display = mcbWalletDisplay({ detail: reportedRow });

    expect(display.headline).toBe("165.09 THB");
    expect(display.hasAmount).toBe(true);
    expect(display.breakdown).toEqual([
      { label: "Total", value: "565.09 THB" },
      { label: "Withdrawn (paid)", value: "0.00 THB" },
      { label: "On hold (pending)", value: "400.00 THB" },
    ]);
  });

  it("given a hold > then it is never described as withdrawn", () => {
    // The whole point of the split: 400.00 is reserved, not sent. One combined
    // "withdrawn" line would have told the operator the money had gone.
    const display = mcbWalletDisplay({ detail: reportedRow });
    const withdrawn = display.breakdown.find((r) =>
      r.label.startsWith("Withdrawn"),
    );

    expect(withdrawn?.value).toBe("0.00 THB");
  });

  it("given the three parts > then they reconcile to the headline", () => {
    const display = mcbWalletDisplay({
      detail: {
        totalMyCashbackTHB: 1000,
        availableTHB: 649.25,
        withdrawnTHB: 250.5,
        pendingTHB: 100.25,
      },
    });

    expect(display.headline).toBe("649.25 THB");
    expect(display.breakdown.map((r) => r.value)).toEqual([
      "1000.00 THB",
      "250.50 THB",
      "100.25 THB",
    ]);
    // Actually add the rendered rows up, rather than trusting the strings: this
    // is the arithmetic an operator does in their head off the tile.
    const amount = (label: string) =>
      Number(
        display.breakdown
          .find((r) => r.label === label)
          ?.value.replace(" THB", ""),
      );
    expect(
      amount("Total") -
        amount("Withdrawn (paid)") -
        amount("On hold (pending)"),
    ).toBeCloseTo(Number(display.headline.replace(" THB", "")), 2);
  });

  it("given values carrying more than two decimals > then the headline stays the server figure", () => {
    // Each figure is cut on its own (#3106: cut, never rounded), so the rows
    // can land 0.01 from the headline. The headline must NOT be re-derived from
    // them to close that gap: it is the same number the payout cap and the
    // customer app read, and a tile quietly disagreeing with those is worse
    // than a satang of drift.
    const display = mcbWalletDisplay({
      detail: {
        totalMyCashbackTHB: 565.098,
        availableTHB: 65.089,
        withdrawnTHB: 100.003,
        pendingTHB: 400.015,
      },
    });

    expect(display.headline).toBe("65.08 THB");
    expect(display.breakdown.map((r) => r.value)).toEqual([
      "565.09 THB",
      "100.00 THB",
      "400.01 THB",
    ]);
  });

  it("given a request in flight > then says so and shows no figures", () => {
    const display = mcbWalletDisplay({ detail: reportedRow, isPending: true });

    expect(display.headline).toBe("…");
    expect(display.hasAmount).toBe(false);
    expect(display.breakdown).toEqual([]);
  });

  it("given a failed read > then reports unavailable rather than zero", () => {
    // The pre-fix tile printed "0 THB" here, asserting an empty wallet to an
    // operator about to refuse a payout.
    const display = mcbWalletDisplay({ isError: true });

    expect(display.headline).toBe("Unavailable");
    expect(display.breakdown).toEqual([]);
  });

  it("given a missing or non-finite available figure > then reports unavailable", () => {
    expect(mcbWalletDisplay({ detail: {} }).headline).toBe("Unavailable");
    expect(mcbWalletDisplay({ detail: null }).headline).toBe("Unavailable");
    expect(
      mcbWalletDisplay({ detail: { availableTHB: Number.NaN } }).headline,
    ).toBe("Unavailable");
  });

  it("given an unclaimed account or an unlinked member > then no currency is shown at all", () => {
    // Neither is a zero balance: nobody is authorised to draw against it, so
    // printing an amount would put a figure in front of the operator that no
    // link supports.
    const unclaimed = mcbWalletDisplay({
      detail: { availableTHB: 0, myCashbackAccountUnlinked: true },
    });
    const unlinked = mcbWalletDisplay({
      detail: { availableTHB: 0, myCashbackUserUnlinked: true },
    });

    expect(unclaimed.headline).toBe("Unclaimed");
    expect(unlinked.headline).toBe("Not linked");
    expect(unclaimed.breakdown).toEqual([]);
    expect(unlinked.breakdown).toEqual([]);
  });

  it("given an API that predates the breakdown > then shows the headline alone, not zeroes", () => {
    // Admin and API deploy separately. Inventing 0.00 for a figure the server
    // never sent would be a confident lie during the skew window.
    const display = mcbWalletDisplay({ detail: { availableTHB: 165.09 } });

    expect(display.headline).toBe("165.09 THB");
    expect(display.breakdown).toEqual([]);
  });

  it("given a genuine zero > then it is reported, because that is an answer", () => {
    const display = mcbWalletDisplay({
      detail: {
        totalMyCashbackTHB: 0,
        availableTHB: 0,
        withdrawnTHB: 0,
        pendingTHB: 0,
      },
    });

    expect(display.headline).toBe("0.00 THB");
    expect(display.breakdown).toHaveLength(3);
  });

  it("given a contested balance drawn below zero > then the negative is shown honestly", () => {
    // Documented and reachable: a pre-#810 row stamped with several accounts is
    // deducted in full from every linked member. Clamping it to zero would hide
    // the very state an operator has to see.
    const display = mcbWalletDisplay({
      detail: {
        totalMyCashbackTHB: 1000,
        availableTHB: -200,
        withdrawnTHB: 1200,
        pendingTHB: 0,
      },
    });

    expect(display.headline).toBe("-200.00 THB");
    // And it is not captioned as money the member can draw.
    expect(display.caption).toBe("over-drawn");
  });

  it("given a positive balance > then the caption names the headline as what is left", () => {
    expect(mcbWalletDisplay({ detail: { availableTHB: 165.09 } }).caption).toBe(
      "left to withdraw",
    );
    // Zero is not over-drawn.
    expect(mcbWalletDisplay({ detail: { availableTHB: 0 } }).caption).toBe(
      "left to withdraw",
    );
  });
});
