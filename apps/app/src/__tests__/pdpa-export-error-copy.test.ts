import { describe, expect, it } from "vitest";

import { ApiError } from "@mobile/api/client";
import { translateCopy } from "@mobile/i18n/messages";
import {
  isApprovedUserErrorMessage,
  pdpaExportErrorMessages,
  toastErrorMessages,
} from "@mobile/i18n/toastMessages";
import { pdpaExportErrorMessage } from "@mobile/pdpa/api";

/*
 * #5722 (founder decision, 7 Nov 2026): when a data export's email may have been
 * delivered, the API answers 503 with code PDPA_EXPORT_EMAIL_UNCONFIRMED, and a
 * request within the next 24 hours gets a 429 with the same code. The member
 * reads these exact words, in their own language, on both answers. Before, they
 * read "Could not submit your request. Please try again." and the retry was
 * refused for a day.
 */
const UNCONFIRMED_EN =
  "We could not confirm your export email was sent. Check your inbox and spam folder; you can ask again in 24 hours.";
const UNCONFIRMED_TH =
  "เราไม่สามารถยืนยันได้ว่าส่งอีเมลไฟล์ข้อมูลของคุณแล้ว โปรดตรวจสอบกล่องจดหมายและโฟลเดอร์สแปม คุณขอใหม่ได้อีกครั้งหลังจาก 24 ชั่วโมง";
const UNCONFIRMED_VI =
  "Chúng tôi không thể xác nhận email xuất dữ liệu của bạn đã được gửi. Hãy kiểm tra hộp thư đến và thư mục spam; bạn có thể yêu cầu lại sau 24 giờ.";

describe("PDPA export — the email may have been delivered (#5722)", () => {
  it("given the founder's words > then the English is exact and reads in Thai and Vietnamese from the catalog", () => {
    expect(pdpaExportErrorMessages.emailUnconfirmed).toBe(UNCONFIRMED_EN);
    expect(translateCopy(UNCONFIRMED_EN, "en")).toBe(UNCONFIRMED_EN);
    expect(translateCopy(UNCONFIRMED_EN, "th")).toBe(UNCONFIRMED_TH);
    expect(translateCopy(UNCONFIRMED_EN, "vi")).toBe(UNCONFIRMED_VI);
  });

  it("given the words break the Could-not pattern > then they are approved copy", () => {
    expect(isApprovedUserErrorMessage(UNCONFIRMED_EN)).toBe(true);
  });

  it.each([
    ["the failed request (503)", 503],
    ["a request within 24 hours (429)", 429],
  ])("given %s with the code > then the member reads the words", (_label, status) => {
    const error = new ApiError(UNCONFIRMED_EN, status, "PDPA_EXPORT_EMAIL_UNCONFIRMED");

    expect(pdpaExportErrorMessage(error)).toBe(UNCONFIRMED_EN);
  });

  it.each([
    // The email was certainly not sent: the generic 503, no code.
    [
      "a 503 with no code",
      new ApiError(
        "Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.",
        503,
      ),
    ],
    // An export that was sent today: the 429 keeps its own words, no code.
    [
      "a 429 with no code",
      new ApiError("You already requested a data export in the last 24 hours. Please try again tomorrow.", 429),
    ],
    // #5862 review round 1 (R1-L2): another export is still being prepared. The
    // API words it for itself; the app keeps its own line, which also says to try again.
    [
      "the 429 for an export still being prepared, no code",
      new ApiError("A data export is already being prepared. Check your email, or try again in a few minutes.", 429),
    ],
    ["another code", new ApiError("Refused.", 429, "RATE_LIMITED")],
    ["an error that is not from the API", new Error("upstream failed")],
  ])("given %s > then the member reads the generic submit failure, as before", (_label, error) => {
    expect(pdpaExportErrorMessage(error)).toBe(toastErrorMessages.submitRequestFailed);
  });

  it("given the request never left the device > then the connection line still wins", () => {
    const offline = new ApiError("Network request failed", 0, "NETWORK_ERROR");

    expect(pdpaExportErrorMessage(offline)).toBe(toastErrorMessages.connectionFailed);
  });
});
