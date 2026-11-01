import { describe, expect, it } from "vitest";

import {
  formatMaxCap,
  isMaxCapDraft,
  MAX_CAP_OFF_COPY,
  MAX_CAP_REQUIRED_MESSAGE,
  MAX_CAP_USE_DOT_MESSAGE,
  maxCapCurrency,
  maxCapHasComma,
  parseMaxCapAmount,
  takeMaxCapTyped,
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

  it("isMaxCapDraft > digits and one dot with up to 2 decimals, nothing else; a comma counts as no digit", () => {
    for (const ok of ["", "7", "7.", "7.5", "7.55", ".5", "7,5", "1,000"]) {
      expect(isMaxCapDraft(ok)).toBe(true);
    }
    for (const bad of ["5abc", "1.234", "1.2.3", "1e3", "-5", " 5"]) {
      expect(isMaxCapDraft(bad)).toBe(false);
    }
    expect(isMaxCapDraft("12,345,678")).toBe(false);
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

  it("parseMaxCapAmount > a comma is never read as a digit or a dot, so 7,5 and 1,000 are null", () => {
    expect(parseMaxCapAmount("7,5")).toBeNull();
    expect(parseMaxCapAmount("1,000")).toBeNull();
  });

  it("maxCapHasComma > a comma is caught, so it is refused, never dropped and never read as a dot", () => {
    expect(maxCapHasComma("7,5")).toBe(true);
    expect(maxCapHasComma("1,000")).toBe(true);
    expect(maxCapHasComma("7.5")).toBe(false);
  });

  it("takeMaxCapTyped > a comma is shown as typed, never dropped or turned into a dot", () => {
    expect(takeMaxCapTyped("7", "7,")).toBe("7,");
    expect(takeMaxCapTyped("7,", "7,5")).toBe("7,5");
    expect(takeMaxCapTyped("", "1,000")).toBe("1,000");
  });

  it("takeMaxCapTyped > backspace and a dot take the text as it is, so 7,5 to 7, to 7 drops the comma", () => {
    expect(takeMaxCapTyped("7,5", "7,")).toBe("7,");
    expect(takeMaxCapTyped("7,", "7")).toBe("7");
    expect(takeMaxCapTyped("7,5", "7.5")).toBe("7.5");
    expect(takeMaxCapTyped("7,5", "")).toBe("");
  });

  it("takeMaxCapTyped > digits type on from an empty box and from a kept value, so 5 after a clear is 5", () => {
    expect(takeMaxCapTyped("", "5")).toBe("5");
    expect(takeMaxCapTyped("7", "75")).toBe("75");
    expect(takeMaxCapTyped("1234", "123")).toBe("123");
  });

  it("takeMaxCapTyped > a text that is not a draft keeps the previous value", () => {
    expect(takeMaxCapTyped("50", "5abc")).toBe("50");
    expect(takeMaxCapTyped("50", "12,345,678")).toBe("50");
    expect(takeMaxCapTyped("1.23", "1.234")).toBe("1.23");
  });

  it("copy > the comma refusal says to use a dot", () => {
    expect(MAX_CAP_USE_DOT_MESSAGE).toBe(
      "Use a dot for decimals and no thousands separator, for example 7.5 or 1000.",
    );
  });
});

describe("formatMaxCap (#2849)", () => {
  it.each([0, -1, null, undefined, Number.NaN, Number.POSITIVE_INFINITY])(
    "given %p > then the cap is Off, whatever the currency",
    (value) => {
      expect(formatMaxCap(value, "THB")).toBe("Off");
      expect(formatMaxCap(value, "USD")).toBe("Off");
    },
  );

  it("given an amount above 0 > then it is cut to 2 decimals in the cap's currency", () => {
    expect(formatMaxCap(7.5, "THB")).toBe("7.50 THB");
    expect(formatMaxCap(1000, "USD")).toBe("1,000.00 USD");
    expect(formatMaxCap(7.999, "THB")).toBe("7.99 THB");
  });
});
