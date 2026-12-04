import { describe, expect, it } from "vitest";
import { resolveWithdrawFeeAndMin } from "@mobile/withdraw/resolveWithdrawFeeAndMin";

describe("resolveWithdrawFeeAndMin", () => {
  it("resolveWithdrawFeeAndMin > given global_withdraw_fee for THB > then uses global over lane fee", () => {
    const result = resolveWithdrawFeeAndMin("backend", {
      netAmount: 1000,
      netAmountTHB: 1000,
      totalPayoutTHB: 1000,
      totalPayoutUSD: 30,
      feeAmountTHB: 20,
      fee: {
        fee_withdraw_thb: 20,
        minimum_withdraw_thb: 300,
        global_withdraw_fee: 30,
        global_minimum_withdraw: 400,
        global_withdraw_currency: "THB",
      },
    });
    expect(result).toEqual({ fee: 30, min: 400 });
  });

  it("resolveWithdrawFeeAndMin > given global currency mismatch > then uses lane THB fee", () => {
    const result = resolveWithdrawFeeAndMin("backend", {
      netAmount: 1000,
      netAmountTHB: 1000,
      totalPayoutTHB: 1000,
      totalPayoutUSD: 30,
      feeAmountTHB: 20,
      fee: {
        fee_withdraw_thb: 20,
        minimum_withdraw_thb: 300,
        global_withdraw_fee: 30,
        global_minimum_withdraw: 400,
        global_withdraw_currency: "USD",
      },
    });
    expect(result).toEqual({ fee: 20, min: 300 });
  });
});

/**
 * The minimum is 50 THB on the GoGoCash leg — the figure the back office sets
 * and the one a live wallet reports.
 *
 * The old fallback invented 300. That is six times the real floor, and it is
 * the number a customer sees whenever the wallet response omits the field: a
 * wallet holding 85 THB would be told it cannot withdraw at all, while the API
 * would have accepted the request.
 */
describe("resolveWithdrawFeeAndMin > the minimum floor", () => {
  const wallet = (fee: Record<string, unknown>) => ({
    netAmount: 1000,
    netAmountTHB: 1000,
    totalPayoutTHB: 1000,
    totalPayoutUSD: 30,
    feeAmountTHB: 20,
    fee,
  });

  /**
   * #2185 Phase 1b. `usd-lane-default` exists for the ~190 markets that live
   * only in the Mongo registry, so the mirror has to be handed that registry.
   * Without it BR misses the lane and quotes the USD scalar minimum of 10,
   * while the API — which does pass the registry — accepts 5. The member is
   * then refused a withdrawal the server would have taken.
   */
  const brazil = [
    {
      iso2: "BR",
      name: "Brazil",
      timezone: "America/Sao_Paulo",
      locale_ids: ["en" as const],
      payout_rails: ["crypto" as const],
      fee_lane: "USD" as const,
    },
  ];

  it("given a registry-only USD-lane market > then it matches the API lane default", () => {
    expect(
      resolveWithdrawFeeAndMin(
        "backend",
        wallet({ fee_withdraw_usd: 2, minimum_withdraw_usd: 10 }),
        "BR",
        brazil,
      ),
    ).toEqual({ fee: 1, min: 5 });
  });

  it("given the registry has not loaded yet > then Thailand stays on the THB lane", () => {
    expect(
      resolveWithdrawFeeAndMin(
        "backend",
        wallet({ fee_withdraw_thb: 20, minimum_withdraw_thb: 50 }),
        "TH",
        [],
      ),
    ).toEqual({ fee: 20, min: 50 });
  });

  it("given fixtures > then the minimum matches the configured 50, not 300", () => {
    expect(resolveWithdrawFeeAndMin("fixtures", null)).toEqual({
      fee: 20,
      min: 50,
    });
  });

  it("given a wallet that omits every minimum > then it falls back to 50", () => {
    expect(
      resolveWithdrawFeeAndMin("backend", wallet({ fee_withdraw_thb: 20 })),
    ).toMatchObject({ min: 50 });
  });

  /** A configured minimum always wins; the fallback is only for its absence. */
  it("given the back office set a minimum > then that is used, not the fallback", () => {
    expect(
      resolveWithdrawFeeAndMin(
        "backend",
        wallet({
          global_withdraw_fee: 20,
          global_minimum_withdraw: 100,
          global_withdraw_currency: "THB",
        }),
      ),
    ).toMatchObject({ min: 100 });

    expect(
      resolveWithdrawFeeAndMin(
        "backend",
        wallet({ fee_withdraw_thb: 20, minimum_withdraw_thb: 25 }),
      ),
    ).toMatchObject({ min: 25 });
  });
})
