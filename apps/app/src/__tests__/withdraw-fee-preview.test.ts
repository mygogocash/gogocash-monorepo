import { describe, expect, it } from "vitest";
import {
  isWithdrawAmountAboveAvailableBalance,
  localWithdrawFeePreview,
} from "@mobile/withdraw/withdrawFeePreview";

describe("localWithdrawFeePreview", () => {
  it("localWithdrawFeePreview > given amount and fee > then remaining cashback is balance minus amount", () => {
    const result = localWithdrawFeePreview({
      amount: 500,
      availableBalance: 1000,
      baseFee: 20,
      minWithdraw: 300,
    });
    expect(result).toMatchObject({
      you_will_receive: 480,
      remaining_cashback: 500,
      final_fee: 20,
    });
  });

  it("localWithdrawFeePreview > given discount > then reduces final fee", () => {
    const result = localWithdrawFeePreview({
      amount: 500,
      availableBalance: 1000,
      baseFee: 20,
      minWithdraw: 300,
      discount: 20,
    });
    expect(result).toMatchObject({
      final_fee: 0,
      you_will_receive: 500,
      remaining_cashback: 500,
    });
  });

  it("localWithdrawFeePreview > given a displayed full THB balance with fractional satang > then compares canonical satang", () => {
    // #3106: 88.386 is displayed cut, as 88.38, and that is the full balance.
    const result = localWithdrawFeePreview({
      amount: 88.38,
      availableBalance: 88.386,
      baseFee: 20,
      minWithdraw: 50,
    });

    expect(result).toMatchObject({
      available_balance: 88.38,
      final_fee: 20,
      remaining_cashback: 0,
      you_will_receive: 68.38,
    });
  });

  // #3106 (founder approval 2026-10-21): the balance is cut, never rounded,
  // so a member can withdraw at most what they are shown.
  it("localWithdrawFeePreview > given 10.555 THB > then allows 10.55 and refuses 10.56", () => {
    const input = { availableBalance: 10.555, baseFee: 0, minWithdraw: 0 };
    expect(localWithdrawFeePreview({ ...input, amount: 10.55 })).toMatchObject({
      available_balance: 10.55,
      remaining_cashback: 0,
    });
    expect(localWithdrawFeePreview({ ...input, amount: 10.56 })).toEqual({
      ok: false,
      reason: "insufficient_balance",
    });
  });

  it("localWithdrawFeePreview > given exactly 10.55 THB > then still allows 10.55 exactly", () => {
    expect(
      localWithdrawFeePreview({
        amount: 10.55,
        availableBalance: 10.55,
        baseFee: 0,
        minWithdraw: 0,
      }),
    ).toMatchObject({ available_balance: 10.55, remaining_cashback: 0 });
  });

  it("localWithdrawFeePreview > given 0.005 THB > then 0.01 is above the balance", () => {
    expect(
      localWithdrawFeePreview({
        amount: 0.01,
        availableBalance: 0.005,
        baseFee: 0,
        minWithdraw: 0,
      }),
    ).toEqual({ ok: false, reason: "insufficient_balance" });
  });

  it("localWithdrawFeePreview > given 49.999 THB and the 50 THB minimum > then the minimum is not withdrawable", () => {
    expect(
      localWithdrawFeePreview({
        amount: 50,
        availableBalance: 49.999,
        baseFee: 20,
        minWithdraw: 50,
      }),
    ).toEqual({ ok: false, reason: "insufficient_balance" });
  });

  it("localWithdrawFeePreview > given 70.555 THB > then the fee-inclusive quote is built on 70.55", () => {
    expect(
      localWithdrawFeePreview({
        amount: 70.55,
        availableBalance: 70.555,
        baseFee: 20,
        minWithdraw: 50,
      }),
    ).toEqual({
      available_balance: 70.55,
      min_withdraw: 50,
      base_fee: 20,
      discount: 0,
      final_fee: 20,
      you_will_receive: 50.55,
      remaining_cashback: 0,
      currency: "THB",
    });
  });

  it("localWithdrawFeePreview > given float noise in the balance > then never cuts a whole satang away", () => {
    expect(
      localWithdrawFeePreview({
        amount: 0.3,
        availableBalance: 0.1 + 0.2,
        baseFee: 0,
        minWithdraw: 0,
      }),
    ).toMatchObject({ available_balance: 0.3 });
  });

  // The approval covers whole satang; token lanes keep the six-decimal
  // comparison, which never loses a micro-unit at large balances.
  it("isWithdrawAmountAboveAvailableBalance > given a six-decimal token balance > then keeps the six-decimal comparison", () => {
    expect(
      isWithdrawAmountAboveAvailableBalance(1.000001, 1.0000009, "USDC"),
    ).toBe(false);
    expect(
      isWithdrawAmountAboveAvailableBalance(1.000002, 1.0000009, "USDC"),
    ).toBe(true);
    expect(isWithdrawAmountAboveAvailableBalance(10.555, 10.555, "USD")).toBe(
      false,
    );
    expect(
      isWithdrawAmountAboveAvailableBalance(12345.000007, 12345.000007, "USDT"),
    ).toBe(false);
  });

  it("localWithdrawFeePreview > given an amount at least one satang above balance > then still rejects", () => {
    expect(
      localWithdrawFeePreview({
        amount: 88.4,
        availableBalance: 88.39,
        baseFee: 20,
        minWithdraw: 50,
      }),
    ).toEqual({ ok: false, reason: "insufficient_balance" });
  });

  it("localWithdrawFeePreview > given a fractional-satang THB request > then rejects the unsupported precision", () => {
    expect(
      localWithdrawFeePreview({
        amount: 88.394,
        availableBalance: 88.39,
        baseFee: 20,
        minWithdraw: 50,
      }),
    ).toEqual({ ok: false, reason: "invalid_amount" });
  });
});
