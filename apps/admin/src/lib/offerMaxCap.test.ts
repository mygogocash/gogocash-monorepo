import { describe, expect, it } from "vitest";

import {
  formatMaxCap,
  isMaxCapDraft,
  isMaxCapOn,
  maxCapCurrency,
  parseMaxCapAmount,
} from "./offerMaxCap";

describe("maxCapCurrency", () => {
  it("given a shop that pays in THB (or names no currency) > then the cap is in THB", () => {
    expect(maxCapCurrency("THB")).toBe("THB");
    expect(maxCapCurrency(" thb ")).toBe("THB");
    expect(maxCapCurrency("")).toBe("THB");
    expect(maxCapCurrency(undefined)).toBe("THB");
  });

  it("given a shop that pays in any other money > then the cap is in USD, the money that purchase is paid in", () => {
    expect(maxCapCurrency("USD")).toBe("USD");
    expect(maxCapCurrency("CNY")).toBe("USD");
    expect(maxCapCurrency("MYR")).toBe("USD");
  });
});

describe("isMaxCapOn", () => {
  it("given a positive cap > then the switch is On", () => {
    expect(isMaxCapOn(50)).toBe(true);
  });

  it("given no cap, 0 or a negative number > then the switch is Off (#2837: 0 is not a cap)", () => {
    expect(isMaxCapOn(null)).toBe(false);
    expect(isMaxCapOn(undefined)).toBe(false);
    expect(isMaxCapOn(0)).toBe(false);
    expect(isMaxCapOn(-5)).toBe(false);
  });
});

describe("formatMaxCap", () => {
  it("given the switch is Off > then it reads None", () => {
    expect(formatMaxCap(0, "THB")).toBe("None");
    expect(formatMaxCap(null, "USD")).toBe("None");
  });

  it("given a cap > then it reads the amount and the currency", () => {
    expect(formatMaxCap(50, "THB")).toBe("50 THB");
    expect(formatMaxCap(1500, "USD")).toBe("1,500 USD");
  });
});

describe("isMaxCapDraft", () => {
  it("given digits with at most one dot and 2 decimals, or nothing yet > then the box takes it", () => {
    for (const text of ["", "5", "50", "7.", "7.5", "0.25", ".5"]) {
      expect(isMaxCapDraft(text)).toBe(true);
    }
  });

  it("given letters, a sign, an exponent, a second dot or a third decimal > then the box refuses it", () => {
    for (const text of ["5abc", "-5", "1e3", "1.2.3", "1.234", " 5", "5,000"]) {
      expect(isMaxCapDraft(text)).toBe(false);
    }
  });
});

describe("parseMaxCapAmount", () => {
  it("given an amount above 0 > then it is the cap", () => {
    expect(parseMaxCapAmount("50")).toBe(50);
    expect(parseMaxCapAmount("7.5")).toBe(7.5);
    expect(parseMaxCapAmount(" 0.25 ")).toBe(0.25);
  });

  it("given text parseFloat would half-read, like 5abc > then there is no cap, never 5", () => {
    expect(parseMaxCapAmount("5abc")).toBeNull();
    expect(parseMaxCapAmount("1e3")).toBeNull();
    expect(parseMaxCapAmount("1.234")).toBeNull();
  });

  it("given nothing, a lone dot, 0 or a negative > then there is no cap (0 is never a cap)", () => {
    for (const text of ["", " ", ".", "0", "0.00", "-5"]) {
      expect(parseMaxCapAmount(text)).toBeNull();
    }
  });
});
