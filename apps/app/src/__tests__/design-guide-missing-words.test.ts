import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * Missing orders, the whole page the owner picked (canvas "คำสั่งซื้อที่หายไป",
 * 2026-10-14/15). Every line the drawing shows in Thai, word for word; the
 * lines today's page already had keep today's Thai.
 */
const NEW_LINES: ReadonlyArray<readonly [english: string, thai: string]> = [
  ["Report 3 days after purchase, within 90 days", "แจ้งได้หลังซื้อ 3 วัน และภายใน 90 วัน"],
  ["See the rules", "ดูเงื่อนไข"],
  ["Choose a store", "เลือกร้านค้า"],
  ["Enter the order ID", "กรอกหมายเลขคำสั่งซื้อ"],
  ["Choose a date", "เลือกวันที่"],
  ["At least 1 image, up to 5 MB each, e.g. the order confirmation or payment slip", "อย่างน้อย 1 รูป รูปละไม่เกิน 5 MB เช่น หน้ายืนยันคำสั่งซื้อหรือสลิป"],
  ["Our team will help with your claim", "ทีมงานช่วยดูเคลมของคุณ"],
  ["Check before sending", "ตรวจสอบก่อนส่ง"],
  ["Purchase amount", "ยอดซื้อ"],
  ["Receipts", "รูปหลักฐาน"],
  ["{count} images", "{count} รูป"],
  ["The shop's partner checks and decides the result. Follow it on the Under review tab", "พาร์ทเนอร์ร้านค้าเป็นผู้ตรวจสอบและตัดสินผล ติดตามได้ที่แท็บ กำลังตรวจสอบ"],
  ["Send within 90 days of purchase", "ส่งคำขอภายใน 90 วันหลังการซื้อ"],
  ["Counted from the purchase date", "นับจากวันที่ซื้อ"],
  ["Wait 3 days after purchase to report", "รอ 3 วันหลังการซื้อจึงแจ้งได้"],
  ["Reports before 3 days can't be sent yet", "แจ้งก่อนครบ 3 วันยังไม่ได้"],
  ["Some commission types aren't covered", "ไม่รองรับค่าคอมมิชชั่นบางแบบ"],
  ["CPC, CPO, CPI, CPUC and CPIO", "CPC, CPO, CPI, CPUC และ CPIO"],
  ["Start shopping from GoGoCash", "ต้องเริ่มช้อปจาก GoGoCash"],
  ["Reordering in the shop's own app earns no cashback", "สั่งซื้อซ้ำในแอปของร้านค้าจะไม่ได้รับเงินคืน"],
  ["Claim sent", "ส่งเคลมแล้ว"],
  ["View claim status", "ดูสถานะเคลม"],
  ["Reference number", "หมายเลขอ้างอิง"],
  ["Partner is checking", "พาร์ทเนอร์กำลังตรวจสอบ"],
  ["You are here", "ตอนนี้อยู่ขั้นนี้"],
  ["The shop's partner checks this order against the shop's records. The result will show here", "พาร์ทเนอร์ร้านค้าตรวจคำสั่งซื้อนี้กับข้อมูลของร้าน ผลจะแสดงที่นี่"],
  ["Result", "ทราบผล"],
  ["Approved or rejected", "อนุมัติ หรือ ปฏิเสธ"],
  ["Partner has checked", "พาร์ทเนอร์ตรวจสอบแล้ว"],
  ["Search store or order ID", "ค้นหาร้านหรือหมายเลขคำสั่งซื้อ"],
  ["Try a different word or status.", "ลองคำอื่นหรือเลือกสถานะอื่น"],
  ["Claim details", "รายละเอียดเคลม"],
  ["Fill in the store, order ID, amount and purchase date", "กรอกร้านค้า หมายเลขคำสั่งซื้อ ยอดซื้อ และวันที่ซื้อให้ครบ"],
  ["Couldn't load stores", "โหลดรายชื่อร้านค้าไม่ได้"],
  ["No stores to choose yet", "ยังไม่มีร้านค้าให้เลือก"],
  // Today's English line (the photo notice when uploads are off) had no Thai at all.
  ["Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.", "การแนบรูปยังไม่พร้อมใช้งานชั่วคราว ส่งเคลมได้โดยไม่ต้องแนบรูป"],
];

describe("Missing orders guide · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > every new line reads as drawn", () => {
    for (const [english, expected] of NEW_LINES) {
      expect(thai(english)).toBe(expected);
    }
  });

  it("words > given Vietnamese > no new line is left in English", () => {
    for (const [english] of NEW_LINES) {
      expect(vietnamese(english)).not.toBe(english);
    }
  });

  it("words > given today's lines the page reuses > they keep today's Thai", () => {
    expect(thai("Missing Orders")).toBe("คำสั่งซื้อที่หายไป");
    expect(thai("Create new")).toBe("สร้างใหม่");
    expect(thai("Under review")).toBe("กำลังตรวจสอบ");
    expect(thai("Before you submit")).toBe("ก่อนส่งคำขอ");
    expect(thai("Store or marketplace")).toBe("ร้านค้าหรือแพลตฟอร์ม");
    expect(thai("Order ID")).toBe("หมายเลขคำสั่งซื้อ");
    expect(thai("Purchase Amount in THB")).toBe("ยอดซื้อ (บาท)");
    expect(thai("Purchase Date")).toBe("วันที่ซื้อ");
    expect(thai("Screenshots or receipts")).toBe("ภาพหน้าจอหรือใบเสร็จ");
    expect(thai("Add images")).toBe("เพิ่มรูป");
    expect(thai("Note (Optional)")).toBe("หมายเหตุ (ไม่บังคับ)");
    expect(thai("Chat with us on LINE")).toBe("แชทกับเราทาง LINE");
    expect(thai("Submit claim")).toBe("ส่งเคลม");
    expect(thai("Continue Shopping")).toBe("ช้อปต่อ");
    expect(thai("Chat with us about this claim")).toBe("แชทกับเราเกี่ยวกับคำขอนี้");
    expect(thai("No missing conversions yet")).toBe("ยังไม่มีรายการเคลม");
    expect(thai("Claims you submit will appear here with their review status.")).toBe("เคลมที่คุณส่งจะแสดงที่นี่พร้อมสถานะการตรวจสอบ");
    expect(thai("Shop")).toBe("ร้านค้า");
    expect(thai("Note")).toBe("หมายเหตุ");
    expect(thai("Copied to clipboard")).toBe("คัดลอกแล้ว");
  });
});
