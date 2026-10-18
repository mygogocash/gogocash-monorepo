import { describe, expect, it } from "vitest";

import { GUIDE_SHARE_COPY as COPY } from "@mobile/design/guide/guideShareCopy";
import { translateCopy } from "@mobile/i18n/messages";

/* Share option A (owner, 2026-10-18): every line reads in Thai and Vietnamese, none left in English. */
describe("guide share sheet · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the sheet reads naturally", () => {
    expect(thai(COPY.friendSees)).toBe("เพื่อนจะได้รับข้อความนี้");
    expect(thai(COPY.toLine)).toBe("แชร์ไปที่ LINE");
    expect(thai(COPY.toMessenger)).toBe("แชร์ไปที่ Messenger");
    expect(thai(COPY.toFacebook)).toBe("แชร์ไปที่ Facebook");
    expect(thai(COPY.copyLink)).toBe("คัดลอกลิงก์");
    expect(thai(COPY.moreApps)).toBe("แอปอื่นๆ");
    expect(thai(COPY.more)).toBe("เพิ่มเติม");
    expect(thai(COPY.copied)).toBe("คัดลอกแล้ว");
    expect(thai(COPY.shopTitle)).toBe("แชร์ร้านนี้");
    expect(thai(COPY.shopMessage)).toBe("{shop} ให้เงินคืนสูงสุด {cashback} กับ GoGoCash ช้อปผ่านลิงก์ของฉันแล้วรับเงินคืนด้วยกัน");
    expect(thai(COPY.inviteMessage)).toBe("มาใช้ GoGoCash ด้วยกัน ช้อปออนไลน์แล้วรับเงินคืนเต็มจำนวน สมัครผ่านลิงก์ของฉันได้เลย");
    expect(thai(COPY.spendTitle)).toBe("แชร์สรุปเดือนนี้");
  });

  it("words > given Vietnamese > no line is left in English", () => {
    for (const english of Object.values(COPY)) {
      if (/^(LINE|Messenger|Facebook)$/.test(english)) continue;
      expect(vietnamese(english), english).not.toBe(english);
    }
  });
});
