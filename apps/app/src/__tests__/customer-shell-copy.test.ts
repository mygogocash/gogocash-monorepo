import { describe, expect, it } from "vitest";
import { translateCopy } from "@mobile/i18n/messages";

describe("customer shell translated copy", () => {
  it.each([
    ["Your cashback", "เงินคืนของคุณ", "Tiền hoàn của bạn"],
    ["Find your next shop", "ค้นหาร้านที่อยากช้อป", "Tìm cửa hàng bạn muốn mua"],
    ["Retry cashback summary", "ลองโหลดสรุปเงินคืนอีกครั้ง", "Tải lại tổng quan tiền hoàn"],
    ["View cashback activity", "ดูกิจกรรมเงินคืน", "Xem hoạt động hoàn tiền"],
  ])("preserves Thai and Vietnamese for %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });
});
