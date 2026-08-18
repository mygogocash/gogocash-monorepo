import { describe, expect, it } from "vitest";

import { resolveWithdrawAmountBreakdown } from "./withdrawAmountBreakdown";

describe("resolveWithdrawAmountBreakdown", () => {
  // The founder's real case: 2,233.94 GGC + 58.29 MCB, 20 THB fee.
  it("given a GGC row with an MCB companion > then splits both legs and nets the fee", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 2233.94,
        percent_fee: 0,
        withdraw_fee_final: 20,
        currency: "THB",
        mycashback_companion: { amount_total: 58.29 },
      }),
    ).toEqual({
      ggc: 2233.94,
      mcb: 58.29,
      fee: 20,
      total: 2272.23,
      currency: "THB",
    });
  });

  // "MCB only appears for the conversion that included MCB amount."
  it("given no companion > then mcb is null so the line is not rendered", () => {
    const result = resolveWithdrawAmountBreakdown({
      amount_total: 500,
      percent_fee: 0,
      withdraw_fee_final: 20,
      currency: "THB",
    });
    expect(result.mcb).toBeNull();
    expect(result.total).toBe(480);
  });

  it("given a companion of 0 THB > then mcb is null so the line is not rendered", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 500,
        percent_fee: 0,
        withdraw_fee_final: 20,
        currency: "THB",
        mycashback_companion: { amount_total: 0 },
      }).mcb,
    ).toBeNull();
  });

  // percent_fee is hardcoded to 0 on bank transfers, so `withdraw_fee_final`
  // must win whenever it is present — otherwise every bank transfer reads as a
  // zero-fee payout.
  it("given both fee fields > then the absolute final fee wins over the percentage", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 1000,
        percent_fee: 5,
        withdraw_fee_final: 20,
        currency: "THB",
      }).fee,
    ).toBe(20);
  });

  // Crypto rows carry a percentage and no withdraw_fee_final.
  it("given only a percentage fee > then converts it to an absolute amount", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 500,
        percent_fee: 5,
        currency: "USD",
      }),
    ).toEqual({
      ggc: 500,
      mcb: null,
      fee: 25,
      total: 475,
      currency: "USD",
    });
  });

  it("given no fee information at all > then charges nothing", () => {
    expect(
      resolveWithdrawAmountBreakdown({ amount_total: 300, currency: "THB" }),
    ).toMatchObject({ ggc: 300, fee: 0, total: 300 });
  });

  it("given a fee larger than the amount > then floors the total at 0 instead of going negative", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 10,
        withdraw_fee_final: 20,
        currency: "THB",
      }).total,
    ).toBe(0);
  });

  it("given missing or malformed amounts > then degrades to zeros rather than NaN", () => {
    expect(resolveWithdrawAmountBreakdown({ currency: "THB" })).toEqual({
      ggc: 0,
      mcb: null,
      fee: 0,
      total: 0,
      currency: "THB",
    });
  });

  // Floating-point guard: 0.1 + 0.2 style drift must not leak into a payout
  // figure an operator reads before releasing money.
  it("given values that drift in binary floating point > then rounds to 2dp", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 0.1,
        currency: "THB",
        mycashback_companion: { amount_total: 0.2 },
      }).total,
    ).toBe(0.3);
  });
});
