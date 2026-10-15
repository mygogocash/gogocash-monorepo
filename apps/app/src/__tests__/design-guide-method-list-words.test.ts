import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * Payout methods, design C, and the add/edit page's account-name boxes (owner,
 * 2026-10-14): "ชื่อบัญชี (ภาษาไทย)" and "ชื่อบัญชี (ภาษาอังกฤษ)" on the bank and
 * PromptPay forms. Today's "Account Owner Name" words stay for today's page, so
 * the new page has its own.
 */
describe("Payout methods design C · words", () => {
  const thai = (english: string) => translateCopy(english, "th");
  const vietnamese = (english: string) => translateCopy(english, "vi");

  it("words > given Thai > the account-name boxes and their messages read as asked", () => {
    expect(thai("Account name (Thai)")).toBe("ชื่อบัญชี (ภาษาไทย)");
    expect(thai("Account name (English)")).toBe("ชื่อบัญชี (ภาษาอังกฤษ)");
    expect(thai("Thai account name is required.")).toBe("จำเป็นต้องระบุชื่อบัญชี (ภาษาไทย)");
    expect(thai("English account name is required.")).toBe("จำเป็นต้องระบุชื่อบัญชี (ภาษาอังกฤษ)");
  });

  it("words > given Vietnamese > the new lines are not left in English", () => {
    for (const english of ["Account name (Thai)", "Account name (English)", "Thai account name is required.", "English account name is required."]) {
      expect(vietnamese(english)).not.toBe(english);
    }
  });

  it("words > given today's words the list reuses > they already read in Thai", () => {
    expect(thai("Withdraw Methods")).toBe("วิธีการถอนเงิน");
    expect(thai("My withdrawal methods")).toBe("วิธีการถอนเงินของฉัน");
    expect(thai("Bank account")).toBe("บัญชีธนาคาร");
    expect(thai("PromptPay")).toBe("พร้อมเพย์");
    expect(thai("Default")).toBe("ค่าเริ่มต้น");
    expect(thai("Add Methods")).toBe("เพิ่มวิธีการ");
    expect(thai("Edit")).toBe("แก้ไข");
    // From the Withdraw page's words (guideWithdrawToAccount): the list lands after Withdraw.
    expect(thai("To account {account}")).toBe("โอนเข้าบัญชี {account}");
    expect(thai("Choose how you'd like to get paid.")).toBe("เลือกวิธีรับเงินที่คุณต้องการ");
    expect(thai("Add your preferred payout method below.")).toBe("เพิ่มช่องทางรับเงินของคุณด้านล่าง");
  });

  it("words > given today's page > its own owner-name words are unchanged", () => {
    expect(thai("Account Owner Name")).toBe("ชื่อเจ้าของบัญชี");
    expect(thai("Owner English Name")).toBe("ชื่อเจ้าของ (ภาษาอังกฤษ)");
  });
});
