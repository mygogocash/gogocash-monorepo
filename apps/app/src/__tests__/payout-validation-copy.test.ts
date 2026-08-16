import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS,
  PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS,
  canonicalThaiMobile,
} from "@gogocash/contracts";

/**
 * Payout validation copy added with the server-side enforcement work.
 *
 * `tc()` resolves Thai by looking up the ENGLISH text itself, so rewording
 * either string silently drops its reviewed Thai and a Thai member reads
 * English with nothing failing. These assertions are the fence.
 */
describe("payout validation copy resolves to Thai", () => {
  it.each([
    "Enter a valid Thai mobile number.",
    "Account number must be 4-20 digits.",
  ])("%s has reviewed Thai", (english) => {
    const thai = translateCopy(english, "th");

    expect(thai).not.toBe(english);
    expect(thai.trim()).not.toBe("");
    // Thai script, not a placeholder or an English fallback.
    expect(thai).toMatch(/[฀-๿]/);
  });

  it("the account-number message states the bounds the API actually enforces", () => {
    // A static literal is required for tc() to resolve, so the numbers cannot
    // be interpolated from the shared constants — this keeps them honest.
    expect(PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS).toBe(4);
    expect(PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS).toBe(20);
  });

  it("the mobile rule the copy describes is the shared one", () => {
    // The replaced copy said "at least 9 digits", which accepted a 25-digit
    // "phone" and disagreed with the account-setup flow on the same number.
    expect(canonicalThaiMobile("812345678")).toBe("0812345678");
    expect(canonicalThaiMobile("0812345678")).toBe("0812345678");
  });
});
