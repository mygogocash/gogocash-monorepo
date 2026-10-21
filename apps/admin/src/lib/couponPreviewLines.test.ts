import { describe, expect, it } from "vitest";
import { COUPON_FORM_DEFAULTS } from "./couponForm";
import { buildCouponPreviewLines } from "./couponPreviewLines";

function lines(overrides: Record<string, unknown> = {}, brand = "Traveloka") {
  return buildCouponPreviewLines(
    { ...COUPON_FORM_DEFAULTS, ...overrides },
    brand,
  );
}

describe("buildCouponPreviewLines > headline", () => {
  it("given a percent discount > then reads as the customer card does", () => {
    expect(lines({ discount: 8, discount_type: "percent" }).headline).toBe(
      "8% off",
    );
  });

  it("given a percent discount with a max cap > then appends the cap", () => {
    expect(
      lines({
        discount: 8,
        discount_type: "percent",
        max_cap: "100",
        max_cap_enabled: true,
        max_cap_currency: "THB",
      }).headline,
    ).toBe("8% off, up to THB 100");
  });

  it("given a cash discount with a currency > then leads with the currency", () => {
    expect(
      lines({
        discount: 10,
        discount_type: "cash",
        discount_currency: "THB",
      }).headline,
    ).toBe("THB 10 off");
  });

  it("given a fractional discount > then shows two decimal places", () => {
    expect(lines({ discount: 7.5, discount_type: "percent" }).headline).toBe(
      "7.50% off",
    );
  });

  it("given a discount past 2 decimals > then it is cut, never rounded (#3106)", () => {
    expect(lines({ discount: 24.958, discount_type: "percent" }).headline).toBe(
      "24.95% off",
    );
    expect(
      lines({
        discount: 0.1 + 0.2,
        discount_type: "cash",
        discount_currency: "THB",
      }).headline,
    ).toBe("THB 0.30 off");
  });

  it("given no discount type picked yet > then there is no headline", () => {
    expect(lines({ discount: 8 }).headline).toBeNull();
  });

  it("given a cap that is switched off > then the cap is not shown", () => {
    expect(
      lines({
        discount: 8,
        discount_type: "percent",
        max_cap: "100",
        max_cap_enabled: false,
        max_cap_currency: "THB",
      }).headline,
    ).toBe("8% off");
  });
});

describe("buildCouponPreviewLines > conditions", () => {
  it("given eligibility and no minimum > then joins them with a dot", () => {
    expect(lines({ eligibility: "New Traveloka Users Only" }).conditions).toBe(
      "New Traveloka Users Only · One use per person · No minimum spend",
    );
  });

  it("given a minimum spend > then shows the currency and amount", () => {
    expect(
      lines({
        eligibility: "members",
        min_spend: "100",
        min_spend_enabled: true,
        min_spend_currency: "THB",
      }).conditions,
    ).toBe("members · One use per person · Min spend THB 100");
  });

  it("given no eligibility > then the line is only the spend rule", () => {
    expect(lines().conditions).toBe("One use per person · No minimum spend");
  });
});

describe("buildCouponPreviewLines > quantity", () => {
  it("given an unlimited coupon > then everyone is invited", () => {
    expect(lines({ unlimited_amount_enabled: true }).quantity).toBe(
      "Unlimited for you all!",
    );
  });

  it("given a limited coupon > then counts the amount admin typed", () => {
    expect(
      lines({
        unlimited_amount_enabled: false,
        available_code_amount: "100",
      }).quantity,
    ).toBe("Limited for first 100 persons only!");
  });

  it("given limited but no amount typed yet > then there is no line", () => {
    expect(
      lines({ unlimited_amount_enabled: false, available_code_amount: "" })
        .quantity,
    ).toBeNull();
  });
});

describe("buildCouponPreviewLines > period", () => {
  it("given an end date > then reads Now to that date", () => {
    expect(lines({ end_date: "2026-09-30" }).period).toBe("Now to 30 Sep 2026");
  });

  it("given no end date > then there is no period line", () => {
    expect(lines().period).toBeNull();
  });

  it("given a malformed end date > then there is no period line", () => {
    expect(lines({ end_date: "30/09/2026" }).period).toBeNull();
  });
});

describe("buildCouponPreviewLines > brand, name and button", () => {
  it("given a selected brand > then the card is headed with it", () => {
    expect(lines({}, "Traveloka").brand).toBe("Traveloka");
  });

  it("given no brand selected > then there is no brand line", () => {
    expect(lines({}, "").brand).toBeNull();
  });

  it("given a coupon code > then the button reveals it", () => {
    expect(lines({ code_enabled: true, code: "GOTRAVEL2026" }).action).toBe(
      "Get code GOTRAVEL2026",
    );
  });

  it("given no code > then the button is the plain call to action", () => {
    expect(lines({ code_enabled: false, code: "" }).action).toBe(
      "Get code now!",
    );
  });

  it("given the code switch is on but nothing typed > then no code is promised", () => {
    expect(lines({ code_enabled: true, code: "" }).action).toBe(
      "Get code now!",
    );
  });

  it("given a coupon name > then it is carried through untouched", () => {
    expect(lines({ name: "GoTravel2026" }).name).toBe("GoTravel2026");
  });
});

describe("buildCouponPreviewLines > uses per person", () => {
  it("given several uses each > then it counts them, as the card does", () => {
    expect(
      lines({
        eligibility: "members",
        one_time_use_enabled: false,
        usage_per_user: "3",
      }).conditions,
    ).toBe("members · 3 uses per person · No minimum spend");
  });

  it("given the switch off and no number > then no per-person claim is made", () => {
    expect(
      lines({
        eligibility: "members",
        one_time_use_enabled: false,
        usage_per_user: "",
      }).conditions,
    ).toBe("members · No minimum spend");
  });
});
