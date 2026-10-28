import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import { normalizeCheckWithdrawResponse, withdrawProcessingDaysLabel } from "../api/walletTypes";

describe("withdrawProcessingDaysLabel", () => {
  it("withdrawProcessingDaysLabel > given a min below a max > then shows the range", () => {
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 3, withdraw_processing_days_max: 5 })).toBe("3-5");
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 1, withdraw_processing_days_max: 2 })).toBe("1-2");
  });

  it("withdrawProcessingDaysLabel > given min equal to max > then shows one number", () => {
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 3, withdraw_processing_days_max: 3 })).toBe("3");
  });

  it("withdrawProcessingDaysLabel > given missing, inverted or out-of-range values > then falls back to 3-5", () => {
    expect(withdrawProcessingDaysLabel(undefined)).toBe("3-5");
    expect(withdrawProcessingDaysLabel({})).toBe("3-5");
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 5, withdraw_processing_days_max: 3 })).toBe("3-5");
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 0, withdraw_processing_days_max: 5 })).toBe("3-5");
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 2.5, withdraw_processing_days_max: 5 })).toBe("3-5");
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 3, withdraw_processing_days_max: 31 })).toBe("3-5");
    expect(withdrawProcessingDaysLabel({ withdraw_processing_days_min: 1, withdraw_processing_days_max: 1 })).toBe("3-5");
  });
});

describe("normalizeCheckWithdrawResponse > processing days", () => {
  function feeWith(min: unknown, max: unknown) {
    return normalizeCheckWithdrawResponse({
      netAmountTHB: 3180.24,
      totalPayoutTHB: 3500,
      fee: { withdraw_processing_days_max: max, withdraw_processing_days_min: min },
    })?.fee;
  }

  it("normalizeCheckWithdrawResponse > given fee processing days 4 and 6 > then keeps both", () => {
    expect(feeWith(4, 6)).toMatchObject({ withdraw_processing_days_min: 4, withdraw_processing_days_max: 6 });
  });

  it("normalizeCheckWithdrawResponse > given a processing day as a string, a fraction or zero > then drops that value", () => {
    expect(feeWith("4", 6)?.withdraw_processing_days_min).toBeUndefined();
    expect(feeWith(4.5, 6)?.withdraw_processing_days_min).toBeUndefined();
    expect(feeWith(4, 0)?.withdraw_processing_days_max).toBeUndefined();
  });
});

describe("withdraw guide copy > the business-day range", () => {
  it("copy > given the accountant note > fills the range in en, th and vi", () => {
    const template = "Our accountant checks every request, then pays into your account within {days} business days";
    expect(translateCopy(template, "en", { days: "3-5" })).toBe("Our accountant checks every request, then pays into your account within 3-5 business days");
    expect(translateCopy(template, "th", { days: "3-5" })).toBe("ฝ่ายบัญชีตรวจสอบทุกคำขอ แล้วโอนเข้าบัญชีภายใน 3-5 วันทำการ");
    expect(translateCopy(template, "vi", { days: "3-5" })).toBe("Kế toán kiểm tra mọi yêu cầu, sau đó chuyển vào tài khoản của bạn trong vòng 3-5 ngày làm việc");
  });

  it("copy > given the paid-into-account rule > fills the range in en, th and vi", () => {
    const template = "Paid into your account within {days} business days";
    expect(translateCopy(template, "en", { days: "3-5" })).toBe("Paid into your account within 3-5 business days");
    expect(translateCopy(template, "th", { days: "3-5" })).toBe("โอนเข้าบัญชีภายใน 3-5 วันทำการ");
    expect(translateCopy(template, "vi", { days: "3-5" })).toBe("Chuyển vào tài khoản trong vòng 3-5 ngày làm việc");
  });

  it("copy > given the paid-out step > fills the range in en, th and vi", () => {
    const template = "Within {days} business days";
    expect(translateCopy(template, "en", { days: "3-5" })).toBe("Within 3-5 business days");
    expect(translateCopy(template, "th", { days: "3-5" })).toBe("ภายใน 3-5 วันทำการ");
    expect(translateCopy(template, "vi", { days: "3-5" })).toBe("Trong vòng 3-5 ngày làm việc");
  });
});
