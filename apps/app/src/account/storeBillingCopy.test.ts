import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import { goGoPassDeletionWarning, membershipDeletionFaqAnswer } from "./storeBillingCopy";

/*
 * #5116: App Review rejected iOS 1.0.12 (49) under guideline 2.3.10 for naming
 * Google Play inside the app. The deletion FAQ and the deletion warning still
 * did on iOS. Android and the web keep naming every store.
 */
const FAQ_ALL_STORES =
  "No. Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel the subscription first.";
const WARNING_ALL_STORES =
  "Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel GoGoPass first.";

describe("store billing copy (#5116, App Review 2.3.10)", () => {
  it("never names Google Play on iOS, and still names the App Store and the web", () => {
    for (const line of [membershipDeletionFaqAnswer("ios"), goGoPassDeletionWarning("ios")]) {
      expect(line).not.toMatch(/Google Play|Play Store/i);
      expect(line).toContain("App Store");
      expect(line).toContain("web subscription billing");
    }
  });

  it("keeps naming every store on Android and the web", () => {
    for (const os of ["android", "web"]) {
      expect(membershipDeletionFaqAnswer(os)).toBe(FAQ_ALL_STORES);
      expect(goGoPassDeletionWarning(os)).toBe(WARNING_ALL_STORES);
    }
  });

  it("the iOS lines resolve in Thai and Vietnamese, without Google Play", () => {
    expect(translateCopy(membershipDeletionFaqAnswer("ios"), "th")).toBe(
      "ไม่ การลบบัญชี GoGoCash ไม่ได้ยกเลิกการเรียกเก็บเงินผ่าน App Store หรือเว็บ โปรดจัดการหรือยกเลิกการสมัครสมาชิกก่อน",
    );
    expect(translateCopy(membershipDeletionFaqAnswer("ios"), "vi")).toBe(
      "Không. Việc xóa tài khoản GoGoCash không hủy thanh toán gói đăng ký qua App Store hoặc web. Hãy quản lý hoặc hủy gói đăng ký trước.",
    );
    expect(translateCopy(goGoPassDeletionWarning("ios"), "th")).toBe(
      "การลบบัญชี GoGoCash ไม่ได้ยกเลิกการเรียกเก็บเงินผ่าน App Store หรือเว็บ โปรดจัดการหรือยกเลิก GoGoPass ก่อน",
    );
    expect(translateCopy(goGoPassDeletionWarning("ios"), "vi")).toBe(
      "Việc xóa tài khoản GoGoCash không hủy thanh toán gói đăng ký qua App Store hoặc web. Hãy quản lý hoặc hủy GoGoPass trước.",
    );
  });
});
