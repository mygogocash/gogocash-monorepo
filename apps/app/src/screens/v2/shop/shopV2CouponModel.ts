import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import { cutMoney2 } from "@gogocash/contracts";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import {
  conditionParts,
  hasVisibleCode,
  type Translate,
} from "@mobile/screens/v2/deals/couponPresentation";

/*
 * Pure presentation for the v2 brand-page coupon list (ShopV2CouponList).
 *
 * Every line is built from a field the coupon API returned, worded the way the
 * v2 Promos tickets word it (couponPresentation), so one coupon reads the same
 * on both v2 surfaces. Nothing is estimated: no savings, no countdowns of what
 * is left, and a zero never prints ("0% off" is no saving at all).
 */

/** Which state blocks the section shows. Same rules as the legacy list. */
export type ShopV2CouponListState = {
  readonly loading: boolean;
  readonly error: boolean;
  readonly empty: boolean;
  readonly list: boolean;
};

export function resolveShopV2CouponListState(
  status: CustomerAccountResourceStatus,
  count: number,
): ShopV2CouponListState {
  return {
    loading: status === "loading",
    error: status === "error" || status === "offline" || status === "disabled",
    empty: (status === "empty" || status === "ready") && count === 0,
    // Coupons already in hand stay on screen while a refresh runs or fails.
    list: count > 0,
  };
}

/** #3106: cut to 2 decimals, never rounded. */
function formatAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : cutMoney2(value).toFixed(2);
}

function isPositive(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

export type ShopV2CouponValue = {
  /** "12% off" / "THB 100 off": the saving as the coupon states it. */
  readonly value: string;
  /** "Max THB 500" when admin capped the saving; null otherwise. */
  readonly cap: string | null;
};

/**
 * The ticket stub: the discount and, separately, its cap. Every currency is
 * whatever admin stored on the coupon, never a default. Null when the coupon
 * states no positive discount.
 */
export function shopV2CouponValue(
  coupon: ShopCoupon,
  tc: Translate,
): ShopV2CouponValue | null {
  if (!isPositive(coupon.discount) || coupon.discountType === null) return null;
  const amount = formatAmount(coupon.discount);
  const value =
    coupon.discountType === "cash"
      ? tc("{amount} off", {
          amount: coupon.discountCurrency
            ? `${coupon.discountCurrency} ${amount}`
            : amount,
        })
      : tc("{value}% off", { value: amount });
  if (!isPositive(coupon.maxCap)) return { value, cap: null };
  const capAmount = formatAmount(coupon.maxCap);
  return {
    value,
    cap: tc("Max {cap}", {
      cap: coupon.maxCapCurrency
        ? `${coupon.maxCapCurrency} ${capAmount}`
        : capAmount,
    }),
  };
}

/**
 * Who it is for and what it takes: eligibility, the per-person limit and the
 * minimum spend. The size of a limited offer has its own line
 * (`shopV2CouponQuantity`), so it is left out here.
 */
export function shopV2CouponConditions(
  coupon: ShopCoupon,
  tc: Translate,
): string {
  return conditionParts({ ...coupon, remainingQuantity: null }, tc).join(" · ");
}

/**
 * Owner rule (2026-09-05): the size of a limited offer is the amount admin
 * set, not what is left — it must not tick down as codes go. Older coupons
 * that never stored an amount fall back to the remaining count, the only
 * number they have. No line at all when admin set no limit.
 */
export function shopV2CouponQuantity(
  coupon: ShopCoupon,
  tc: Translate,
): string | null {
  if (coupon.remainingQuantity === null) return null;
  const count = coupon.totalQuantity ?? coupon.remainingQuantity;
  return count > 0 ? tc("First {count} people only", { count }) : null;
}

/**
 * The ticket's one action, in the legacy card's order: a visible code copies;
 * an enabled code with no value is never reclassified as link-only; a
 * code-less coupon whose link is available hands off through the screen;
 * anything else says the link is unavailable.
 */
export type ShopV2CouponAction =
  | "copy"
  | "codeUnavailable"
  | "use"
  | "linkUnavailable";

export function resolveShopV2CouponAction(
  coupon: Pick<ShopCoupon, "code" | "codeEnabled" | "linkAvailable">,
): ShopV2CouponAction {
  if (hasVisibleCode(coupon)) return "copy";
  if (coupon.codeEnabled) return "codeUnavailable";
  return coupon.linkAvailable ? "use" : "linkUnavailable";
}

/** Admin types this in a textarea; flow it as one paragraph, with the terms. */
export function shopV2CouponNote(
  coupon: Pick<ShopCoupon, "description">,
): string | null {
  return coupon.description?.replace(/\s+/g, " ").trim() || null;
}
