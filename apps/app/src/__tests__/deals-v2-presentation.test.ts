import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { translateCopy } from "@mobile/i18n/messages";
import {
  availableDealFilters,
  bangkokDay,
  conditionParts,
  daysUntilEnd,
  dealCountLabel,
  dealExpiry,
  dealFilterLabel,
  discountHeadline,
  featuredDeals,
  isEndingSoon,
  matchesDealFilter,
  nextBangkokMidnight,
  type Translate,
} from "@mobile/screens/v2/deals/couponPresentation";

const tc: Translate = (english, values) => translateCopy(english, "en", values);

const DAY = 24 * 60 * 60 * 1000;
// 2026-09-27 20:00 UTC is already 2026-09-28 03:00 in Bangkok.
const NOW = Date.UTC(2026, 8, 27, 20, 0, 0);

function dayFromToday(offset: number): string {
  return new Date(bangkokDay(NOW) + offset * DAY).toISOString().slice(0, 10);
}

function coupon(overrides: Partial<ShopCoupon> = {}): ShopCoupon {
  return {
    brandId: "brand-1",
    brandLogoUri: null,
    brandName: "Brand One",
    code: null,
    codeEnabled: false,
    description: null,
    destinationUrl: null,
    discount: null,
    discountCurrency: null,
    discountType: null,
    endDate: null,
    endTime: null,
    eligibility: null,
    id: "c1",
    link: null,
    maxCap: null,
    maxCapCurrency: null,
    minimumSpend: null,
    minimumSpendCurrency: null,
    name: "Welcome coupon",
    oneTimeUse: null,
    remainingQuantity: null,
    startDate: null,
    startTime: null,
    termsAndConditions: null,
    totalQuantity: null,
    usagePerUser: null,
    ...overrides,
  };
}

describe("deals v2 > expiry uses the Bangkok calendar day", () => {
  it("counts whole days from today in Asia/Bangkok, not UTC", () => {
    expect(dayFromToday(0)).toBe("2026-09-28");
    expect(daysUntilEnd(coupon({ endDate: "2026-09-28" }), NOW)).toBe(0);
    expect(daysUntilEnd(coupon({ endDate: "2026-09-30T00:00:00.000Z" }), NOW)).toBe(2);
    expect(daysUntilEnd(coupon({ endDate: null }), NOW)).toBeNull();
    expect(daysUntilEnd(coupon({ endDate: "2026-02-30" }), NOW)).toBeNull();
  });

  it("calls a coupon ending soon only inside the next seven days", () => {
    expect(isEndingSoon(coupon({ endDate: dayFromToday(7) }), NOW)).toBe(true);
    expect(isEndingSoon(coupon({ endDate: dayFromToday(8) }), NOW)).toBe(false);
    expect(isEndingSoon(coupon({ endDate: dayFromToday(-1) }), NOW)).toBe(false);
    expect(isEndingSoon(coupon({ endDate: null }), NOW)).toBe(false);
  });

  it("uses urgent wording inside three days and the real date otherwise", () => {
    expect(dealExpiry(coupon({ endDate: dayFromToday(0) }), NOW, "en", tc)).toEqual({
      label: "Ends today",
      urgent: true,
    });
    expect(dealExpiry(coupon({ endDate: dayFromToday(1) }), NOW, "en", tc)?.label).toBe(
      "Ends tomorrow",
    );
    expect(dealExpiry(coupon({ endDate: dayFromToday(3) }), NOW, "en", tc)?.label).toBe(
      "Ends in 3 days",
    );
    expect(dealExpiry(coupon({ endDate: "2026-12-31" }), NOW, "en", tc)).toEqual({
      label: "Valid until 31 Dec 2026",
      urgent: false,
    });
    expect(dealExpiry(coupon({ endDate: null }), NOW, "en", tc)).toBeNull();
  });

  it("finds the next Asia/Bangkok midnight, strictly after now", () => {
    // NOW is 2026-09-28 03:00 Bangkok, so the day turns at 2026-09-28 17:00 UTC.
    expect(nextBangkokMidnight(NOW)).toBe(Date.UTC(2026, 8, 28, 17, 0, 0));
    // One minute before Bangkok midnight, and exactly on it (never "now").
    const lastMinute = Date.UTC(2026, 8, 27, 16, 59, 0);
    expect(nextBangkokMidnight(lastMinute)).toBe(Date.UTC(2026, 8, 27, 17, 0, 0));
    const midnight = Date.UTC(2026, 8, 27, 17, 0, 0);
    expect(nextBangkokMidnight(midnight)).toBe(midnight + DAY);
    // After the tick, "today" really is the next Bangkok day.
    expect(bangkokDay(nextBangkokMidnight(lastMinute))).toBe(bangkokDay(lastMinute) + DAY);
  });
});

describe("deals v2 > the saving is stated exactly as the coupon stores it", () => {
  it("formats percent, cash and a capped discount with the coupon's own currency", () => {
    expect(
      discountHeadline(coupon({ discount: 10, discountType: "percent" }), tc),
    ).toBe("10% off");
    expect(
      discountHeadline(
        coupon({ discount: 50, discountCurrency: "VND", discountType: "cash" }),
        tc,
      ),
    ).toBe("VND 50 off");
    expect(
      discountHeadline(
        coupon({
          discount: 8,
          discountType: "percent",
          maxCap: 100,
          maxCapCurrency: "THB",
        }),
        tc,
      ),
    ).toBe("8% off · max THB 100");
  });

  it("never invents a currency or a saving", () => {
    expect(
      discountHeadline(coupon({ discount: 50, discountType: "cash" }), tc),
    ).toBe("50 off");
    expect(discountHeadline(coupon({ discount: null, discountType: "percent" }), tc)).toBeNull();
    expect(discountHeadline(coupon({ discount: 5, discountType: null }), tc)).toBeNull();
  });
});

describe("deals v2 > conditions come from structured fields", () => {
  it("lists eligibility, per-person limit, minimum spend and the admin-set quantity", () => {
    expect(
      conditionParts(
        coupon({
          eligibility: "New users",
          minimumSpend: "500",
          minimumSpendCurrency: "THB",
          remainingQuantity: 3,
          totalQuantity: 40,
          usagePerUser: 2,
        }),
        tc,
      ),
    ).toEqual([
      "New users",
      "2× per person",
      "Min. spend THB 500",
      "First 40 people only",
    ]);
  });

  it("reads one-time use and a zero minimum truthfully", () => {
    expect(
      conditionParts(coupon({ oneTimeUse: true, minimumSpend: "0" }), tc),
    ).toEqual(["Once per person", "No min. spend"]);
  });
});

describe("deals v2 > filters narrow the list and never lead to an empty one", () => {
  const coupons = [
    coupon({ id: "code", code: "SAVE10", codeEnabled: true, minimumSpend: "300" }),
    coupon({ id: "link", destinationUrl: "https://brand.test", endDate: dayFromToday(2) }),
    coupon({ id: "later", code: "LATER", codeEnabled: true, endDate: dayFromToday(30) }),
  ];

  it("matches each chip on real coupon fields", () => {
    const ids = (filter: Parameters<typeof matchesDealFilter>[1]) =>
      coupons.filter((c) => matchesDealFilter(c, filter, NOW)).map((c) => c.id);
    expect(ids("all")).toEqual(["code", "link", "later"]);
    expect(ids("endingSoon")).toEqual(["link"]);
    expect(ids("withCode")).toEqual(["code", "later"]);
    expect(ids("noCode")).toEqual(["link"]);
    expect(ids("noMinSpend")).toEqual(["link", "later"]);
  });

  it("hides chips that match nothing or everything", () => {
    const options = availableDealFilters(coupons, NOW);
    expect(options.map((o) => o.id)).toEqual([
      "all",
      "endingSoon",
      "withCode",
      "noCode",
      "noMinSpend",
    ]);
    const allCoded = availableDealFilters(
      [coupons[0], coupons[2]],
      NOW,
    ).map((o) => o.id);
    expect(allCoded).not.toContain("withCode");
    expect(allCoded).not.toContain("noCode");
    expect(availableDealFilters([], NOW).map((o) => o.id)).toEqual(["all"]);
  });

  it("labels chips and counts with translatable copy", () => {
    expect(dealFilterLabel("endingSoon", tc)).toBe("Ending soon");
    expect(dealCountLabel(1, tc)).toBe("1 coupon");
    expect(dealCountLabel(4, tc)).toBe("4 coupons");
  });
});

describe("deals v2 > the featured rail is a real subset", () => {
  it("shows up to five coupons ending this week, in server order", () => {
    const list = Array.from({ length: 8 }, (_, index) =>
      coupon({ id: `c${index}`, endDate: dayFromToday(index) }),
    );
    expect(featuredDeals(list, NOW).map((c) => c.id)).toEqual([
      "c0",
      "c1",
      "c2",
      "c3",
      "c4",
    ]);
  });

  it("leaves out coupons with no brand page to open", () => {
    const list = [
      coupon({ id: "orphan", brandId: null, endDate: dayFromToday(0) }),
      ...[1, 2, 3].map((d) => coupon({ id: `e${d}`, endDate: dayFromToday(d) })),
    ];
    expect(featuredDeals(list, NOW).map((c) => c.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("stays hidden for a short list or a single ending coupon", () => {
    const short = [0, 1, 2].map((d) => coupon({ id: `s${d}`, endDate: dayFromToday(d) }));
    expect(featuredDeals(short, NOW)).toEqual([]);
    const oneEnding = [
      coupon({ id: "a", endDate: dayFromToday(1) }),
      ...[1, 2, 3].map((d) => coupon({ id: `b${d}`, endDate: dayFromToday(30) })),
    ];
    expect(featuredDeals(oneEnding, NOW)).toEqual([]);
  });
});

describe("deals v2 copy speaks Thai and Vietnamese", () => {
  it.each([
    ["Coupons and codes from partner brands", "คูปองและโค้ดส่วนลดจากแบรนด์พันธมิตร", "Phiếu giảm giá và mã ưu đãi từ các thương hiệu đối tác"],
    ["Filter coupons", "กรองคูปอง", "Lọc phiếu giảm giá"],
    ["Ending soon", "ใกล้หมดเขต", "Sắp hết hạn"],
    ["With code", "มีโค้ด", "Có mã"],
    ["No code needed", "ไม่ต้องใช้โค้ด", "Không cần mã"],
    ["No min. spend", "ไม่มียอดขั้นต่ำ", "Không cần chi tối thiểu"],
    ["1 coupon", "1 คูปอง", "1 phiếu giảm giá"],
    ["{count} coupons", "{count} คูปอง", "{count} phiếu giảm giá"],
    ["{value}% off", "ลด {value}%", "Giảm {value}%"],
    ["{amount} off", "ลด {amount}", "Giảm {amount}"],
    ["{discount} · max {cap}", "{discount} · สูงสุด {cap}", "{discount} · tối đa {cap}"],
    ["Once per person", "ใช้ได้ครั้งเดียวต่อคน", "Mỗi người dùng một lần"],
    ["{count}× per person", "{count} ครั้งต่อคน", "{count} lần mỗi người"],
    ["Min. spend {amount}", "ยอดขั้นต่ำ {amount}", "Chi tối thiểu {amount}"],
    ["First {count} people only", "เฉพาะ {count} คนแรก", "Chỉ dành cho {count} người đầu tiên"],
    ["Ends today", "หมดเขตวันนี้", "Hết hạn hôm nay"],
    ["Ends tomorrow", "หมดเขตพรุ่งนี้", "Hết hạn ngày mai"],
    ["Ends in {count} days", "หมดเขตในอีก {count} วัน", "Hết hạn sau {count} ngày"],
    ["Go to shop", "ไปที่ร้านค้า", "Đến cửa hàng"],
    ["Promos", "โปรโมชัน", "Khuyến mãi"],
    ["Promos didn't load. Please try again.", "โหลดโปรโมชันไม่สำเร็จ กรุณาลองอีกครั้ง", "Không tải được khuyến mãi. Vui lòng thử lại."],
  ])("pins %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });

  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const dealsDir = path.resolve(testDir, "../screens/v2/deals");
  const sources = fs
    .readdirSync(dealsDir)
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => fs.readFileSync(path.join(dealsDir, file), "utf8"))
    .join("\n");

  it("every static tc() line the Deals files render resolves in th and vi", () => {
    const lines = new Set<string>();
    for (const match of sources.matchAll(/tc\(\s*"((?:[^"\\]|\\.)*)"/g)) {
      lines.add(match[1].replace(/\\"/g, '"'));
    }
    expect(lines.size).toBeGreaterThan(20);
    const untranslated = [...lines].filter(
      (line) =>
        translateCopy(line, "th") === line || translateCopy(line, "vi") === line,
    );
    expect(untranslated).toEqual([]);
  });

  it("never hardcodes a currency, a missing-orders entry or the legacy attribution", () => {
    expect(sources).not.toMatch(/["'`][^"'`]*\bTHB\b/);
    expect(sources).not.toContain("missing-orders");
    expect(sources).not.toMatch(/sourceSection:\s*"shop_detail"/);
    expect(sources).toContain('DEALS_SOURCE_SECTION = "coupons_directory"');
  });
});
