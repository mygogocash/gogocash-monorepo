import { describe, expect, it } from "vitest";

import { FIXTURE_FEE_COUPONS } from "./feeCouponFixtures";
import {
  buildFeeCouponSavePayload,
  feeCouponStatusWords,
  feeCouponTitle,
  feeCouponToForm,
  feeTakesOffWords,
  formCanSave,
  twelveFreeWithdrawalsForm,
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
