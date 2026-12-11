import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import { DAILY_BONUS_COPY } from "./dailyBonusCopy";

describe("Daily Bonus overlay copy", () => {
  it("has Thai and Vietnamese for every customer-facing string", () => {
    const strings = Object.values(DAILY_BONUS_COPY);
    expect(strings.filter((value) => translateCopy(value, "th") === value)).toEqual(
      [],
    );
    expect(strings.filter((value) => translateCopy(value, "vi") === value)).toEqual(
      [],
    );
  });

  it("names the reward bonus points, never coins, in every language (founder, 11 Dec 2026)", () => {
    for (const value of Object.values(DAILY_BONUS_COPY)) {
      expect(value).not.toMatch(/coin/i);
      expect(translateCopy(value, "th")).not.toContain("เหรียญ");
      expect(translateCopy(value, "vi")).not.toMatch(/(^|\s)xu(\s|$)/i);
    }
  });

  it.each([
    [
      DAILY_BONUS_COPY.body,
      "ดูคลิปสั้น ๆ เพื่อรับคะแนนโบนัส ได้สูงสุด {count} ครั้งต่อวัน",
      "Xem video ngắn để nhận điểm thưởng. Tối đa {count} lần một ngày.",
    ],
    [DAILY_BONUS_COPY.confirming, "กำลังตรวจสอบคะแนน…", "Đang kiểm tra điểm…"],
    [DAILY_BONUS_COPY.noFill, "ตอนนี้ยังไม่มีโฆษณา", "Hiện chưa có quảng cáo"],
    [DAILY_BONUS_COPY.noFillDetail, "ลองใหม่อีกครั้งในอีกไม่กี่นาที", "Hãy thử lại sau vài phút."],
    [DAILY_BONUS_COPY.dismissed, "ครั้งนี้ยังไม่ได้รับคะแนนโบนัส", "Lần này chưa nhận được điểm thưởng"],
    [DAILY_BONUS_COPY.dismissedDetail, "ดูคลิปให้จบเพื่อรับคะแนน", "Xem hết video để nhận điểm."],
    [DAILY_BONUS_COPY.pending, "กำลังตรวจสอบคะแนนโบนัสของคุณ", "Đang kiểm tra điểm thưởng của bạn"],
    [
      DAILY_BONUS_COPY.pendingDetail,
      "ยอดคะแนนจะอัปเดตเมื่อยืนยันการดูโฆษณาแล้ว",
      "Tổng điểm sẽ cập nhật khi quảng cáo được xác nhận.",
    ],
    [DAILY_BONUS_COPY.mintedOne, "ได้รับ +1 คะแนนโบนัสแล้ว", "Đã cộng +1 điểm thưởng"],
    [DAILY_BONUS_COPY.minted, "ได้รับ +{points} คะแนนโบนัสแล้ว", "Đã cộng +{points} điểm thưởng"],
    [DAILY_BONUS_COPY.mintedAny, "ได้รับคะแนนโบนัสแล้ว", "Đã cộng điểm thưởng"],
    [DAILY_BONUS_COPY.capToast, "วันนี้ดูโฆษณาครบแล้ว", "Hôm nay bạn đã xem hết quảng cáo"],
    [DAILY_BONUS_COPY.error, "เล่นโฆษณาไม่สำเร็จ", "Không phát được quảng cáo"],
    [DAILY_BONUS_COPY.errorDetail, "โปรดลองใหม่อีกครั้งในอีกสักครู่", "Vui lòng thử lại sau giây lát."],
  ])("translates %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });
});
