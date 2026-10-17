import { describe, expect, it } from "vitest";

import {
  WITHDRAW_QUICK_AMOUNTS,
  cutThb,
  withdrawAmountInput,
  withdrawConfirmationId,
  withdrawGuideMethods,
} from "@mobile/screens/guide/withdraw/withdrawGuideModel";
import type { PayoutMethod } from "@mobile/withdraw/payoutMethodModel";

/*
 * Withdraw, design B (owner approved 2026-10-14, canvas "ถอนเงิน" WdrR3*):
 * the small rules the page draws from. Money is cut to 2 decimals, never
 * rounded (owner rule, 2026-10-02).
 */
describe("cutThb", () => {
  it("cutThb > given more than 2 decimals > cuts them instead of rounding", () => {
    expect(cutThb(24.958)).toBe("24.95");
    expect(cutThb(97.87000000000012)).toBe("97.87");
  });

  it("cutThb > given thousands > groups them with commas and keeps 2 decimals", () => {
    expect(cutThb(3180.249)).toBe("3,180.24");
    expect(cutThb(600.5)).toBe("600.50");
    expect(cutThb(0)).toBe("0.00");
  });

  it("cutThb > given float noise like 6.37 x 100 > keeps the written cents", () => {
    expect(cutThb(6.37)).toBe("6.37");
  });
});

describe("withdrawAmountInput", () => {
  it("withdrawAmountInput > given a quick amount > writes it as the box shows it, no commas", () => {
    expect(WITHDRAW_QUICK_AMOUNTS).toEqual([100, 500, 1000]);
    expect(withdrawAmountInput(1000)).toBe("1000.00");
  });

  it("withdrawAmountInput > given the whole balance > cuts it, never rounding up past it", () => {
    expect(withdrawAmountInput(3180.249)).toBe("3180.24");
  });
});

describe("withdrawConfirmationId", () => {
  it("withdrawConfirmationId > given the service envelope > reads the record id", () => {
    expect(withdrawConfirmationId({ data: { _id: "wd-1", status: "pending" }, status: "success" })).toBe("wd-1");
  });

  it("withdrawConfirmationId > given a bare record > reads its id", () => {
    expect(withdrawConfirmationId({ _id: "wd-2", status: "pending" })).toBe("wd-2");
  });

  it("withdrawConfirmationId > given nothing usable > is null", () => {
    expect(withdrawConfirmationId(null)).toBeNull();
    expect(withdrawConfirmationId({ data: { _id: "  " } })).toBeNull();
  });
});

describe("withdrawGuideMethods", () => {
  const method = (id: string, type: PayoutMethod["type"]): PayoutMethod => ({
    accountName: "ทดสอบ | Test",
    accountNo: "1234567890",
    bankName: type === "crypto" ? "Crypto Wallet" : "Kasikorn Bank",
    id,
    isDefault: false,
    type,
  });

  it("withdrawGuideMethods > given a session-only crypto wallet > leaves it out (the page pays THB to a bank or PromptPay)", () => {
    expect(withdrawGuideMethods([method("a", "bank"), method("b", "crypto"), method("c", "promptpay")]).map((m) => m.id)).toEqual(["a", "c"]);
  });
});
