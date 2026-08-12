import { describe, expect, it } from "vitest";

import { shouldShowUnlinkedCashbackNotice } from "@mobile/account/walletUnclaimedCashbackNotice";

/**
 * #1732 — a member with a real MyCashback balance saw an all-zero wallet and no
 * explanation. The MyCashback row is hidden for unlinked members by design, and
 * their MyCashback-attributed conversions are unreachable from `user._id`, so
 * every figure renders 0.00 with nothing on screen distinguishing "you have
 * earned nothing" from "your balance is not reachable from this account".
 */
describe("shouldShowUnlinkedCashbackNotice", () => {
  const zeroMetrics = [
    { amountTHB: 0 },
    { amountTHB: 0 },
    { amountTHB: 0 },
  ] as const;

  it("shouldShowUnlinkedCashbackNotice > given an unlinked member whose wallet is entirely zero > then shows the notice", () => {
    expect(
      shouldShowUnlinkedCashbackNotice({
        metrics: zeroMetrics,
        myCashbackLinked: false,
        summaryBlocking: false,
      }),
    ).toBe(true);
  });

  it("shouldShowUnlinkedCashbackNotice > given a linked member > then stays silent because MyCashback is already visible to them", () => {
    expect(
      shouldShowUnlinkedCashbackNotice({
        metrics: zeroMetrics,
        myCashbackLinked: true,
        summaryBlocking: false,
      }),
    ).toBe(false);
  });

  it("shouldShowUnlinkedCashbackNotice > given an unlinked member with money on any row > then stays silent so earning members get no noise", () => {
    expect(
      shouldShowUnlinkedCashbackNotice({
        metrics: [{ amountTHB: 0 }, { amountTHB: 12.5 }, { amountTHB: 0 }],
        myCashbackLinked: false,
        summaryBlocking: false,
      }),
    ).toBe(false);
  });

  /**
   * The notice must never appear while list-check is still resolving: an
   * in-flight summary is all zeros, so a load-time flash would tell every
   * member their balance is unreachable and then retract it.
   */
  it("shouldShowUnlinkedCashbackNotice > given the summary shell is still blocking > then stays silent rather than flashing during load", () => {
    expect(
      shouldShowUnlinkedCashbackNotice({
        metrics: zeroMetrics,
        myCashbackLinked: false,
        summaryBlocking: true,
      }),
    ).toBe(false);
  });

  /**
   * Fixture rows carry no `amountTHB` (see WalletMetricView) — that is absence
   * of live money, not a positive balance, so it must not suppress the notice.
   */
  it("shouldShowUnlinkedCashbackNotice > given rows with no live amount > then treats them as zero", () => {
    expect(
      shouldShowUnlinkedCashbackNotice({
        metrics: [{}, {}],
        myCashbackLinked: false,
        summaryBlocking: false,
      }),
    ).toBe(true);
  });

  /**
   * A negative or non-finite amount is not a balance the member can see. It
   * must not be read as "has money" and silently suppress the explanation.
   */
  it("shouldShowUnlinkedCashbackNotice > given a non-finite amount > then does not treat it as a visible balance", () => {
    expect(
      shouldShowUnlinkedCashbackNotice({
        metrics: [{ amountTHB: Number.NaN }],
        myCashbackLinked: false,
        summaryBlocking: false,
      }),
    ).toBe(true);
  });
});
