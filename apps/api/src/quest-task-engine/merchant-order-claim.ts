import { createHash } from 'node:crypto';

import {
  canonicalConversionAddress,
  type CanonicalConversionAddress,
  canonicalConversionIdentity,
} from './conversion-provider-identity';

export const MERCHANT_ORDER_CLAIMS_COLLECTION =
  'conversion_merchant_order_claims';
export const CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG =
  'CONVERSION_MERCHANT_ORDER_CLAIMS_READY';

/** Quarantine reason when another identity already owns the merchant order. */
export const MERCHANT_ORDER_IDENTITY_CONFLICT_REASON =
  'merchant_order_identity_conflict';

/**
 * Where the fence found the real merchant order (#3093). Logged and reported;
 * it never carries the order text itself.
 */
export type MerchantOrderIdentityStrategy =
  'shopee_adv_sub1' | 'trip_booking' | 'adv_sub2' | 'adv_sub2_line';

export type MerchantOrderIdentity = {
  merchantId: number;
  normalizedOrderId: string;
  /**
   * Set when one merchant order legitimately carries several conversions
   * (Shopee and the line-item programmes report one conversion per order
   * line). Each line then reserves its own claim, so siblings never block
   * each other.
   */
  lineItemKey: string | null;
  strategy: MerchantOrderIdentityStrategy;
};

export type MerchantOrderClaim = MerchantOrderIdentity & {
  claimId: string;
  canonicalIdentity: string;
};

/** Every advertiser sub field a merchant order can be found in. */
export const MERCHANT_ORDER_ADV_SUB_FIELDS = [
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
] as const;

/** Involve stamps the Trip.com booking TYPE into adv_sub2, never its id. */
const TRIP_BOOKING_TYPE_LABELS = new Set([
  'flightinternate',
  'hotelinternate',
  'activity',
  'bundle',
  'flight',
  'hotel',
]);

export function isConversionMerchantOrderClaimsReady(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] === 'true';
}

function normalizeToken(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim() : '';
}

/**
 * The advertiser sub fields, Unicode-normalised and trimmed, for the fence
 * only. Finite numbers are kept as their decimal text so a numeric product
 * id on the task-v2 durable path keys the same line as its string form
 * (#4952); other non-string fields stay absent.
 */
export function merchantOrderAdvSubFields(
  conversion: Record<string, unknown>,
): Partial<Record<(typeof MERCHANT_ORDER_ADV_SUB_FIELDS)[number], string>> {
  return Object.fromEntries(
    MERCHANT_ORDER_ADV_SUB_FIELDS.flatMap((field) => {
      const raw = conversion[field];
      if (typeof raw === 'string') return [[field, normalizeToken(raw)]];
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return [[field, String(raw)]];
      }
      return [];
    }),
  );
}

/**
 * True for an order- or booking-number-shaped token: 4 to 64 characters of
 * letters, digits and `._/-`, at least one digit, and not a date. Product
 * titles (spaces), booking type labels and country codes (no digits), dates
 * and the `checkout|order` pair itself are all refused.
 */
export function looksLikeMerchantOrderId(value: string): boolean {
  const token = value.trim();
  if (token.length < 4 || token.length > 64) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(token)) return false;
  if (!/\d/.test(token)) return false;
  return !/^\d{4}-\d{2}-\d{2}/.test(token);
}

/**
 * Programmes that report one conversion per order LINE under one adv_sub2
 * order number (#3093, read-only production checks 27 Oct 2026): every
 * multi-conversion order belongs to one member and no order repeats a
 * product. Listed by Involve merchant id, so a same-named shop elsewhere is
 * never matched; a new programme id falls back to the whole-order claim,
 * whose siblings park and raise the daily ops email.
 *
 * Add an id only after the same read-only check passes for it. The scoped
 * claim backfill (`migrate:merchant-order-claims --line-item-programmes`)
 * reads this same set (#4952).
 */
export const LINE_ITEM_MERCHANT_IDS: ReadonlySet<number> = new Set([
  103606, // Lotus's TH - CPS
  103889, // Shein SEA - CPS
  103962, // Big C (TH) - CPS
]);

function isLineItemMerchant(merchantId: unknown): boolean {
  const id = Number(merchantId);
  return Number.isSafeInteger(id) && LINE_ITEM_MERCHANT_IDS.has(id);
}

function matchesTripOfferName(lowerName: string): boolean {
  const tokens = lowerName.split(/[\s()[\],]+/).filter(Boolean);
  return tokens.some((token) => {
    if (token === 'trip.com') return true;
    if (token.includes('://')) {
      try {
        const host = new URL(token).hostname.toLowerCase();
        return host === 'trip.com' || host.endsWith('.trip.com');
      } catch {
        return false;
      }
    }
    return false;
  });
}

function offerNetwork(offerName: unknown): 'shopee' | 'trip' | 'other' {
  const name = normalizeToken(offerName).toLowerCase();
  if (name.includes('shopee')) return 'shopee';
  if (matchesTripOfferName(name)) return 'trip';
  return 'other';
}

/** A quest reward row: it reuses the adv_sub fields for labels and names no order. */
export function isSyntheticReward(
  conversion: Record<string, unknown>,
): boolean {
  return (
    conversion.quest_synthetic_reward === true ||
    (typeof conversion.reward_idempotency_key === 'string' &&
      conversion.reward_idempotency_key.trim() !== '') ||
    (typeof conversion.quest_payout_key === 'string' &&
      conversion.quest_payout_key.trim() !== '') ||
    conversion.offer_name === 'reward_conversion_quest'
  );
}

/** The provider conversion id, read exactly as the canonical address reads it. */
function lineItemKeyOf(conversion: Record<string, unknown>): string | null {
  const raw = conversion.provider_conversion_id ?? conversion.conversion_id;
  if (raw === undefined || raw === null) return null;
  const key = String(raw).trim();
  return key || null;
}

/**
 * The line key for a line-item programme: its product (adv_sub3) when the
 * partner sends one, otherwise the conversion's own id. Prefixed so a
 * product id can never equal a conversion id. Null when neither is known.
 */
function lineItemProgrammeKey(
  conversion: Record<string, unknown>,
): string | null {
  const raw = conversion.adv_sub3;
  const product =
    typeof raw === 'number' && Number.isFinite(raw)
      ? String(raw)
      : normalizeToken(raw);
  if (product) return `product:${product}`;
  const conversionKey = lineItemKeyOf(conversion);
  return conversionKey ? `conversion:${conversionKey}` : null;
}

/** Shopee TH: adv_sub1 is `checkout_id | order_id`; adv_sub2 is the product. */
function shopeeOrderId(conversion: Record<string, unknown>): string | null {
  const parts = normalizeToken(conversion.adv_sub1)
    .split('|')
    .map((part) => part.trim());
  // Anything but exactly one pipe is a format we have not seen: do not guess.
  if (parts.length !== 2) return null;
  return looksLikeMerchantOrderId(parts[1]) ? parts[1] : null;
}

/** Trip.com: the first adv_sub field that holds a booking id, never a label. */
function tripBookingId(conversion: Record<string, unknown>): string | null {
  for (const field of MERCHANT_ORDER_ADV_SUB_FIELDS) {
    const candidate = normalizeToken(conversion[field]);
    if (TRIP_BOOKING_TYPE_LABELS.has(candidate.toLowerCase())) continue;
    if (looksLikeMerchantOrderId(candidate)) return candidate;
  }
  return null;
}

/**
 * The real merchant order behind a conversion, per network (#3093).
 *
 * - Shopee: the order id from adv_sub1, plus the conversion's own id as the
 *   line key. A Shopee row without that pair (a manual entry, another Shopee
 *   programme) falls back to the adv_sub2 rule below.
 * - Trip.com: the booking id from the adv_sub fields; adv_sub2 is the type.
 * - Lotus's TH (103606), Shein SEA (103889) and Big C (TH) (103962), matched by
 *   Involve merchant id: adv_sub2 is the order id, and the line key is the
 *   product (adv_sub3), or the conversion's own id when no product is sent
 *   (#3093). A partner line also looks for a manual admin row of its order.
 * - Every other programme: adv_sub2, as before, when it reads as an order
 *   number.
 *
 * Null means no real order number is known. Callers skip the fence rather
 * than claim a product name or booking type, which is what parked 715 Shopee
 * approvals and 7 Trip.com bookings on Pending.
 */
export function resolveMerchantOrderIdentity(
  conversion: Record<string, unknown>,
): MerchantOrderIdentity | null {
  const merchantId = Number(conversion.merchant_id);
  if (!Number.isSafeInteger(merchantId) || merchantId <= 0) return null;
  const reading = readMerchantOrder(conversion);
  return reading ? { merchantId, ...reading } : null;
}

/**
 * Which order a conversion names, read per network (#3093), without the
 * merchant check of {@link resolveMerchantOrderIdentity}. #3114 keys a
 * compensation on the order number alone, so a row whose merchant id is missing
 * or 0 (an Involve offer that is not in the catalogue) still counts for the
 * order it names. Every other caller uses the gated reader.
 */
export function readMerchantOrder(
  conversion: Record<string, unknown>,
): Omit<MerchantOrderIdentity, 'merchantId'> | null {
  if (isSyntheticReward(conversion)) return null;

  const network = offerNetwork(conversion.offer_name);
  if (network === 'shopee') {
    const orderId = shopeeOrderId(conversion);
    const lineItemKey = lineItemKeyOf(conversion);
    if (orderId && lineItemKey) {
      return {
        normalizedOrderId: orderId,
        lineItemKey,
        strategy: 'shopee_adv_sub1',
      };
    }
  }
  if (network === 'trip') {
    const bookingId = tripBookingId(conversion);
    return bookingId
      ? {
          normalizedOrderId: bookingId,
          lineItemKey: null,
          strategy: 'trip_booking',
        }
      : null;
  }

  if (isLineItemMerchant(conversion.merchant_id)) {
    const orderId = normalizeToken(conversion.adv_sub2);
    const lineItemKey = lineItemProgrammeKey(conversion);
    if (looksLikeMerchantOrderId(orderId) && lineItemKey) {
      return {
        normalizedOrderId: orderId,
        lineItemKey,
        strategy: 'adv_sub2_line',
      };
    }
  }

  const advSub2 = normalizeToken(conversion.adv_sub2);
  if (!looksLikeMerchantOrderId(advSub2)) return null;
  return {
    normalizedOrderId: advSub2,
    lineItemKey: null,
    strategy: 'adv_sub2',
  };
}

/**
 * Filter for conversion rows written before the claim collection existed that
 * already hold this merchant order. Null for Shopee lines: siblings share the
 * order id and must not block each other. A line of Lotus's TH (103606), Shein
 * SEA (103889) or Big C (TH) (103962) looks instead for a manual admin row of
 * the same order (#3093), so a partner line of an order an admin entered by
 * hand is refused.
 */
export function merchantOrderExistingOwnerFilter(
  identity: MerchantOrderIdentity,
): Record<string, unknown> | null {
  if (identity.strategy === 'adv_sub2_line') {
    // A line claim never meets a manual entry's whole-order claim, so look
    // for the manual row itself: a partner line of an order an admin already
    // recorded by hand is a conflict, never a second payment.
    return {
      merchant_id: identity.merchantId,
      adv_sub2: identity.normalizedOrderId,
      provider_conversion_id: { $regex: '^admin-order:' },
    };
  }
  if (identity.lineItemKey !== null) return null;
  if (identity.strategy === 'trip_booking') {
    return {
      merchant_id: identity.merchantId,
      $or: MERCHANT_ORDER_ADV_SUB_FIELDS.map((field) => ({
        [field]: identity.normalizedOrderId,
      })),
    };
  }
  return {
    merchant_id: identity.merchantId,
    adv_sub2: identity.normalizedOrderId,
  };
}

/**
 * Derive a provider-independent merchant-order fence.
 *
 * Synthetic rewards reuse the adv_sub fields for human labels, so they never
 * enter this namespace. The raw order is already stored on the conversion;
 * hashing keeps it out of duplicate-key diagnostics and collection indexes.
 *
 * A whole-order claim keeps the original `v1` digest byte for byte, so every
 * claim written before #3093 still fences the same order (and a manual entry
 * and a partner record of one booking meet on one claim). A Shopee line claim
 * lives in `v2`, keyed by order and line, so it can never collide with a `v1`
 * claim made from a product name.
 */
export function merchantOrderClaim(
  conversion: Record<string, unknown>,
  address: CanonicalConversionAddress = canonicalConversionAddress(conversion),
): MerchantOrderClaim | null {
  const identity = resolveMerchantOrderIdentity(conversion);
  if (!identity) return null;

  const { merchantId, normalizedOrderId, lineItemKey } = identity;
  const claimId =
    lineItemKey === null
      ? `merchant-order:v1:${createHash('sha256')
          .update(`v1\0${merchantId}\0${normalizedOrderId}`)
          .digest('hex')}`
      : `merchant-order:v2:${createHash('sha256')
          .update(`v2\0${merchantId}\0${normalizedOrderId}\0${lineItemKey}`)
          .digest('hex')}`;
  return {
    ...identity,
    claimId,
    canonicalIdentity: canonicalConversionIdentity(address),
  };
}
