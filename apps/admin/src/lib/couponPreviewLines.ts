import { cutMoney2 } from "@gogocash/contracts";
import type { CouponRequestForm } from "@/types/coupon";

/**
 * The lines the customer coupon card shows, built from the admin form.
 *
 * This is a second implementation of wording that lives in the phone app
 * (`apps/app/src/components/shop/ShopCouponDeals.tsx`), because a React Native
 * component cannot be rendered here. `CouponPreview.parity.test.ts` fails the
 * build if the app's wording or its set of lines changes without this file
 * following — a preview that quietly drifts is worse than no preview.
 *
 * A null line means "admin has not filled this in yet"; the preview marks it
 * as a blank rather than hiding it, so the operator can see what is missing.
 */
export type CouponPreviewLines = {
  brand: string | null;
  name: string | null;
  headline: string | null;
  conditions: string | null;
  quantity: string | null;
  period: string | null;
  action: string;
};

const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Calendar date, read as a YYYY-MM-DD prefix so no timezone can shift the day. */
function formatEndDate(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return `${day} ${EN_MONTHS[month - 1]} ${year}`;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatDiscount(form: CouponRequestForm): string | null {
  const discount = Number(form.discount);
  if (!form.discount_type || !Number.isFinite(discount)) return null;
  // #3106: cut to 2 decimals, never rounded.
  const value = Number.isInteger(discount)
    ? discount
    : cutMoney2(discount).toFixed(2);
  if (form.discount_type === "cash") {
    const currency = text(form.discount_currency);
    return currency ? `${currency} ${value} off` : `${value} off`;
  }
  return `${value}% off`;
}

function formatHeadline(form: CouponRequestForm): string | null {
  const discount = formatDiscount(form);
  if (!discount) return null;
  const cap = form.max_cap_enabled ? text(form.max_cap) : null;
  if (!cap) return discount;
  const currency = text(form.max_cap_currency);
  return `${discount}, up to ${currency ? `${currency} ` : ""}${cap}`;
}

/** How many times one person may use the coupon, mirroring the card's rule. */
function usesPerPerson(form: CouponRequestForm): number | null {
  if (form.one_time_use_enabled === true) return 1;
  const typed = Number(text(form.usage_per_user));
  if (Number.isFinite(typed) && typed > 0) return typed;
  return form.one_time_use_enabled === false ? null : 1;
}

function formatConditions(form: CouponRequestForm): string | null {
  const parts: string[] = [];
  const eligibility = text(form.eligibility);
  if (eligibility) parts.push(eligibility);
  const perPerson = usesPerPerson(form);
  if (perPerson !== null) {
    parts.push(
      perPerson === 1 ? "One use per person" : `${perPerson} uses per person`,
    );
  }
  const minimumSpend = form.min_spend_enabled ? text(form.min_spend) : null;
  parts.push(
    minimumSpend
      ? `Min spend ${text(form.min_spend_currency) ?? ""} ${minimumSpend}`
          .replace(/\s+/g, " ")
          .trim()
      : "No minimum spend",
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

function formatQuantity(form: CouponRequestForm): string | null {
  if (form.unlimited_amount_enabled) return "Unlimited for you all!";
  const amount = text(form.available_code_amount);
  if (!amount) return null;
  return `Limited for first ${amount} persons only!`;
}

export function buildCouponPreviewLines(
  form: CouponRequestForm,
  brandName: string,
): CouponPreviewLines {
  const code = form.code_enabled ? text(form.code) : null;
  const endsOn = formatEndDate(form.end_date);
  return {
    brand: text(brandName),
    name: text(form.name),
    headline: formatHeadline(form),
    conditions: formatConditions(form),
    quantity: formatQuantity(form),
    period: endsOn ? `Now to ${endsOn}` : null,
    action: code ? `Get code ${code}` : "Get code now!",
  };
}
