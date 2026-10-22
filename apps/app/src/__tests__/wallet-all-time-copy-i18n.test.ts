import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * The guide Wallet opens on every transaction ("All time", owner 2026-10-22),
 * which needs its own empty state and end-of-list line. Translation is keyed by
 * the English text, so these pin th and vi for the new English.
 */
describe("Wallet all-time copy > translations", () => {
  it.each([
    ["No transactions yet", "ยังไม่มีธุรกรรม", "Chưa có giao dịch nào"],
    ["Your cashback and withdrawals will show here", "เงินคืนและการถอนเงินของคุณจะแสดงที่นี่", "Tiền hoàn và các lần rút tiền của bạn sẽ hiển thị ở đây"],
    ["That's every transaction", "แสดงครบทุกรายการแล้ว", "Đã hiển thị tất cả giao dịch"],
    ["All time, every month", "ทุกช่วงเวลา ทุกเดือน", "Toàn bộ thời gian, mọi tháng"],
  ])("%s > th and vi", (english, th, vi) => {
    expect(translateCopy(english, "th")).toBe(th);
    expect(translateCopy(english, "vi")).toBe(vi);
  });
});
