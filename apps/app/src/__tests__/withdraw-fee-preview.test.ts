import { describe, expect, it } from "vitest";
import { localWithdrawFeePreview } from "@mobile/withdraw/withdrawFeePreview";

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
    const result = localWithdrawFeePreview({
      amount: 88.39,
      availableBalance: 88.386,
      baseFee: 20,
      minWithdraw: 50,
    });

    expect(result).toMatchObject({
      available_balance: 88.39,
      final_fee: 20,
      remaining_cashback: 0,
      you_will_receive: 68.39,
    });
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
