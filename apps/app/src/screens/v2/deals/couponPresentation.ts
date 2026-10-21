import {
  bangkokDayStartUtcMs,
  nextBangkokMidnight as contractsNextBangkokMidnight,
  cutMoney2,
} from "@gogocash/contracts";

import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { formatUpsizeEndDate } from "@mobile/api/upsizeEndDate";

/*
 * Pure presentation for the v2 Deals list (GoGoCash 2.0, Gojek pattern).
 *
 * Every line here is built from a field the coupon API returned. Nothing is
 * ranked by "saving" (percent and cash coupons in different currencies are
 * not comparable), no count ticks down, and a coupon with no readable end date
 * simply shows no expiry. Filters are derived from coupon fields only — never
 * from brand category, which cannot describe a coupon (#2611).
 *
 * Copy is passed in as `tc` so each literal stays next to its call and the
 * source-reading copy tests can see it.
 */
export type Translate = (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

export type DealFilterId =
  | "all"
  | "endingSoon"
  | "withCode"
  | "noCode"
  | "noMinSpend";

/** "Ending soon": the coupon's last day falls within this many days. */
export const ENDING_SOON_DAYS = 7;
/** Urgent: the expiry line switches to "Ends today / tomorrow / in n days". */
export const URGENT_DAYS = 3;
/** The featured rail shows at most this many real coupons. */
export const FEATURED_MAX = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Today in Asia/Bangkok (UTC+7, no DST) as a UTC-midnight timestamp. An
 * invalid clock yields NaN, as it always has.
 */
export function bangkokDay(now: number): number {
  return bangkokDayStartUtcMs(now) ?? Number.NaN;
}

/** The instant the Bangkok calendar day next turns over, strictly after `now`. */
export function nextBangkokMidnight(now: number): number {
  return contractsNextBangkokMidnight(now) ?? Number.NaN;
}

/**
 * The coupon's last day, read as a calendar date (YYYY-MM-DD prefix) exactly
 * like `formatUpsizeEndDate`, so the date shown and the day count agree.
 */
function calendarDay(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const stamp = Date.UTC(year, month - 1, day);
  return new Date(stamp).getUTCDate() === day ? stamp : null;
}

/** Whole days from today (Bangkok) to the last valid day; null when unknown. */
export function daysUntilEnd(
  coupon: Pick<ShopCoupon, "endDate">,
  now: number,
): number | null {
  const end = calendarDay(coupon.endDate);
  if (end === null) return null;
  return Math.round((end - bangkokDay(now)) / DAY_MS);
}

export function isEndingSoon(
  coupon: Pick<ShopCoupon, "endDate">,
  now: number,
): boolean {
  const days = daysUntilEnd(coupon, now);
  return days !== null && days >= 0 && days <= ENDING_SOON_DAYS;
}

export function hasVisibleCode(
  coupon: Pick<ShopCoupon, "code" | "codeEnabled">,
): boolean {
  return coupon.codeEnabled && Boolean(coupon.code);
}

/** A stored minimum of "0" is no minimum; anything else is shown as typed. */
export function hasMinimumSpend(
  coupon: Pick<ShopCoupon, "minimumSpend">,
): boolean {
  const value = coupon.minimumSpend;
  if (!value) return false;
  const numeric = Number(value);
  return !(Number.isFinite(numeric) && numeric <= 0);
}

export function matchesDealFilter(
  coupon: ShopCoupon,
  filter: DealFilterId,
  now: number,
): boolean {
  switch (filter) {
    case "endingSoon":
      return isEndingSoon(coupon, now);
    case "withCode":
      return hasVisibleCode(coupon);
    case "noCode":
      return !coupon.codeEnabled && coupon.linkAvailable === true;
    case "noMinSpend":
      return !hasMinimumSpend(coupon);
    default:
      return true;
  }
}

const FILTER_ORDER: readonly DealFilterId[] = [
  "all",
  "endingSoon",
  "withCode",
  "noCode",
  "noMinSpend",
];

/**
 * The chips worth showing: "All", plus every filter that actually narrows the
 * list. A chip that would match nothing (or everything) is hidden, so a tap
 * can never land on an empty list.
 */
export function availableDealFilters(
  coupons: readonly ShopCoupon[],
  now: number,
): readonly { id: DealFilterId; count: number }[] {
  const total = coupons.length;
  return FILTER_ORDER.map((id) => ({
    id,
    count: coupons.filter((coupon) => matchesDealFilter(coupon, id, now))
      .length,
  })).filter(
    (option) =>
      option.id === "all" || (option.count > 0 && option.count < total),
  );
}

export function dealFilterLabel(id: DealFilterId, tc: Translate): string {
  switch (id) {
    case "endingSoon":
      return tc("Ending soon");
    case "withCode":
      return tc("With code");
    case "noCode":
      return tc("No code needed");
    case "noMinSpend":
      return tc("No min. spend");
    default:
      return tc("All");
  }
}

/**
 * The featured rail: the first few coupons ending within a week, in server
 * order (soonest first). Only worth a rail when it is a real subset of a list
 * long enough to scroll past it. The rail's one action is the brand page, so
 * a coupon without a brand never appears in it.
 */
export function featuredDeals(
  coupons: readonly ShopCoupon[],
  now: number,
): readonly ShopCoupon[] {
  if (coupons.length < 4) return [];
  const ending = coupons.filter(
    (coupon) => Boolean(coupon.brandId) && isEndingSoon(coupon, now),
  );
  return ending.length >= 2 ? ending.slice(0, FEATURED_MAX) : [];
}

export function dealCountLabel(count: number, tc: Translate): string {
  return count === 1 ? tc("1 coupon") : tc("{count} coupons", { count });
}

/** #3106: cut to 2 decimals, never rounded. */
function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : cutMoney2(value).toFixed(2);
}

/**
 * The saving as the coupon states it, e.g. 8% off · max 100 in the cap
 * currency. Every currency is whatever admin stored on the coupon — never a
 * default.
 */
export function discountHeadline(
  coupon: ShopCoupon,
  tc: Translate,
): string | null {
  if (coupon.discount === null || coupon.discountType === null) return null;
  const value = formatNumber(coupon.discount);
  const discount =
    coupon.discountType === "cash"
      ? tc("{amount} off", {
          amount: coupon.discountCurrency
            ? `${coupon.discountCurrency} ${value}`
            : value,
        })
      : tc("{value}% off", { value });
  if (coupon.maxCap === null) return discount;
  const capValue = formatNumber(coupon.maxCap);
  const cap = coupon.maxCapCurrency
    ? `${coupon.maxCapCurrency} ${capValue}`
    : capValue;
  return tc("{discount} · max {cap}", { cap, discount });
}

/**
 * Who it is for and what it takes: eligibility, the per-person limit, the
 * minimum spend and — per the owner's 2026-09-05 rule — the size of a limited
 * offer as admin set it (never a remaining countdown).
 */
export function conditionParts(coupon: ShopCoupon, tc: Translate): string[] {
  const parts: string[] = [];
  if (coupon.eligibility) parts.push(coupon.eligibility);
  const perPerson =
    coupon.usagePerUser ?? (coupon.oneTimeUse === true ? 1 : null);
  if (perPerson !== null && perPerson > 0) {
    parts.push(
      perPerson === 1
        ? tc("Once per person")
        : tc("{count}× per person", { count: perPerson }),
    );
  }
  parts.push(
    hasMinimumSpend(coupon)
      ? tc("Min. spend {amount}", {
          amount: [coupon.minimumSpendCurrency, coupon.minimumSpend]
            .filter(Boolean)
            .join(" "),
        })
      : tc("No min. spend"),
  );
  if (coupon.remainingQuantity !== null) {
    parts.push(
      tc("First {count} people only", {
        count: coupon.totalQuantity ?? coupon.remainingQuantity,
      }),
    );
  }
  return parts;
}

export type DealExpiry = { readonly label: string; readonly urgent: boolean };

/** Real expiry only: urgent wording inside 3 days, the calendar date otherwise. */
export function dealExpiry(
  coupon: ShopCoupon,
  now: number,
  locale: string,
  tc: Translate,
): DealExpiry | null {
  const days = daysUntilEnd(coupon, now);
  if (days !== null && days >= 0 && days <= URGENT_DAYS) {
    return {
      label:
        days === 0
          ? tc("Ends today")
          : days === 1
            ? tc("Ends tomorrow")
            : tc("Ends in {count} days", { count: days }),
      urgent: true,
    };
  }
  const date = formatUpsizeEndDate(coupon.endDate, locale);
  return date ? { label: `${tc("Valid until")} ${date}`, urgent: false } : null;
}
