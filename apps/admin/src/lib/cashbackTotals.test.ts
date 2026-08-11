import { describe, it, expect } from "vitest";
import { ggcWithdrawableDisplay, totalEarnedCashback } from "./cashbackTotals";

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
