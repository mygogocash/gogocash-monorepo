import { describe, expect, it } from "vitest";

import { customerFaqGroups } from "@mobile/design/faqCatalog";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * The cashback FAQs say who decides (owner 2026-11-04): the brand confirms or
 * rejects, and a brand can take back what it confirmed. Asked first, and right
 * after "How to claim cashback?", in English, Thai and Vietnamese.
 */
const WHO = "Who decides whether I get cashback?";
const TAKE_BACK = "Why did a brand take back cashback it had confirmed?";

describe("FAQs · the brand decides", () => {
  it("order > given the cashback group > then who decides comes first and the take-back answer follows how to claim", () => {
    const questions = customerFaqGroups()[0]!.items.map((item) => item.question);
    expect(questions[0]).toBe(WHO);
    expect(questions[questions.indexOf("How to claim cashback?") + 1]).toBe(TAKE_BACK);
  });

  it("answers > given Thai > then the brand decides, carries its right to change terms, and a take-back never needs paying back", () => {
    const items = customerFaqGroups()[0]!.items;
    const answer = (question: string) => translateCopy(items.find((item) => item.question === question)!.answer, "th");
    expect(translateCopy(WHO, "th")).toBe("ใครตัดสินว่าได้เงินคืนหรือไม่");
    expect(answer(WHO)).toContain("แบรนด์ที่คุณซื้อเป็นผู้ยืนยันหรือปฏิเสธเงินคืน");
    expect(answer(WHO)).toContain("ขอสงวนสิทธิ์ในการเปลี่ยนแปลงอัตราเงินคืน");
    expect(translateCopy(TAKE_BACK, "th")).toBe("ทำไมแบรนด์เรียกเงินคืนที่ยืนยันแล้ว");
    expect(answer(TAKE_BACK)).toContain("คุณไม่ต้องจ่ายคืน");
  });

  it("answers > given Vietnamese > then each line has its own reading", () => {
    for (const item of customerFaqGroups()[0]!.items.filter((i) => i.question === WHO || i.question === TAKE_BACK)) {
      expect(translateCopy(item.question, "vi")).not.toBe(item.question);
      expect(translateCopy(item.answer, "vi")).not.toBe(item.answer);
    }
  });
});
