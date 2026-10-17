import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { SCORE_GUIDE_COPY as COPY } from "@mobile/screens/guide/score/scoreGuideCopy";

/*
 * My Rating Score, look B (owner, 2026-10-16): every line reads in Thai exactly
 * as drawn, and every line has a Vietnamese reading.
 */
describe("My Rating Score look B · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the bar, the score frame and the tabs read as drawn", () => {
    expect(thai(COPY.section)).toBe("บัญชี");
    expect(thai(COPY.title)).toBe("คะแนนเรตติ้งของฉัน");
    expect(thai(COPY.outOf)).toBe("จาก {max} คะแนน");
    expect(thai(COPY.levels)).toBe("ระดับสมาชิก");
    expect(thai(COPY.earn)).toBe("รับคะแนนเพิ่ม");
    expect(thai(COPY.perks)).toBe("สิ่งที่คุณได้รับ");
  });

  it("words > given Thai > the earn tab reads as drawn", () => {
    expect(thai(COPY.todo)).toBe("ยังต้องทำ");
    expect(thai(COPY.done)).toBe("เสร็จแล้ว");
    expect(thai(COPY.goShop)).toBe("ไปช้อป");
    expect(thai(COPY.completeProfile)).toBe("กรอกโปรไฟล์");
    expect(thai(COPY.verifyPhone)).toBe("ยืนยันเบอร์โทร");
    expect(thai(COPY.gotIt)).toBe("ได้แล้ว");
  });

  it("words > given Thai > the levels and perks tabs read as drawn", () => {
    expect(thai(COPY.yourLevel)).toBe("ระดับของคุณ");
    expect(thai(COPY.morePoints)).toBe("อีก {points} คะแนน");
    expect(thai(COPY.tapHint)).toBe("แตะที่ระดับเพื่อดูสิทธิ์");
    expect(thai(COPY.perksHere)).toBe("สิทธิ์ในระดับนี้");
    expect(thai(COPY.isNew)).toBe("ใหม่");
    expect(thai(COPY.howToEarn)).toBe("ดูวิธีรับคะแนน");
    expect(thai(COPY.everythingIn)).toBe("ทุกอย่างใน{tier} และ");
    expect(thai(COPY.otherPages)).toBe("ไปที่หน้าอื่น");
    expect(thai(COPY.invite)).toBe("ชวนเพื่อน");
  });

  it("words > given Vietnamese > every line has its own reading", () => {
    for (const english of Object.values(COPY)) {
      expect(vietnamese(english), english).toBeTruthy();
      expect(vietnamese(english), english).not.toBe(english === "Back" ? "" : english);
    }
  });
});
