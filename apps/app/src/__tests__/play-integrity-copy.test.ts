import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  isApprovedUserErrorMessage,
  playIntegrityErrorMessages,
} from "@mobile/i18n/toastMessages";

/*
 * Play Integrity refusal copy is keyed by the English text like every other
 * tc() string, so a missing overlay entry would silently show English to Thai
 * and Vietnamese members. These pins fail if either translation goes missing.
 */
describe("Play Integrity refusal copy", () => {
  it("device-not-verified copy is a catalog hit in Thai and Vietnamese", () => {
    expect(
      translateCopy(playIntegrityErrorMessages.deviceNotVerified, "th"),
    ).toBe("ไม่สามารถยืนยันอุปกรณ์นี้ได้ กรุณาอัปเดต Google Play แล้วลองใหม่อีกครั้ง");
    expect(
      translateCopy(playIntegrityErrorMessages.deviceNotVerified, "vi"),
    ).toBe(
      "Chúng tôi không thể xác minh thiết bị này. Hãy cập nhật Google Play rồi thử lại.",
    );
  });

  it("verification-unavailable copy is a catalog hit in Thai and Vietnamese", () => {
    expect(
      translateCopy(playIntegrityErrorMessages.verificationUnavailable, "th"),
    ).toBe(
      "ระบบยืนยันอุปกรณ์ไม่พร้อมใช้งานชั่วคราว กรุณาลองใหม่อีกครั้งในอีกไม่กี่นาที",
    );
    expect(
      translateCopy(playIntegrityErrorMessages.verificationUnavailable, "vi"),
    ).toBe(
      "Tính năng xác minh thiết bị tạm thời không khả dụng. Vui lòng thử lại sau vài phút.",
    );
  });

  it("English stays the source string", () => {
    expect(
      translateCopy(playIntegrityErrorMessages.deviceNotVerified, "en"),
    ).toBe("We couldn't verify this device. Update Google Play and try again.");
    expect(
      translateCopy(playIntegrityErrorMessages.verificationUnavailable, "en"),
    ).toBe(
      "Device verification is temporarily unavailable. Please try again in a few minutes.",
    );
  });

  it("both lines are approved exceptions to the Could-not house pattern", () => {
    expect(
      isApprovedUserErrorMessage(playIntegrityErrorMessages.deviceNotVerified),
    ).toBe(true);
    expect(
      isApprovedUserErrorMessage(
        playIntegrityErrorMessages.verificationUnavailable,
      ),
    ).toBe(true);
  });
});
