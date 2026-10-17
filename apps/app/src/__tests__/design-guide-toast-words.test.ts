import { describe, expect, it } from "vitest";

import { GUIDE_TOAST_COPY as COPY } from "@mobile/design/guide/guideToastCopy";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * The pop-up (team approved today's dark bar, owner "1 yes, 2 dark, 3 yes", 2026-10-16):
 * the four approved actions and the "couldn't save" line read in Thai exactly as drawn,
 * and every line has a Vietnamese reading.
 */
describe("pop-up · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the four approved actions read as drawn", () => {
    expect(thai(COPY.shopSaved)).toBe("บันทึกร้านแล้ว");
    expect(thai(COPY.methodSaved)).toBe("บันทึกวิธีถอนเงินแล้ว");
    expect(thai(COPY.qrSaved)).toBe("บันทึก QR แล้ว");
  });

  it("words > given Thai > the couldn't save line reads as drawn, not in English", () => {
    expect(thai(COPY.saveFailed)).toBe("บันทึกไม่สำเร็จ ลองอีกครั้ง");
  });

  it("words > given Vietnamese > every line has its own reading", () => {
    for (const english of Object.values(COPY)) {
      expect(vietnamese(english)).not.toBe(english);
    }
  });
});
