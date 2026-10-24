import { describe, it, expect } from "vitest";
import {
  isValidCashbackAddition,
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
