import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * Withdraw, design B (owner approved 2026-10-14, canvas "ถอนเงิน" WdrR3*): every new
 * line reads as drawn in Thai and has Vietnamese. Today's "You only have … available"
 * and "The minimum withdrawal is …" have no Thai, so the page uses its own words.
 */
describe("Withdraw design B · words", () => {
  const thai = (english: string) => translateCopy(english, "th");

  it("words > given Thai > every new line reads as drawn", () => {
    expect(thai("Withdrawal rules")).toBe("กฎการถอนเงิน");
    expect(thai("Withdraw to account")).toBe("ถอนเข้าบัญชี");
    expect(thai("Choose a payout method")).toBe("เลือกวิธีถอน");
    expect(thai("To account {account}")).toBe("โอนเข้าบัญชี {account}");
    expect(thai("Add a withdrawal method")).toBe("เพิ่มวิธีถอน");
    expect(thai("Fee deducted {amount} THB")).toBe("หักค่าธรรมเนียม {amount} THB");
    expect(thai("MyCashback added automatically {amount} THB")).toBe("รวม MyCashback อัตโนมัติ {amount} THB");
    expect(thai("You will receive {amount} THB")).toBe("คุณจะได้รับ {amount} THB");
    expect(thai("Paid to")).toBe("ไปยัง");
    expect(thai("Our accountant checks every request, then pays into your account within 3 business days")).toBe("ฝ่ายบัญชีตรวจสอบทุกคำขอ แล้วโอนเข้าบัญชีภายใน 3 วันทำการ");
    expect(thai("Confirm and withdraw")).toBe("ยืนยันถอนเงิน");
    expect(thai("Withdrawable {amount}")).toBe("ถอนได้ {amount}");
    expect(thai("Only {amount} THB can be withdrawn")).toBe("ถอนได้ไม่เกิน {amount} THB");
    expect(thai("Use a code to lower the withdrawal fee")).toBe("ใช้โค้ดเพื่อลดค่าธรรมเนียมการถอน");
    expect(thai("Coupon saves {amount} THB")).toBe("คูปองลด {amount} THB");
    expect(thai("Remove coupon")).toBe("ลบคูปอง");
    expect(thai("Minimum withdrawal {amount} THB")).toBe("ถอนขั้นต่ำ {amount} THB");
    expect(thai("And no more than your withdrawable amount")).toBe("และไม่เกินยอดที่ถอนได้");
    expect(thai("Fee {amount} THB per withdrawal")).toBe("ค่าธรรมเนียม {amount} THB ต่อครั้ง");
    expect(thai("A coupon code can lower the fee")).toBe("ใช้รหัสคูปองลดค่าธรรมเนียมได้");
    expect(thai("Our accountant checks every request")).toBe("ฝ่ายบัญชีตรวจสอบทุกคำขอ");
    expect(thai("Account details must be complete and correct")).toBe("ข้อมูลบัญชีต้องครบและถูกต้อง");
    expect(thai("Paid into your account within 3 business days")).toBe("โอนเข้าบัญชีภายใน 3 วันทำการ");
    expect(thai("Weekends and public holidays don't count")).toBe("ไม่นับเสาร์-อาทิตย์และวันหยุดราชการ");
    expect(thai("MyCashback is added automatically")).toBe("รวมยอด MyCashback ให้อัตโนมัติ");
    expect(thai("No fee · no more than your GoGoCash amount")).toBe("ไม่มีค่าธรรมเนียม · ไม่เกินยอดที่ถอนจาก GoGoCash");
    expect(thai("Added when")).toBe("รวมได้เมื่อ");
    expect(thai("You have at least {amount} THB withdrawable in GoGoCash")).toBe("มียอดที่ถอนได้ใน GoGoCash ตั้งแต่ {amount} THB");
    expect(thai("Understood")).toBe("เข้าใจแล้ว");
    expect(thai("To {account}")).toBe("ไปยัง {account}");
    expect(thai("Our accountant checks your request")).toBe("ฝ่ายบัญชีตรวจสอบคำขอ");
    expect(thai("Within 3 business days")).toBe("ภายใน 3 วันทำการ");
    expect(thai("Reference no.")).toBe("เลขที่รายการ");
    expect(thai("Back to my wallet")).toBe("กลับไปที่กระเป๋าเงิน");
    expect(thai("View withdrawal history")).toBe("ดูประวัติการถอน");
    expect(thai("Withdrawal total")).toBe("ยอดถอน");
    expect(thai("From MyCashback")).toBe("ยอด MyCashback");
  });

  it("words > given today's words the page reuses > they already read in Thai", () => {
    expect(thai("Amount")).toBe("จำนวนเงิน");
    expect(thai("Next")).toBe("ถัดไป");
    expect(thai("Confirm your withdrawal")).toBe("ยืนยันการถอนเงิน");
    expect(thai("Withdrawal requested")).toBe("ส่งคำขอถอนเงินแล้ว");
    expect(thai("Processing your withdrawal")).toBe("กำลังดำเนินการถอนเงิน");
    expect(thai("Paid out")).toBe("โอนเงินแล้ว");
    expect(thai("Fee")).toBe("ค่าธรรมเนียม");
    expect(thai("GoGoCash amount")).toBe("ยอดจาก GoGoCash");
    expect(thai("Manage Method")).toBe("จัดการวิธีถอน");
  });

  it("words > given Vietnamese > the new words are there too", () => {
    expect(translateCopy("Withdrawal rules", "vi")).not.toBe("Withdrawal rules");
    expect(translateCopy("Confirm and withdraw", "vi")).not.toBe("Confirm and withdraw");
    expect(translateCopy("From MyCashback", "vi")).not.toBe("From MyCashback");
  });
});
