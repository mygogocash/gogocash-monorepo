import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * All shops, design C (owner picked 2026-10-10): every word on the drawn page
 * is today's. Since 2026-10-11 the page lists shops only and has no shop-type
 * button, so nothing-found borrows the brand page's second line.
 */
describe("All shops · words", () => {
  it("words > given Thai > the page reads as drawn", () => {
    const thai = (english: string) => translateCopy(english, "th");
    expect(thai("All Shops")).toBe("ร้านค้าทั้งหมด");
    expect(thai("Sort by")).toBe("เรียงตาม");
    expect(thai("Highest Cashback")).toBe("คืนเงินสูงสุด");
    expect(thai("Cashback up to")).toBe("เงินคืนสูงสุด");
    expect(thai("Grab Coupon")).toBe("รับคูปอง");
    expect(thai("No shops match those filters.")).toBe("ไม่พบร้านค้าที่ตรงกับตัวกรอง");
    expect(thai("Try another search or category.")).toBe("ลองค้นหาหรือเลือกหมวดหมู่อื่น");
  });
});
