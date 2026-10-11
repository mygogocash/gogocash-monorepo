import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * รายการโปรด, layout A (owner picked 2026-10-11: "A, รายการโปรด ok, drop the rest").
 * One name for the page and every way into it. "Favorites" is taken (the bottom bar's
 * ร้านค้าที่ชื่นชอบ) and "Products" is ผลิตภัณฑ์, so the page has its own English words.
 */
describe("รายการโปรด · words", () => {
  const thai = (english: string) => translateCopy(english, "th");

  it("words > given Thai > the title and the three tabs read as drawn", () => {
    expect(thai("My favorites")).toBe("รายการโปรด");
    expect(thai("Brands")).toBe("แบรนด์");
    expect(thai("Shops")).toBe("ร้านค้า");
    expect(thai("Items")).toBe("สินค้า");
  });

  it("words > given an empty tab > today's brand line, said for shops and products", () => {
    expect(thai("No saved brands yet")).toBe("ยังไม่มีแบรนด์ที่บันทึกไว้");
    expect(thai("No saved shops yet")).toBe("ยังไม่มีร้านค้าที่บันทึกไว้");
    expect(thai("Tap the heart on a shop to save it here for quick access.")).toBe(
      "แตะรูปหัวใจบนร้านค้าเพื่อบันทึกไว้ที่นี่ สำหรับเข้าถึงได้รวดเร็ว",
    );
    expect(thai("No saved products yet")).toBe("ยังไม่มีสินค้าที่บันทึกไว้");
    expect(thai("Tap the heart on a product to save it here for quick access.")).toBe(
      "แตะรูปหัวใจบนสินค้าเพื่อบันทึกไว้ที่นี่ สำหรับเข้าถึงได้รวดเร็ว",
    );
  });

  it("words > given Vietnamese > the new words are there too", () => {
    expect(translateCopy("My favorites", "vi")).not.toBe("My favorites");
    expect(translateCopy("Items", "vi")).not.toBe("Items");
  });
});
