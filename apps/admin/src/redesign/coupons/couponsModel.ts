import {
  formatCouponAudienceLabel,
  formatCouponDiscount,
  formatCouponMaxCapLabel,
  formatCouponMinSpendLabel,
  isCouponExpired,
  isCouponRanOut,
} from "@/lib/couponStatus";
import { formatDate } from "@/lib/dateFormat";
import type { CouponData } from "@/types/coupon";

import { formatDateTimeLine } from "../format";

/** Board status words (page 48), mapped from start/end/disabled/quantity. */
export type CouponStatusWords =
  "Live" | "Starts later" | "Ended" | "Off" | "Run out";

export type CouponFrameKey = "live" | "starts-later" | "ended";

export type CouponListRow = {
  id: string;
  name: string;
  code: string;
  brand: string;
  discountLine: string;
  limitsLine: string;
  validDates: string;
  status: CouponStatusWords;
  statusDates: string | null;
};

const BANGKOK_UTC_OFFSET_HOURS = 7;

function normYmd(raw: string | null | undefined): string | null {
  const t = String(raw ?? "").trim();
  if (!t) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(t);
  return m ? m[1] : null;
}

function normTime(
  raw: string | null | undefined,
): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(raw ?? "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

function couponBangkokBoundary(
  dateRaw: string | null | undefined,
  timeRaw: string | null | undefined,
  endOfDay: boolean,
): number | null {
  const ymd = normYmd(dateRaw);
  if (!ymd) return null;
  const [year, month, day] = ymd.split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return null;
  }
  const time = normTime(timeRaw);
  const hours = time?.hours ?? (endOfDay ? 23 : 0);
  const minutes = time?.minutes ?? (endOfDay ? 59 : 0);
  return Date.UTC(
    year,
    month - 1,
    day,
    hours - BANGKOK_UTC_OFFSET_HOURS,
    minutes,
    endOfDay && !time ? 59 : 0,
    endOfDay && !time ? 999 : 0,
  );
}

function isCouponStarted(
  coupon: Pick<CouponData, "start_date" | "start_time">,
  now: Date,
): boolean {
  const start = couponBangkokBoundary(
    coupon.start_date,
    coupon.start_time,
    false,
  );
  return start === null || now.getTime() >= start;
}

export function couponStatusWords(
  coupon: Pick<
    CouponData,
    | "disabled"
    | "start_date"
    | "start_time"
    | "end_date"
    | "end_time"
    | "quantity"
    | "quantity_used"
    | "unlimited_amount_enabled"
  >,
  now: Date = new Date(),
): CouponStatusWords {
  if (!isCouponStarted(coupon, now)) return "Starts later";
  if (coupon.disabled) return "Off";
  if (isCouponRanOut(coupon)) return "Run out";
  if (isCouponExpired(coupon, now)) return "Ended";
  return "Live";
}

function couponFrameForStatus(status: CouponStatusWords): CouponFrameKey {
  if (status === "Starts later") return "starts-later";
  if (status === "Ended" || status === "Run out") return "ended";
  return "live";
}

export function couponDiscountLimitsLine(
  coupon: Pick<
    CouponData,
    | "discount"
    | "discount_type"
    | "discount_currency"
    | "min_spend"
    | "min_spend_enabled"
    | "min_spend_currency"
    | "max_cap"
    | "max_cap_enabled"
    | "max_cap_currency"
  >,
): { discount: string; limits: string } {
  const discount = formatCouponDiscount(coupon);
  const limits = [
    formatCouponMinSpendLabel(coupon),
    formatCouponMaxCapLabel(coupon),
  ].join(" · ");
  return { discount, limits };
}

export function couponValidDatesLine(
  coupon: Pick<
    CouponData,
    "start_date" | "end_date" | "start_time" | "end_time"
  >,
): string {
  const start = coupon.start_date
    ? formatDateTimeLine(
        coupon.start_time
          ? `${coupon.start_date}T${coupon.start_time}`
          : coupon.start_date,
      )
    : null;
  const end = coupon.end_date
    ? formatDateTimeLine(
        coupon.end_time
          ? `${coupon.end_date}T${coupon.end_time}`
          : coupon.end_date,
      )
    : null;
  if (start && end) return `${start} – ${end}`;
  if (start) return `From ${start}`;
  if (end) return `Until ${end}`;
  return "—";
}

function couponStatusDatesLine(
  status: CouponStatusWords,
  coupon: Pick<CouponData, "start_date" | "end_date">,
): string | null {
  if (status === "Starts later" && coupon.start_date) {
    return `Starts ${formatDate(coupon.start_date)}`;
  }
  if (status === "Ended" && coupon.end_date) {
    return `Ended ${formatDate(coupon.end_date)}`;
  }
  if (status === "Live" && coupon.end_date) {
    return `Until ${formatDate(coupon.end_date)}`;
  }
  return null;
}

function couponBrandLabel(coupon: CouponData): string {
  const offer = coupon.offer_id;
  if (!offer) return "—";
  return offer.offer_name_display?.trim() || offer.offer_name?.trim() || "—";
}

export function buildCouponListRow(
  coupon: CouponData,
  now: Date = new Date(),
): CouponListRow {
  const status = couponStatusWords(coupon, now);
  const { discount, limits } = couponDiscountLimitsLine(coupon);
  return {
    id: coupon._id,
    name: coupon.name?.trim() || "Untitled coupon",
    code: coupon.code?.trim() || "",
    brand: couponBrandLabel(coupon),
    discountLine: discount,
    limitsLine: limits,
    validDates: couponValidDatesLine(coupon),
    status,
    statusDates: couponStatusDatesLine(status, coupon),
  };
}

/**
 * Delete is Admin / Super Admin only (API `@Roles('approver')`, mock gate).
 * Editors with `coupon:manage` may still Add / Edit and Record a use.
 */
export function canDeleteCoupon(role: {
  role?: string | null;
  apiRole?: string | null;
}): boolean {
  const ui = (role.role ?? "").toLowerCase();
  const api = (role.apiRole ?? "").toLowerCase();
  return (
    ui === "admin" ||
    ui === "super_admin" ||
    api === "approver" ||
    api === "superadmin" ||
    api === "super_admin"
  );
}

/** Unique brand labels for the Brand filter, sorted. */
export function couponBrandFilterOptions(
  coupons: readonly CouponData[],
): { value: string; label: string }[] {
  const names = new Set<string>();
  for (const coupon of coupons) {
    const label = couponBrandLabel(coupon).trim();
    if (label) names.add(label);
  }
  return [...names]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ value: name, label: name }));
}

export function countCouponFrames(
  coupons: readonly CouponData[],
  now: Date = new Date(),
): Record<CouponFrameKey, number> {
  const counts: Record<CouponFrameKey, number> = {
    live: 0,
    "starts-later": 0,
    ended: 0,
  };
  for (const coupon of coupons) {
    counts[couponFrameForStatus(couponStatusWords(coupon, now))] += 1;
  }
  return counts;
}

export function filterCouponsByFrame(
  coupons: readonly CouponData[],
  frame: CouponFrameKey | null,
  now: Date = new Date(),
): CouponData[] {
  if (!frame) return [...coupons];
  return coupons.filter(
    (coupon) => couponFrameForStatus(couponStatusWords(coupon, now)) === frame,
  );
}

export function couponAudienceWords(
  coupon: Pick<CouponData, "eligibility">,
): string {
  return formatCouponAudienceLabel(coupon);
}

export function couponUsesPerMemberLabel(
  coupon: Pick<CouponData, "one_time_use_enabled" | "usage_per_user">,
): string {
  if (coupon.one_time_use_enabled !== false) return "1 use per member";
  const n = Number(coupon.usage_per_user);
  if (Number.isFinite(n) && n > 0) {
    return `${n} uses per member`;
  }
  return "Uses per member unknown";
}

export function couponCodesAmountLabel(
  coupon: Pick<
    CouponData,
    "unlimited_amount_enabled" | "quantity" | "quantity_used"
  >,
): string {
  if (coupon.unlimited_amount_enabled !== false && !(coupon.quantity ?? 0)) {
    return "No limit on codes";
  }
  const total = coupon.quantity ?? 0;
  const used = coupon.quantity_used ?? 0;
  return `${used.toLocaleString()} of ${total.toLocaleString()} codes used`;
}
