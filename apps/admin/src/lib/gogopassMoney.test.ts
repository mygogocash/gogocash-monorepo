import { describe, expect, it } from "vitest";

import { formatMinorUnits, gogopassStoreLabel } from "./gogopassMoney";

describe("formatMinorUnits", () => {
  it("given satang > then formats baht with the ISO code suffix", () => {
    expect(formatMinorUnits(4900, "THB")).toBe("49.00 THB");
    expect(formatMinorUnits(49000, "THB")).toBe("490.00 THB");
    expect(formatMinorUnits(5, "THB")).toBe("0.05 THB");
    expect(formatMinorUnits(0, "THB")).toBe("0.00 THB");
  });

  it("given a refund > then keeps the minus sign", () => {
    expect(formatMinorUnits(-4900, "THB")).toBe("-49.00 THB");
    expect(formatMinorUnits(-1, "thb")).toBe("-0.01 THB");
  });

  it("given a large amount > then groups thousands without float drift", () => {
    expect(formatMinorUnits(123456789, "THB")).toBe("1,234,567.89 THB");
    expect(formatMinorUnits(Number.MAX_SAFE_INTEGER, "THB")).toBe(
      "90,071,992,547,409.91 THB",
    );
  });

  it("given zero- and three-decimal currencies > then uses their ISO exponent", () => {
    expect(formatMinorUnits(120000, "VND")).toBe("120,000 VND");
    expect(formatMinorUnits(1234, "KWD")).toBe("1.234 KWD");
  });

  it("given no amount, a float or a bad currency > then shows the fallback, never a guess", () => {
    expect(formatMinorUnits(null, "THB")).toBe("—");
    expect(formatMinorUnits(49.5, "THB")).toBe("—");
    expect(formatMinorUnits(4900, null)).toBe("—");
    expect(formatMinorUnits(4900, "baht")).toBe("—");
    expect(formatMinorUnits(undefined, "THB", "Not reported")).toBe(
      "Not reported",
    );
  });
});

describe("gogopassStoreLabel", () => {
  it("names the stores an operator knows and keeps unknown keys readable", () => {
    expect(gogopassStoreLabel("app_store")).toBe("App Store");
    expect(gogopassStoreLabel("play_store")).toBe("Google Play");
    expect(gogopassStoreLabel("stripe")).toBe("Web (Stripe)");
    expect(gogopassStoreLabel("rc_billing")).toBe("Web (RevenueCat Billing)");
    expect(gogopassStoreLabel("promotional")).toBe("Promotional");
    expect(gogopassStoreLabel("amazon")).toBe("amazon");
    expect(gogopassStoreLabel(null)).toBe("—");
  });
});
