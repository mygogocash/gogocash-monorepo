import type { ShopCoupon } from "@mobile/api/shopCouponTypes";

/** What a coupon card leads with: "ลด ฿200", "ลด 8%", or the coupon's own name when it has no figure. */
export type BrandCouponHeadline = { kind: "amount" | "name" | "percent"; value: string };

export function brandCouponHeadline(coupon: ShopCoupon): BrandCouponHeadline {
  if (coupon.discount != null && coupon.discountType === "percent") return { kind: "percent", value: String(coupon.discount) };
  if (coupon.discount != null && coupon.discountType === "cash") {
    const amount = coupon.discount.toLocaleString("en-US");
    const currency = coupon.discountCurrency ?? "THB";
    return { kind: "amount", value: currency === "THB" ? `฿${amount}` : `${amount} ${currency}` };
  }
  return { kind: "name", value: coupon.name };
}

/** The coupon's last day ("ถึง 12 ต.ค."), or null when it has none. */
export function brandCouponEnds(coupon: ShopCoupon): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(coupon.endDate ?? "");
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

/** "YYYY-MM-DD" for a day `days` after `now` (sample coupons end a few days out, so they never look expired). */
export function guideDaysFrom(now: Date, days: number): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return datePath(date);
}

function datePath(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** A preview-only coupon in the API's own shape. */
export function guideSampleCoupon(
  id: string,
  name: string,
  discount: number,
  discountType: "cash" | "percent",
  endDate: string,
  brandName: string | null = null,
): ShopCoupon {
  return {
    brandId: null, brandLogoUri: null, brandName, code: null, codeEnabled: false, description: null,
    discount, discountCurrency: discountType === "cash" ? "THB" : null, discountType, endDate, endTime: null, eligibility: null, id,
    link: null, linkAvailable: true, maxCap: null, maxCapCurrency: null, minimumSpend: null, minimumSpendCurrency: null, name, oneTimeUse: null,
    remainingQuantity: null, startDate: null, startTime: null, termsAndConditions: null, totalQuantity: null, usagePerUser: null,
  };
}

/**
 * The drawing's two coupons, for the preview build only (its shops have no
 * coupons). They end 4 and 12 days from today, as drawn, so they never look expired.
 */
export function brandGuideSampleCoupons(now: Date): ShopCoupon[] {
  return [
    guideSampleCoupon("sample:activities", "กิจกรรมท่องเที่ยว", 200, "cash", guideDaysFrom(now, 4)),
    guideSampleCoupon("sample:hotels", "โรงแรมทั่วโลก", 8, "percent", guideDaysFrom(now, 12)),
  ];
}

/**
 * The brand, not GoGoCash, confirms or rejects cashback (owner 2026-11-04), so
 * every line that says who decides names the brand. Each string is English and
 * the `tc()` key, with `{brand}` filled by the shop's name.
 */
export const BRAND_DECIDES_COPY = {
  confirmStep: "{brand} confirms",
  decides: "{brand} confirms or rejects your cashback",
  // The brand's legal reservation, worded on the owner's Traveloka model (2026-11-04).
  reserve: "{brand} reserves the right to change cashback rates, terms and conditions, or suspend promotions without prior notice.",
} as const;

/** The tracking step's label as the page says it: the confirm step names the brand. */
export function brandTrackingStepLabel(label: string): string {
  return label === "Confirm" ? BRAND_DECIDES_COPY.confirmStep : label;
}

/** "ข้อควรทราบ" on Rates and terms, split before paying and after ordering (owner 2026-11-04). */
export const BRAND_SHEET_TIP_GROUPS = [
  {
    title: "Before you pay",
    tips: [
      "Always start from GoGoCash. One click earns cashback on one order.",
      "Don't use ad blockers or click another affiliate's link",
      "A discount code from elsewhere may mean no cashback",
      "No cashback: items from Live/Videos, bill and credit card payments",
    ],
  },
  {
    title: "After you order",
    tips: [
      "Cancelled or returned orders don't earn cashback. A partial return lowers the amount.",
      "{brand} can take cashback back even after confirming it",
      "You can withdraw once {brand} finishes processing the payment",
    ],
  },
] as const;
