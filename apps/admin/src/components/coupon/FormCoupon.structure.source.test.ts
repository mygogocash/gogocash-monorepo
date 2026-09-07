import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  new URL("./FormCoupon.tsx", import.meta.url),
  "utf8",
);

/**
 * Owner, 2026-09-05: the coupon form was a generic field loop with every other control
 * injected after "name", which is why the customer card ended up with a
 * free-text description repeating the structured fields. The owner set the
 * running order on 2026-09-05; these assertions are that order, not a
 * restatement of the implementation.
 */
const ORDERED_SLOTS = [
  "{brandPickerFields}",
  "{couponNameField}",
  "{discountFields}",
  "{maxCapFields}",
  "{minSpendFields}",
  "{eligibilityField}",
  "{oneTimeUseFields}",
  "{unlimitedAmountFields}",
  "{availablePeriodFields}",
  "{codeFields}",
  "{couponTermsFields}",
];

describe("FormCoupon layout", () => {
  it("given the brand coupon form > then renders the owner's field order", () => {
    const positions = ORDERED_SLOTS.map((slot) => ({
      slot,
      at: source.indexOf(slot),
    }));

    expect(positions.filter((entry) => entry.at === -1)).toEqual([]);

    const sorted = [...positions].sort((a, b) => a.at - b.at);
    expect(sorted.map((entry) => entry.slot)).toEqual(ORDERED_SLOTS);
  });

  it("given the form > then never asks for a start date or a time", () => {
    expect(source).not.toContain("coupon-valid-start");
    expect(source).not.toContain("TimeFieldHM");
    expect(source).not.toContain("start_time");
  });

  it("given description and terms > then both sit in the terms group, last", () => {
    const termsGroup = source.indexOf("{couponTermsFields}");
    expect(termsGroup).toBeGreaterThan(source.indexOf("{codeFields}"));

    const groupBody = source.slice(source.indexOf("const couponTermsFields"));
    expect(groupBody).toContain('id="description"');
    expect(groupBody).toContain('id="terms_and_conditions"');
  });

  it("given a new coupon > then the category step offers GGQ and Brand", () => {
    expect(source).toContain("GGQ coupon");
    expect(source).toContain("Brand coupon");
  });

  it("given the category step > then GGQ cannot be chosen yet", () => {
    const step = source.slice(source.indexOf("const couponCategoryStep"));
    expect(step).toContain("GGQ_CATEGORY_DISABLED_REASON");
    expect(step).toContain("disabled");
  });

  it("given the form is saved > then the payload is stamped with today", () => {
    expect(source).toContain("today: todayDateValue()");
  });
});

/**
 * Owner, 2026-09-05: below the header line the body is two rows. Row one is the
 * category. Row two is the fields beside a live customer preview, 70/30, and on
 * a narrow screen the preview moves above the fields.
 */
describe("FormCoupon body layout", () => {
  it("given the brand form > then the fields take 70% and the preview 30%", () => {
    expect(source).toContain("lg:w-[70%]");
    // The gutter is taken out of the preview so the fields keep a true 70%.
    expect(source).toContain("lg:w-[calc(30%-1.5rem)]");
  });

  it("given a narrow screen > then the preview stacks above the fields", () => {
    expect(source).toContain("order-2");
    expect(source).toContain("lg:order-1");
    expect(source).toContain("order-1");
    expect(source).toContain("lg:order-2");
  });

  it("given the second row > then it carries the customer preview", () => {
    expect(source).toContain("<CouponPreview");
    expect(source).toContain("form={form}");
  });

  it("given the category step > then it is its own row, above the split", () => {
    expect(source.indexOf("{couponCategoryStep}")).toBeLessThan(
      source.indexOf("lg:w-[70%]"),
    );
  });
});
