import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * FAQs, design A (canvas "คำถามที่พบบ่อย", owner 2026-10-15). Every new line the
 * drawing shows in Thai, word for word; the lines today's app already had keep
 * today's Thai. The questions and answers themselves are untouched.
 */
const NEW_LINES: ReadonlyArray<readonly [english: string, thai: string]> = [
  ["Search questions", "ค้นหาคำถาม"],
  ["Earning cashback", "เงินคืน"],
  ["GoGoPass membership", "สมาชิก GoGoPass"],
  ["Need more help?", "ยังต้องการความช่วยเหลือ?"],
  ["Our team answers every question", "ทีมงานช่วยตอบทุกคำถาม"],
  ["Go to other pages", "ไปที่หน้าอื่น"],
  ["How to get cashback", "วิธีรับเงินคืน"],
  ["No matching questions", "ไม่พบคำถามนี้"],
  ["Try another word, or chat with our team", "ลองคำอื่น หรือแชทกับทีมงาน"],
];

describe("FAQs guide · words", () => {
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
    expect(thai("FAQs")).toBe("คำถามที่พบบ่อย");
    expect(thai("All")).toBe("ทั้งหมด");
    expect(thai("Invite friends")).toBe("ชวนเพื่อน");
    expect(thai("Chat with us on LINE")).toBe("แชทกับเราทาง LINE");
    expect(thai("Report a missing order")).toBe("แจ้งคำสั่งซื้อที่หายไป");
    expect(thai("Withdraw")).toBe("ถอนเงิน");
    expect(thai("Terms of Service")).toBe("เงื่อนไขการให้บริการ");
    expect(thai("Clear search")).toBe("ล้างการค้นหา");
  });
});
