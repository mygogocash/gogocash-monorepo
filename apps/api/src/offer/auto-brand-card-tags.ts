/**
 * #3984 — automatic brand card tags and Brand info Upsize / Coupon rollups.
 *
 * Upsize windows use the same Bangkok-bound parser as the upsize Max cap
 * (`parseUpsizeBound` in withdraw/upsize-max-cap). Coupons that count must
 * pass the shop-page eligibility rule and carry a usable code.
 */

import {
  isPublicCouponEligible,
  parseBoolean,
} from 'src/offer/public-coupon-eligibility';
import {
  normalizeOfferDisplayTags,
  type OfferDisplayTags,
} from 'src/offer/offer-display-tags.util';
import {
  parseUpsizeBound,
  type UpsizeMaxCapFields,
} from 'src/withdraw/upsize-max-cap';

const START_FALLBACK_CLOCK = '00:00:00';
const END_FALLBACK_CLOCK = '23:59:59';

export type UpsizeTagStatus = 'live' | 'scheduled';

export type UpsizeTagSummary = {
  status: UpsizeTagStatus;
  program: string;
  /** `YYYY-MM-DD` as admin entered it, or empty when open. */
  start_date: string;
  end_date: string;
  offer_id: string;
};

export type CouponTagSummary = {
  live_count: number;
  program: string;
  offer_id: string;
};

export type UpsizeWindowOffer = UpsizeMaxCapFields & {
  _id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  upsize_special_commission?: unknown;
  upsize_product_types?: unknown;
  upsize_all_product_types?: unknown;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function programmeName(offer: UpsizeWindowOffer, fallbackId: string): string {
  return (
    text(offer.offer_name) || text(offer.offer_name_display) || fallbackId
  );
}

/** True when any upsize field is set — same idea as the admin upsize check. */
export function hasUpsizeConfigured(offer: UpsizeWindowOffer): boolean {
  return Boolean(
    text(offer.upsize_start_date) ||
      text(offer.upsize_end_date) ||
      text(offer.upsize_start_time) ||
      text(offer.upsize_end_time) ||
      (typeof offer.upsize_special_commission === 'number' &&
        Number.isFinite(offer.upsize_special_commission)) ||
      (typeof offer.upsize_max_cap === 'number' &&
        Number.isFinite(offer.upsize_max_cap) &&
        offer.upsize_max_cap > 0) ||
      (Array.isArray(offer.upsize_product_types) &&
        offer.upsize_product_types.length > 0) ||
      offer.upsize_all_product_types === true,
  );
}

/**
 * Live = now inside the Bangkok window. Scheduled = start is still ahead.
 * Ended (past the end bound) and unconfigured return null so Brand info drops
 * the row and Extra cashback stays off.
 */
export function resolveUpsizeTagStatus(
  offer: UpsizeWindowOffer,
  nowMs: number,
): UpsizeTagStatus | null {
  if (!hasUpsizeConfigured(offer)) return null;
  const start = parseUpsizeBound(
    offer.upsize_start_date,
    offer.upsize_start_time,
    START_FALLBACK_CLOCK,
  );
  const end = parseUpsizeBound(
    offer.upsize_end_date,
    offer.upsize_end_time,
    END_FALLBACK_CLOCK,
  );
  if (end != null && nowMs > end) return null;
  if (start != null && nowMs < start) return 'scheduled';
  return 'live';
}

export function upsizeTagForOffer(
  offer: UpsizeWindowOffer,
  nowMs: number,
): UpsizeTagSummary | null {
  const status = resolveUpsizeTagStatus(offer, nowMs);
  if (!status) return null;
  const offerId = String(offer._id ?? '');
  return {
    status,
    program: programmeName(offer, offerId),
    start_date: text(offer.upsize_start_date),
    end_date: text(offer.upsize_end_date),
    offer_id: offerId,
  };
}

/**
 * Prefer Live over Scheduled; when equal, the earlier start, then name.
 * Used for Brand info's single Upsize row.
 */
export function rollupBrandUpsize(
  offers: readonly UpsizeWindowOffer[],
  nowMs: number,
): UpsizeTagSummary | null {
  const rows = offers
    .map((offer) => upsizeTagForOffer(offer, nowMs))
    .filter((row): row is UpsizeTagSummary => row != null);
  if (!rows.length) return null;
  rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'live' ? -1 : 1;
    const startCmp = a.start_date.localeCompare(b.start_date);
    if (startCmp !== 0) return startCmp;
    return a.program.localeCompare(b.program);
  });
  return rows[0] ?? null;
}

/**
 * A shop-visible coupon with a usable discount code. Matches
 * `getCouponId` eligibility, then requires a non-blank code that is not
 * explicitly disabled (`code_enabled === false`).
 */
export function isLiveGrabCoupon(
  coupon: Record<string, unknown>,
  now: Date,
): boolean {
  if (!isPublicCouponEligible(coupon, now)) return false;
  const code = text(coupon.code);
  if (!code) return false;
  if (coupon.code_enabled === undefined) return true;
  return parseBoolean(coupon.code_enabled, false);
}

export function rollupBrandCoupons(args: {
  coupons: readonly Record<string, unknown>[];
  offersById: ReadonlyMap<string, { name: string }>;
  now: Date;
}): CouponTagSummary | null {
  const liveByOffer = new Map<string, number>();
  for (const coupon of args.coupons) {
    if (!isLiveGrabCoupon(coupon, args.now)) continue;
    const offerId =
      coupon.offer_id &&
      typeof coupon.offer_id === 'object' &&
      coupon.offer_id !== null &&
      '_id' in (coupon.offer_id as object)
        ? String((coupon.offer_id as { _id: unknown })._id)
        : String(coupon.offer_id ?? '');
    if (!offerId || offerId === 'undefined') continue;
    liveByOffer.set(offerId, (liveByOffer.get(offerId) ?? 0) + 1);
  }
  if (!liveByOffer.size) return null;

  let bestOfferId = '';
  let bestCount = 0;
  let bestName = '';
  for (const [offerId, count] of liveByOffer) {
    const name = args.offersById.get(offerId)?.name ?? offerId;
    if (
      count > bestCount ||
      (count === bestCount && name.localeCompare(bestName) < 0)
    ) {
      bestOfferId = offerId;
      bestCount = count;
      bestName = name;
    }
  }
  const live_count = [...liveByOffer.values()].reduce((a, b) => a + b, 0);
  return {
    live_count,
    program: bestName,
    offer_id: bestOfferId,
  };
}

/** Extra cashback tag follows a Live upsize only (not Scheduled). */
export function autoExtraCashbackTag(
  offer: UpsizeWindowOffer,
  nowMs: number,
): boolean {
  return resolveUpsizeTagStatus(offer, nowMs) === 'live';
}

export function autoGrabCouponTag(
  coupons: readonly Record<string, unknown>[],
  now: Date,
): boolean {
  return coupons.some((coupon) => isLiveGrabCoupon(coupon, now));
}

/**
 * When the auto switch is on, replace the two app tags. Other merchandising
 * tags stay as stored. When off, return the normalized hand-set tags.
 */
export function applyAutoBrandCardTags(args: {
  stored: unknown;
  autoEnabled: boolean;
  extraCashback: boolean;
  grabCoupon: boolean;
}): OfferDisplayTags {
  const tags = normalizeOfferDisplayTags(args.stored);
  if (!args.autoEnabled) return tags;
  return {
    ...tags,
    extra_cashback_tag: args.extraCashback,
    grab_coupon_tag: args.grabCoupon,
  };
}

/** Format Brand info date range the way the drawing shows it (dd/mm/yyyy). */
export function formatUpsizeDateRange(
  startDate: string,
  endDate: string,
): string {
  const fmt = (raw: string): string => {
    const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return raw.trim();
    return `${m[3]}/${m[2]}/${m[1]}`;
  };
  const start = startDate ? fmt(startDate) : '';
  const end = endDate ? fmt(endDate) : '';
  if (start && end) return `${start} to ${end}`;
  if (start) return `from ${start}`;
  if (end) return `until ${end}`;
  return '';
}
