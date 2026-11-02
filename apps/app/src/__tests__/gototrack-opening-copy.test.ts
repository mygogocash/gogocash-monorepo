import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { GOTOTRACK_OPENING_COPY as COPY } from "@mobile/screens/guide/gototrack/gototrackOpeningCopy";

/*
 * Drawing A for the sponsored shop link page (#3671): the opening/failed
 * frame must read in Thai and Vietnamese. Translation is keyed by English, so
 * a reword without new overlay entries would silently show English.
 */
describe("GoGoTrack opening frame copy", () => {
  it("every string > given Thai and Vietnamese > then each has its own translation", () => {
    for (const english of Object.values(COPY)) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });

  it("owner-approved Thai words > then match the canvas", () => {
    expect(translateCopy(COPY.openingTitle, "th")).toBe("กำลังเปิดร้าน");
    expect(translateCopy(COPY.openingBody, "th")).toBe(
      "เปิดรับเงินคืนแล้ว ช้อปและจ่ายตามปกติ",
    );
    expect(translateCopy(COPY.failedTitle, "th")).toBe(
      "เปิดลิงก์ร้านที่ร่วมโปรโมตนี้ไม่ได้",
    );
    expect(translateCopy(COPY.retry, "th")).toBe("ลองอีกครั้ง");
    expect(translateCopy(COPY.backToQuest, "th")).toBe("กลับไปที่เควสต์");
  });

  it("Vietnamese > then carries the same meaning", () => {
    expect(translateCopy(COPY.openingTitle, "vi")).toBe("Đang mở cửa hàng");
    expect(translateCopy(COPY.openingBody, "vi")).toBe(
      "Hoàn tiền đã bật. Mua sắm và thanh toán như bình thường",
    );
    expect(translateCopy(COPY.failedTitle, "vi")).toBe(
      "Không mở được liên kết cửa hàng được tài trợ này",
    );
    expect(translateCopy(COPY.retry, "vi")).toBe("Thử lại");
    expect(translateCopy(COPY.backToQuest, "vi")).toBe("Quay lại Quest");
  });
});
