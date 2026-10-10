import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * All shops, design C (owner picked 2026-10-10): every word on the drawn page
 * is today's except the shop-type sheet's title, "ประเภทร้าน".
 */
describe("All shops · words", () => {
  it("words > given Thai > the page reads as drawn", () => {
    const thai = (english: string) => translateCopy(english, "th");
    expect(thai("Shop type")).toBe("ประเภทร้าน");
    expect(thai("All Shops")).toBe("ร้านค้าทั้งหมด");
    expect(thai("All shop types")).toBe("ทุกประเภทร้าน");
    expect(thai("Sort by")).toBe("เรียงตาม");
    expect(thai("Highest Cashback")).toBe("คืนเงินสูงสุด");
    expect(thai("Cashback up to")).toBe("เงินคืนสูงสุด");
    expect(thai("Grab Coupon")).toBe("รับคูปอง");
    expect(thai("No shops match those filters.")).toBe("ไม่พบร้านค้าที่ตรงกับตัวกรอง");
  });
});
