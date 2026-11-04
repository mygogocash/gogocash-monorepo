import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { GOTOTRACK_GUIDE_COPY as COPY } from "@mobile/screens/guide/gototrack/gototrackGuideCopy";

/*
 * Every word the redesigned GoGoTrack page shows (design approved 2026-10-23)
 * reads in Thai and Vietnamese. Translation is keyed by the English, so a
 * reword without new overlay entries would silently show English.
 * New Thai and Vietnamese here are flagged for a native-speaker read.
 */
describe("GoGoTrack page copy", () => {
  it("every string > given Thai and Vietnamese > then each has its own translation", () => {
    for (const english of Object.values(COPY)) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });

  it("the call to action and the states > then read as reviewed", () => {
    expect(translateCopy(COPY.turnOn, "th")).toBe("เปิด GoGoTrack");
    expect(translateCopy(COPY.turnOn, "vi")).toBe("Bật GoGoTrack");
    expect(translateCopy(COPY.turnOff, "th")).toBe("ปิด GoGoTrack");
    expect(translateCopy(COPY.turnOff, "vi")).toBe("Tắt GoGoTrack");
    expect(translateCopy(COPY.allowButton, "th")).toBe("เปิดการตั้งค่า Android");
    expect(translateCopy(COPY.allowButton, "vi")).toBe("Mở cài đặt Android");
    expect(translateCopy(COPY.remind, "th")).toBe("เตือนฉันด้วยการแจ้งเตือน");
    expect(translateCopy(COPY.remind, "vi")).toBe("Nhắc tôi bằng thông báo");
    expect(translateCopy(COPY.goLink, "th")).toBe("เริ่มรับเงินคืนด้วย GoGoLink");
    expect(translateCopy(COPY.goLink, "vi")).toBe("Bắt đầu hoàn tiền với GoGoLink");
    expect(translateCopy(COPY.pausedTitle, "th")).toBe("GoGoTrack หยุดชั่วคราว");
    expect(translateCopy(COPY.pausedTitle, "vi")).toBe("GoGoTrack đang tạm dừng");
  });

  it("counts and times > then the translator places the value", () => {
    expect(translateCopy(COPY.onBody, "th", { count: 12 })).toBe("เราจะเตือนคุณเมื่อคุณเปิดแอปใดแอปหนึ่งจาก 12 แอปช้อปปิ้งที่รองรับ");
    expect(translateCopy(COPY.shopsCount, "vi", { count: 40 })).toBe("Cửa hàng được hỗ trợ (40)");
    expect(translateCopy(COPY.today, "th", { time: "12:01" })).toBe("วันนี้ 12:01");
    expect(translateCopy(COPY.yesterday, "vi", { time: "09:10" })).toBe("Hôm qua, 09:10");
    expect(translateCopy(COPY.moreShops, "th", { count: 9 })).toBe("+9 ร้าน");
  });
});
