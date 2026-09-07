import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

// translateCopy reuses the web ICU catalogs via reverse-lookup (shared English value -> catalog key
// -> active-locale string). Pure function, so it's unit-tested here in the source suite.
describe("translateCopy reverse-lookup catalog reuse", () => {
  it("translates shared English copy to Thai", () => {
    expect(translateCopy("Get started earning cashback", "th")).toBe(
      "เริ่มรับเงินคืนได้เลย",
    );
  });

  it("returns the English copy unchanged at the en locale", () => {
    expect(translateCopy("Get started earning cashback", "en")).toBe(
      "Get started earning cashback",
    );
  });

  it("falls back to the input string when no catalog key matches", () => {
    const orphan = "ZZZ string absent from every catalog ZZZ";
    expect(translateCopy(orphan, "th")).toBe(orphan);
  });

  it("translates mobile-only copy from the overlay catalog (no web equivalent)", () => {
    // "Date Range" has no web catalog match; it lives only in mobile-overlay.{en,th}.json,
    // merged into MESSAGES. Proves the overlay survives the reverse-lookup path.
    expect(translateCopy("Date Range", "th")).toBe("ช่วงวันที่");
  });

  // #1187 — new send-error copy must not ship English-only to a Thai-first base.
  it("translates the SMS-unavailable auth copy from the overlay catalog", () => {
    expect(
      translateCopy(
        "We can't send SMS codes right now. Please try again later or sign in with email.",
        "th",
      ),
    ).toBe(
      "ขณะนี้ระบบไม่สามารถส่งรหัส SMS ได้ กรุณาลองใหม่ภายหลัง หรือเข้าสู่ระบบด้วยอีเมล",
    );
  });

  it("translates the combined legal-consent joiner from the overlay catalog", () => {
    expect(translateCopy("and", "th")).toBe("และ");
  });

  it("translates the navigation-bar settings copy from the overlay catalog", () => {
    expect(translateCopy("Navigation bar", "th")).toBe("แถบเมนู");
    expect(
      translateCopy("Choose 3 tabs or 5. Hidden items stay in Profile.", "th"),
    ).toBe("เลือก 3 เมนูหรือ 5 เมนู รายการที่ซ่อนยังอยู่ในโปรไฟล์");
    expect(translateCopy("Country default", "th")).toBe("ตามประเทศ");
    expect(translateCopy("3 tabs", "th")).toBe("3 เมนู");
    expect(translateCopy("5 tabs", "th")).toBe("5 เมนู");
  });

  // #1477 — the blocked-social-tap prompt is the only thing telling a Thai user why
  // the button refused them, so an English fallback here defeats the whole fix.
  it("translates the blocked-consent prompt from the overlay catalog", () => {
    expect(
      translateCopy("Please accept the required terms to continue", "th"),
    ).toBe("กรุณายอมรับเงื่อนไขที่จำเป็นเพื่อดำเนินการต่อ");
  });

  // Screen-reader hint on each consent row (native accessibilityHint).
  it("translates the consent row hint from the overlay catalog", () => {
    expect(translateCopy("Required to sign in", "th")).toBe(
      "จำเป็นสำหรับการเข้าสู่ระบบ",
    );
  });

  it("translates customer coupon actions and details", () => {
    expect(translateCopy("Use coupon", "th")).toBe("ใช้คูปอง");
    expect(translateCopy("Read terms & conditions", "th")).toBe(
      "อ่านข้อกำหนดและเงื่อนไข",
    );
    expect(translateCopy("Valid from", "th")).toBe("ใช้ได้ตั้งแต่");
    expect(translateCopy("Coupon link unavailable", "th")).toBe(
      "ลิงก์คูปองไม่พร้อมใช้งาน",
    );
    expect(translateCopy("Coupon code unavailable", "th")).toBe(
      "รหัสคูปองไม่พร้อมใช้งาน",
    );
  });

  it("translates withdraw-fee coupon redeem copy", () => {
    expect(translateCopy("Redeem coupon", "th")).toBe("ใช้รหัสคูปองถอนเงิน");
    expect(translateCopy("Redeem coupon", "vi")).toBe("Đổi mã phí rút tiền");
    expect(translateCopy("Coupon code", "th")).toBe("รหัสคูปอง");
    expect(translateCopy("Enter coupon code", "th")).toBe("กรอกรหัสคูปอง");
    expect(translateCopy("{count} free withdrawals left", "th")).toBe(
      "เหลือถอนฟรี {count} ครั้ง",
    );
    expect(translateCopy("Use on withdraw", "vi")).toBe("Dùng khi rút tiền");
  });

  it("translates the link-email wrong-vs-expired OTP copy (#2217)", () => {
    expect(
      translateCopy("That code is wrong. Check the digits and try again.", "th"),
    ).toBe("รหัสไม่ถูกต้อง ตรวจสอบตัวเลขแล้วลองอีกครั้ง");
    expect(
      translateCopy("That code is wrong. Check the digits and try again.", "vi"),
    ).toBe("Mã không đúng. Kiểm tra các chữ số rồi thử lại.");
    expect(translateCopy("That code has expired. Send a new one.", "th")).toBe(
      "รหัสหมดอายุแล้ว ส่งรหัสใหม่",
    );
    expect(translateCopy("That code has expired. Send a new one.", "vi")).toBe(
      "Mã đã hết hạn. Hãy gửi mã mới.",
    );
  });

  it("translates the scheduled-deletion cancel copy from the overlay catalog", () => {
    expect(translateCopy("Your account will not be deleted.", "th")).toBe(
      "บัญชีของคุณจะไม่ถูกลบ",
    );
    expect(translateCopy("Your account will not be deleted.", "vi")).toBe(
      "Tài khoản của bạn sẽ không bị xóa.",
    );
    expect(translateCopy("Deletion scheduled", "th")).not.toBe(
      "Deletion scheduled",
    );
    expect(translateCopy("Keep my account", "th")).toBe("เก็บบัญชีของฉันไว้");
    expect(translateCopy("Keep my account", "vi")).toBe(
      "Giữ tài khoản của tôi",
    );
  });
});
