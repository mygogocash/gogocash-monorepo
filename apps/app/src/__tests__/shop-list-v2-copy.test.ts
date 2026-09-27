import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  SHOP_FILTER_LABELS,
  SHOP_SORT_OPTIONS,
} from "@mobile/components/v2/shops/shopListV2Model";

/*
 * v2 shop pages (Gojek GoFood pattern) speak Thai and Vietnamese. D8 copy is
 * pinned here, and every static tc() line in the shared kit and the v2
 * shop-list screen folders must resolve in th AND vi — no existing i18n scan
 * reads these new folders.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(testDir, "..");

const SCANNED_DIRS = [
  "components/v2/shops",
  "screens/v2/shops",
  "screens/v2/category",
  "screens/v2/search",
  "screens/v2/favorite",
];

/** Product names that read the same in every locale. */
const BRAND_WORDS = new Set(["Xtra"]);

function sourcesIn(relative: string): string[] {
  const absolute = path.join(srcRoot, relative);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) return sourcesIn(child);
    return /\.tsx?$/.test(entry.name)
      ? [fs.readFileSync(path.join(srcRoot, child), "utf8")]
      : [];
  });
}

describe("v2 shop pages copy speaks Thai and Vietnamese", () => {
  it.each([
    ["Shop by category", "ช้อปตามหมวดหมู่", "Mua sắm theo danh mục"],
    ["All shops", "ร้านค้าทั้งหมด", "Tất cả cửa hàng"],
    ["Shops with coupons", "ร้านค้าที่มีคูปอง", "Cửa hàng có phiếu giảm giá"],
    ["{n} shops", "{n} ร้านค้า", "{n} cửa hàng"],
    [
      "Showing {loaded} of {total} shops",
      "แสดง {loaded} จาก {total} ร้านค้า",
      "Hiển thị {loaded} trên {total} cửa hàng",
    ],
    ["Recommended", "แนะนำ", "Đề xuất"],
    ["Lowest cashback", "เงินคืนน้อยที่สุด", "Hoàn tiền thấp nhất"],
    ["Coupons available", "มีคูปอง", "Có phiếu giảm giá"],
    ["Expiring soon", "ใกล้หมดอายุ", "Sắp hết hạn"],
    ["Xtra cashback", "เงินคืน Xtra", "Hoàn tiền Xtra"],
    ["Popular searches", "คำค้นหายอดนิยม", "Tìm kiếm phổ biến"],
    ["Browse by category", "เลือกดูตามหมวดหมู่", "Duyệt theo danh mục"],
    ["All categories", "หมวดหมู่ทั้งหมด", "Tất cả danh mục"],
    ["{n} categories", "{n} หมวดหมู่", "{n} danh mục"],
    ["{n} saved", "บันทึกไว้ {n} รายการ", "Đã lưu {n}"],
    ["Back to top", "กลับขึ้นด้านบน", "Lên đầu trang"],
    ["Browse all categories", "ดูหมวดหมู่ทั้งหมด", "Xem tất cả danh mục"],
    ["Top brands", "แบรนด์ชั้นนำ", "Thương hiệu hàng đầu"],
    ["See all", "ดูทั้งหมด", "Xem tất cả"],
    ["Category: {name}", "หมวดหมู่: {name}", "Danh mục: {name}"],
    ["Expire in {n} days", "หมดอายุใน {n} วัน", "Hết hạn sau {n} ngày"],
    ["Clear search", "ล้างการค้นหา", "Xóa tìm kiếm"],
  ])("pins %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });

  it("reuses the existing keys where the English already existed", () => {
    // Same English, same catalogue entry — never a second key for one string.
    expect(translateCopy("Sort by", "th")).toBe("เรียงตาม");
    expect(translateCopy("Clear filters", "th")).toBe("ล้างตัวกรอง");
    expect(translateCopy("Browse shops", "th")).toBe("ดูร้านค้า");
    expect(translateCopy("Up to {rate}", "th", { rate: "5%" })).toBe("สูงสุด 5%");
  });

  it("every sort and filter label resolves in th and vi", () => {
    const labels = [
      ...SHOP_SORT_OPTIONS.map((option) => option.label),
      ...Object.values(SHOP_FILTER_LABELS),
    ];
    const untranslated = labels.filter(
      (line) => translateCopy(line, "th") === line || translateCopy(line, "vi") === line,
    );
    expect(untranslated).toEqual([]);
  });

  it("every static tc() line in the kit and v2 shop-list screens resolves in th and vi", () => {
    const sources = SCANNED_DIRS.flatMap(sourcesIn).join("\n");
    const lines = new Set<string>();
    for (const match of sources.matchAll(/tc\(\s*"((?:[^"\\]|\\.)*)"/g)) {
      lines.add(match[1].replace(/\\"/g, '"'));
    }
    expect(lines.size).toBeGreaterThan(15);
    const untranslated = [...lines].filter(
      (line) =>
        !BRAND_WORDS.has(line) &&
        (translateCopy(line, "th") === line || translateCopy(line, "vi") === line),
    );
    expect(untranslated).toEqual([]);
  });
});
