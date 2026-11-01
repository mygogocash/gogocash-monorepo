import { describe, expect, it } from "vitest";

import { FIXTURE_FEE_COUPONS } from "./feeCouponFixtures";
import {
  buildFeeCouponEditBody,
  buildFeeCouponSavePayload,
  emptyFeeCouponForm,
  feeCouponStatusWords,
  feeCouponTitle,
  feeCouponToForm,
  feeTakesOffWords,
  formCanSave,
  twelveFreeWithdrawalsForm,
  type FeeCouponForm,
} from "./feeCouponsModel";

describe("fee coupons model", () => {
  it("words full waiver, percent and fixed amounts", () => {
    expect(feeTakesOffWords(FIXTURE_FEE_COUPONS[0]!)).toBe("Full fee waiver");
    expect(feeTakesOffWords(FIXTURE_FEE_COUPONS[1]!)).toBe("50% off the fee");
    expect(feeTakesOffWords(FIXTURE_FEE_COUPONS[2]!)).toMatch(
      /10\.00 THB off the fee/,
    );
  });

  it("shows Made by the system when the name is blank", () => {
    expect(feeCouponTitle(FIXTURE_FEE_COUPONS[3]!)).toEqual({
      title: "Made by the system",
      sub: "SYS001",
    });
  });

  it("keeps the coupon currency on edit, never forces THB", () => {
    const form = feeCouponToForm(FIXTURE_FEE_COUPONS[3]!);
    expect(form.currency).toBe("USD");
    const payload = buildFeeCouponSavePayload(form, {
      editingId: FIXTURE_FEE_COUPONS[3]!._id,
    });
    expect(payload.currency).toBe("USD");
    expect(payload).not.toHaveProperty("code");
  });

  it("12 free withdrawals preset waives with 12 uses", () => {
    const form = twelveFreeWithdrawalsForm("FREEWD12");
    expect(form.name).toBe("12 free withdrawals");
    expect(form.discount_mode).toBe("waive");
    expect(form.usage_per_user).toBe("12");
    expect(formCanSave(form, null)).toBe(true);
  });

  it("marks ended and live statuses", () => {
    expect(
      feeCouponStatusWords(FIXTURE_FEE_COUPONS[2]!, new Date("2026-11-01")),
    ).toBe("Ended");
    expect(
      feeCouponStatusWords(FIXTURE_FEE_COUPONS[0]!, new Date("2026-11-01")),
    ).toBe("Live");
  });
});

describe("fee coupons model: Bangkok days and edit bodies (#5157)", () => {
  // 01:30 on 1 Nov 2026 in Bangkok, while the UTC day is still 31 Oct.
  const earlyMorning = new Date("2026-10-31T18:30:00.000Z");
  // Saved on Bangkok days, 01/11/2026 to 30/11/2026.
  const bangkokDays = {
    ...FIXTURE_FEE_COUPONS[1]!,
    start_at: "2026-10-31T17:00:00.000Z",
    end_at: "2026-11-30T16:59:59.999Z",
  };
  // "Half fee" was saved on UTC days (2026-10-01T00:00Z to 2026-12-31T23:59:59Z).
  const halfFee = FIXTURE_FEE_COUPONS[1]!;

  it("a new coupon's boxes default to Bangkok days", () => {
    const form = emptyFeeCouponForm(earlyMorning);
    expect([form.start_at, form.end_at]).toEqual(["2026-11-01", "2026-12-01"]);
  });

  it("the 12 free withdrawals preset starts today and ends 365 days on, Bangkok", () => {
    const form = twelveFreeWithdrawalsForm(
      "FREEWD12",
      new Date("2027-03-31T18:30:00.000Z"),
    );
    expect([form.start_at, form.end_at]).toEqual(["2027-04-01", "2028-03-31"]);
  });

  it("a coupon saved on Bangkok days loads its typed days and saves the same instants", () => {
    const form = feeCouponToForm(bangkokDays);
    expect([form.start_at, form.end_at]).toEqual(["2026-11-01", "2026-11-30"]);
    const payload = buildFeeCouponSavePayload(form, { editingId: null });
    expect([payload.start_at, payload.end_at]).toEqual([
      "2026-10-31T17:00:00.000Z",
      "2026-11-30T16:59:59.999Z",
    ]);
  });

  it("an edit that changes nothing sends nothing", () => {
    const from = feeCouponToForm(halfFee);
    expect(
      buildFeeCouponEditBody({ ...from }, from, halfFee._id),
    ).toStrictEqual({});
  });

  it("a rename of a coupon saved on UTC days sends exactly { name }", () => {
    const from = feeCouponToForm(halfFee);
    expect(
      buildFeeCouponEditBody(
        { ...from, name: "Half fee two" },
        from,
        halfFee._id,
      ),
    ).toStrictEqual({ name: "Half fee two" });
  });

  it("each control sends only its own key", () => {
    const from = feeCouponToForm(halfFee);
    const edit = (change: Partial<FeeCouponForm>) =>
      buildFeeCouponEditBody({ ...from, ...change }, from, halfFee._id);
    expect(edit({ disabled: true })).toStrictEqual({ disabled: true });
    expect(edit({ end_at: "2026-12-31" })).toStrictEqual({
      end_at: "2026-12-31T16:59:59.999Z",
    });
    expect(edit({ start_at: "2026-10-02" })).toStrictEqual({
      start_at: "2026-10-01T17:00:00.000Z",
    });
    expect(edit({ discount_mode: "waive" })).toStrictEqual({
      discount_mode: "waive",
      discount_value: 0,
    });
    expect(edit({ unlimited_quantity: false })).toStrictEqual({
      unlimited_quantity: false,
      quantity: 100,
    });
    expect(edit({ usage_per_user: "3" })).toStrictEqual({ usage_per_user: 3 });
  });

  it("an edit of a USD coupon never sends currency, code or applies_to", () => {
    const usd = FIXTURE_FEE_COUPONS[3]!;
    const from = feeCouponToForm(usd);
    expect(
      buildFeeCouponEditBody({ ...from, name: "Dollar perk" }, from, usd._id),
    ).toStrictEqual({ name: "Dollar perk" });
  });
});
