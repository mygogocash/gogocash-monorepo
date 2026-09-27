import { describe, expect, it } from "vitest";

import { formatMaxCap, isMaxCapOn, maxCapCurrency } from "./offerMaxCap";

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
