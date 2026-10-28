import { describe, expect, it } from "vitest";

import {
  isMaxCapDraft,
  MAX_CAP_OFF_COPY,
  MAX_CAP_REQUIRED_MESSAGE,
  maxCapCurrency,
  parseMaxCapAmount,
} from "./offerMaxCap";

describe("offerMaxCap (#2849)", () => {
  it("maxCapCurrency > THB for a THB or blank pay currency, USD for any other", () => {
    expect(maxCapCurrency("THB")).toBe("THB");
    expect(maxCapCurrency(" thb ")).toBe("THB");
    expect(maxCapCurrency("")).toBe("THB");
    expect(maxCapCurrency(null)).toBe("THB");
    expect(maxCapCurrency("SGD")).toBe("USD");
    expect(maxCapCurrency("usd")).toBe("USD");
  });

  it("isMaxCapDraft > digits and one dot with up to 2 decimals, nothing else", () => {
    for (const ok of ["", "7", "7.", "7.5", "7.55", ".5"]) {
      expect(isMaxCapDraft(ok)).toBe(true);
    }
    for (const bad of ["5abc", "1.234", "1.2.3", "1e3", "-5", " 5"]) {
      expect(isMaxCapDraft(bad)).toBe(false);
    }
  });

  it("parseMaxCapAmount > only an amount above 0, never a parseFloat guess", () => {
    expect(parseMaxCapAmount("50")).toBe(50);
    expect(parseMaxCapAmount(" 7.5 ")).toBe(7.5);
    for (const bad of ["", ".", "0", "0.00", "5abc", "1.234", "-5"]) {
      expect(parseMaxCapAmount(bad)).toBeNull();
    }
  });

  it("bound > at most 7 whole digits, so a larger amount is refused, not rounded or sent as 1e+21", () => {
    expect(isMaxCapDraft("9999999.99")).toBe(true);
    expect(parseMaxCapAmount("9999999.99")).toBe(9999999.99);
    for (const big of [
      "12345678",
      "123456789",
      "99999999.5",
      "1000000000000000000000",
    ]) {
      expect(isMaxCapDraft(big)).toBe(false);
      expect(parseMaxCapAmount(big)).toBeNull();
    }
  });

  it("copy > Off names the platform-wide safety cap, and the refusal says what to do", () => {
    expect(MAX_CAP_OFF_COPY).toBe(
      "Off: no shop cap, so the platform-wide safety cap applies.",
    );
    expect(MAX_CAP_REQUIRED_MESSAGE).toBe(
      "Enter a Max cap above 0, or switch Max cap Off.",
    );
  });
});
