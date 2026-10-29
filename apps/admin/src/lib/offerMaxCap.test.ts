import { describe, expect, it } from "vitest";

import {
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

  it("maxCapHasComma > a comma is caught, so it is refused, never dropped and never read as a dot", () => {
    expect(maxCapHasComma("7,5")).toBe(true);
    expect(maxCapHasComma("1,000")).toBe(true);
    expect(maxCapHasComma("7.5")).toBe(false);
  });

  it("takeMaxCapTyped > a comma keeps the box's previous value and raises the dot message", () => {
    expect(takeMaxCapTyped("7", "7,", false)).toEqual({
      text: "7",
      showing: true,
    });
    expect(takeMaxCapTyped("7", "7,5", false)).toEqual({
      text: "7",
      showing: true,
    });
    expect(takeMaxCapTyped("", "1,000", false)).toEqual({
      text: "",
      showing: true,
    });
  });

  it("takeMaxCapTyped > while the message shows, digits typed without a dot do not append, so 7 then 5 stays 7", () => {
    expect(takeMaxCapTyped("7", "75", true)).toEqual({
      text: "7",
      showing: true,
    });
    expect(takeMaxCapTyped("", "5", true)).toEqual({ text: "", showing: true });
  });

  it("takeMaxCapTyped > a dot, a clear or a shorter edit is taken and lowers the message; plain digits still type", () => {
    expect(takeMaxCapTyped("7", "7.", true)).toEqual({
      text: "7.",
      showing: false,
    });
    expect(takeMaxCapTyped("7", "", true)).toEqual({
      text: "",
      showing: false,
    });
    expect(takeMaxCapTyped("1234", "123", true)).toEqual({
      text: "123",
      showing: false,
    });
    expect(takeMaxCapTyped("7", "75", false)).toEqual({
      text: "75",
      showing: false,
    });
  });

  it("copy > the comma refusal says to use a dot", () => {
    expect(MAX_CAP_USE_DOT_MESSAGE).toBe("Use a dot for decimals.");
  });
});
