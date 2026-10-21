import { isOfferListResponse } from "@mobile/api/catalogTypes";
import { cutMoney2 } from "@gogocash/contracts";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";

import { guideDaysFrom, guideSampleCoupon } from "../brand/brandGuideModel";

function rateNumber(value: number | string | undefined): number | null {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** #3106: a shown rate is cut to 2 decimals, never rounded. */
function percent(n: number | null): string | null {
  return n === null ? null : `${cutMoney2(n)}%`;
}

/**
 * The "สูงสุด x%" badges on the Shop and Travel tiles: the best rate of every
 * shop, and of travel shops. Without the full shop list (the preview build),
 * Shop falls back to the best of the top shops and Travel shows none.
 */
export function homeGuideTopRates(data: unknown, topShopRates: readonly string[] = []): { all: string | null; travel: string | null } {
  if (!isOfferListResponse(data)) {
    const best = topShopRates.map((rate) => rateNumber(rate)).filter((n): n is number => n !== null);
    return { all: percent(best.length > 0 ? Math.max(...best) : null), travel: null };
  }
  let all: number | null = null;
  let travel: number | null = null;
  for (const offer of data.data) {
    const rate = offer.disabled ? null : rateNumber(offer.commission_store);
    if (rate === null) continue;
    all = Math.max(all ?? 0, rate);
    if ((offer.categories ?? "").trim().toLowerCase() === "travel") travel = Math.max(travel ?? 0, rate);
  }
  return { all: percent(all), travel: percent(travel) };
}

/** The drawing's four deals, for the preview build only (it has no coupons). */
export function homeGuideSampleCoupons(now: Date): ShopCoupon[] {
  return [
    guideSampleCoupon("sample:shopee", "ช้อปครบ ฿999", 100, "cash", guideDaysFrom(now, 1), "Shopee"),
    guideSampleCoupon("sample:klook", "กิจกรรมท่องเที่ยว", 200, "cash", guideDaysFrom(now, 4), "Klook Travel"),
    guideSampleCoupon("sample:shein", "ทุกรายการ", 15, "percent", guideDaysFrom(now, 6), "Shein"),
    guideSampleCoupon("sample:lotus", "สูงสุด ฿150", 10, "percent", guideDaysFrom(now, 3), "Lotus's"),
  ];
}

/** Deal card colours, in the drawing's order. */
export const HOME_GUIDE_COUPON_TINTS = ["#FFEFE8", "#FFF4E0", "#EEF0F2", "#E6FAF5"] as const;
/** The same four at night: deep washes of the same hues, so the night ink reads on each. */
export const HOME_GUIDE_COUPON_TINTS_DARK = ["#3A2620", "#3D3520", "#22282A", "#0D3D32"] as const;
