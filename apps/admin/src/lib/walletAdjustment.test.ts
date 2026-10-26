import { describe, it, expect } from "vitest";
import {
  isValidCashbackAddition,
  isValidRewardCredit,
  isValidWalletFreezeReason,
} from "./walletAdjustment";

describe("isValidCashbackAddition", () => {
  it("given a positive amount and a reason > then valid", () => {
    expect(isValidCashbackAddition("100", "Goodwill bonus")).toBe(true);
  });

  it("given an empty amount > then invalid", () => {
    expect(isValidCashbackAddition("", "reason")).toBe(false);
  });

  it("given a zero amount > then invalid", () => {
    expect(isValidCashbackAddition("0", "reason")).toBe(false);
  });

  it("given a negative amount > then invalid", () => {
    expect(isValidCashbackAddition("-50", "reason")).toBe(false);
  });

  it("given a non-numeric amount > then invalid", () => {
    expect(isValidCashbackAddition("abc", "reason")).toBe(false);
  });

  it("given a blank reason > then invalid", () => {
    expect(isValidCashbackAddition("100", "   ")).toBe(false);
  });
});

describe("isValidRewardCredit (#3114)", () => {
  // Every refusal below keeps the reference, so the case fails on the order
  // field it names and not on the old rule that compensation needs a reference.
  const COMPENSATION = {
    amount: "50",
    kind: "compensation" as const,
    reason: "Order not tracked",
    reference: "Shopee #EXAMPLE123",
    partner: "involve",
    shopOfferId: "4648",
    orderNumber: "LZ2410ABC123",
  };

  it("a compensation with a partner, a whole shop offer ID above 0 and a valid order number is valid", () => {
    expect(isValidRewardCredit(COMPENSATION)).toBe(true);
  });

  it("a reference is optional for a compensation", () => {
    expect(isValidRewardCredit({ ...COMPENSATION, reference: "" })).toBe(true);
  });

  it.each([
    ["no partner", { partner: "" }],
    ["a partner other than Involve", { partner: "shopee" }],
    [
      "AccessTrade, whose rows carry no order number yet",
      { partner: "accesstrade" },
    ],
    ["Optimise, whose rows carry no order number yet", { partner: "optimise" }],
    ["no shop offer ID", { shopOfferId: "" }],
    ["a shop offer ID of 0", { shopOfferId: "0" }],
    ["a shop offer ID that is not whole", { shopOfferId: "4648.5" }],
    ["a negative shop offer ID", { shopOfferId: "-3" }],
    ["no order number", { orderNumber: "" }],
    ["an order number of 2 characters", { orderNumber: "AB1" }],
    ["an order number with no digit", { orderNumber: "ORDER" }],
    ["an order number that is a date", { orderNumber: "2026-10-20" }],
    ["an order number with a space", { orderNumber: "LZ 2410" }],
  ])("refuses a compensation with %s", (_label, patch) => {
    expect(isValidRewardCredit({ ...COMPENSATION, ...patch })).toBe(false);
  });

  it("accepts a full-width, padded order number, which the API folds the same way", () => {
    expect(
      isValidRewardCredit({
        ...COMPENSATION,
        orderNumber: "　lz２４１０abc１２３ ",
      }),
    ).toBe(true);
  });

  it("a prize or a giveaway ignores the order fields", () => {
    expect(
      isValidRewardCredit({
        amount: "25",
        kind: "prize",
        reason: "Quest winner",
        reference: "",
        partner: "",
        shopOfferId: "",
        orderNumber: "",
      }),
    ).toBe(true);
    expect(
      isValidRewardCredit({
        amount: "20",
        kind: "giveaway",
        reason: "October winner",
        reference: "",
        partner: "accesstrade",
        shopOfferId: "x",
        orderNumber: "AB1",
      }),
    ).toBe(true);
  });
});

describe("isValidWalletFreezeReason (#3479)", () => {
  it("given fewer than 5 characters after trimming > then invalid", () => {
    expect(isValidWalletFreezeReason("   abcd   ")).toBe(false);
    expect(isValidWalletFreezeReason("")).toBe(false);
  });

  it("given 5 to 500 characters after trimming > then valid", () => {
    expect(isValidWalletFreezeReason("  abcde  ")).toBe(true);
    expect(isValidWalletFreezeReason("x".repeat(500))).toBe(true);
  });

  it("given more than 500 characters > then invalid", () => {
    expect(isValidWalletFreezeReason("x".repeat(501))).toBe(false);
  });
});
