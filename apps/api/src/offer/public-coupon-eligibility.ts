import { BANGKOK_UTC_OFFSET_MS } from 'src/utils/bangkok-day';

/**
 * The public brand-coupon eligibility rule: which stored coupons a customer
 * may see (`isPublicCouponEligible`). In gogocash-v2 this module is
 * `offer.service.ts`'s rule extracted unchanged, together with the public
 * projection (`pickPublicCoupon`).
 *
 * Production port (design mix): only the eligibility half is ported, for the
 * v2 Home engagement reads (Home feed, Flash Sale). `offer.service.ts` keeps
 * its own private copy of these helpers and its own projection, untouched, so
 * the shop-page coupon list is unchanged; the logic below is the same text.
 */

/**
 * Lenient boolean coercion for stored coupon/offer flags and admin form bodies:
 * a boolean, or the strings `"true"`/`"false"` (any case, trimmed). Anything
 * else is `fallback`. The same rule as `offer.service.ts`'s own `parseBoolean`.
 */
export function parseBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
}

/**
 * A finite number, or a non-blank string that parses to one; otherwise `null`.
 * The same rule as `offer.service.ts`'s own `parseOptionalNumber`.
 */
export function parseOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function couponCalendarDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
}

/**
 * A coupon's start or end instant (epoch ms) from its stored Bangkok calendar
 * date and optional `HH:MM[:SS]` time. With no time, a start is 00:00:00.000
 * and an end is 23:59:59.999 Bangkok. Returns `null` for a missing, malformed,
 * or impossible date (for example 31 February) or a malformed time.
 */
export function couponBangkokBoundary(
  dateValue: unknown,
  timeValue: unknown,
  endOfDay: boolean,
): number | null {
  const date = couponCalendarDate(dateValue);
  const dateMatch = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) return null;

  const time = typeof timeValue === 'string' ? timeValue.trim() : '';
  const timeMatch = time.match(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
  if (time && !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = timeMatch ? Number(timeMatch[1]) : endOfDay ? 23 : 0;
  const minute = timeMatch ? Number(timeMatch[2]) : endOfDay ? 59 : 0;
  const second = timeMatch?.[3]
    ? Number(timeMatch[3])
    : !timeMatch && endOfDay
      ? 59
      : 0;
  const millisecond = !timeMatch && endOfDay ? 999 : 0;
  const timestamp =
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond) -
    BANGKOK_UTC_OFFSET_MS;

  // Date.UTC normalizes impossible dates (for example 31 February). Reject
  // those rather than silently shifting a coupon's availability window.
  const bangkokLocal = new Date(timestamp + BANGKOK_UTC_OFFSET_MS);
  if (
    bangkokLocal.getUTCFullYear() !== year ||
    bangkokLocal.getUTCMonth() !== month - 1 ||
    bangkokLocal.getUTCDate() !== day
  ) {
    return null;
  }
  return timestamp;
}

/**
 * True when a stored coupon may be shown publicly at `now`: not disabled,
 * inside its inclusive Bangkok window, and with inventory left (unlimited, or
 * `quantity_used < quantity`). The caller's projection must include
 * `disabled` and `quantity_used`. Archived rows and market scope
 * are the caller's query filters, not checked here.
 */
export function isPublicCouponEligible(
  coupon: Record<string, any>,
  now: Date,
): boolean {
  const start = couponBangkokBoundary(
    coupon.start_date,
    coupon.start_time,
    false,
  );
  const end = couponBangkokBoundary(coupon.end_date, coupon.end_time, true);
  const nowTime = now.getTime();
  if (
    parseBoolean(coupon.disabled) ||
    start === null ||
    end === null ||
    !Number.isFinite(nowTime) ||
    start > nowTime ||
    end < nowTime
  ) {
    return false;
  }

  const quantity = parseOptionalNumber(coupon.quantity) ?? 0;
  const quantityUsed = parseOptionalNumber(coupon.quantity_used) ?? 0;
  const unlimitedAmountEnabled =
    coupon.unlimited_amount_enabled === undefined
      ? quantity <= 0
      : parseBoolean(coupon.unlimited_amount_enabled);
  return unlimitedAmountEnabled || (quantity > 0 && quantityUsed < quantity);
}
