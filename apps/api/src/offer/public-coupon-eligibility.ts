import { BANGKOK_UTC_OFFSET_MS } from 'src/utils/bangkok-day';
import { safeTrackingUrlOrNull } from './safe-tracking-link';

/**
 * The public brand-coupon contract: which stored coupons a customer may see
 * (`isPublicCouponEligible`) and which fields of them are public
 * (`pickPublicCoupon`). Extracted from `offer.service.ts` unchanged so the
 * merchant coupon list, the cross-brand browse, and new read surfaces (Home
 * feed, Flash Sale) all apply one rule.
 */

const PUBLIC_COUPON_FIELDS = [
  '_id',
  'name',
  'description',
  'code',
  'code_enabled',
  'offer_id',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'eligibility',
  'min_spend',
  'min_spend_currency',
  'max_cap',
  'max_cap_enabled',
  'max_cap_currency',
  'discount',
  'discount_type',
  'discount_currency',
  'quantity',
  'unlimited_amount_enabled',
  'one_time_use_enabled',
  'usage_per_user',
  'terms_and_conditions',
] as const;

/**
 * Mongo projection for a public coupon read: the public allowlist plus the two
 * stored fields `isPublicCouponEligible` needs (`disabled`, `quantity_used`),
 * which `pickPublicCoupon` then drops.
 */
export const PUBLIC_COUPON_SELECT = [
  ...PUBLIC_COUPON_FIELDS,
  'disabled',
  'quantity_used',
].join(' ');

/**
 * Lenient boolean coercion for stored coupon/offer flags and admin form bodies:
 * a boolean, or the strings `"true"`/`"false"` (any case, trimmed). Anything
 * else is `fallback`. Shared with `offer.service.ts` so the admin write path and
 * the public read path agree on what counts as true.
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
 * Shared with `offer.service.ts` for the same reason as `parseBoolean`.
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
 * `quantity_used < quantity`). Read it with `PUBLIC_COUPON_SELECT` so
 * `disabled` and `quantity_used` are present. Archived rows and market scope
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

/**
 * The public shape of a coupon for the shop-page list and the coupon browse.
 *
 * It exposes the voucher `code` when `code_enabled` resolves true, and
 * `link_available` (#3130): true only when a populated `offer_id` carries a
 * safe `tracking_link`. The app needs that boolean, never the URL, because the
 * coupon's Use button mints a member-tagged link server-side.
 *
 * `destination_url` is still emitted for app bundles that predate
 * `link_available`; it is removed once that release has shipped.
 * Surfaces that must never carry codes or tracking/destination URLs (Home feed,
 * Flash Sale) must build their own projection instead of calling this.
 */
export function pickPublicCoupon(coupon: Record<string, any>) {
  const result = PUBLIC_COUPON_FIELDS.reduce<Record<string, any>>(
    (acc, field) => {
      if (coupon[field] !== undefined) acc[field] = coupon[field];
      return acc;
    },
    {},
  );
  const code = typeof coupon.code === 'string' ? coupon.code.trim() : '';
  const quantity = parseOptionalNumber(coupon.quantity) ?? 0;
  const quantityUsed = parseOptionalNumber(coupon.quantity_used) ?? 0;
  const codeEnabled =
    coupon.code_enabled === undefined
      ? Boolean(code)
      : parseBoolean(coupon.code_enabled);
  result.code_enabled = codeEnabled;
  result.code = codeEnabled ? code : '';
  if (coupon.one_time_use_enabled !== undefined) {
    result.one_time_use_enabled = parseBoolean(coupon.one_time_use_enabled);
  }
  result.unlimited_amount_enabled =
    coupon.unlimited_amount_enabled === undefined
      ? quantity <= 0
      : parseBoolean(coupon.unlimited_amount_enabled);
  if (coupon.max_cap_enabled !== undefined) {
    result.max_cap_enabled = parseBoolean(coupon.max_cap_enabled);
  }
  const populatedOffer =
    coupon.offer_id && typeof coupon.offer_id === 'object'
      ? coupon.offer_id
      : null;
  result.link_available = false;
  if (populatedOffer) {
    // `logo_circle` is only populated by the cross-brand browse (#2611), where
    // the list has to say whose coupon each row is. Absent fields are skipped
    // below, so the single-brand read's payload is unchanged.
    result.offer_id = [
      '_id',
      'offer_name',
      'offer_name_display',
      'logo_circle',
    ].reduce<Record<string, unknown>>((offer, field) => {
      if (populatedOffer[field] !== undefined) {
        offer[field] = populatedOffer[field];
      }
      return offer;
    }, {});
    const destination = safeTrackingUrlOrNull(populatedOffer.tracking_link);
    result.link_available = Boolean(destination);
    if (destination) result.destination_url = destination;
  }
  result.remaining_quantity = result.unlimited_amount_enabled
    ? null
    : Math.max(0, quantity - quantityUsed);
  return result;
}
