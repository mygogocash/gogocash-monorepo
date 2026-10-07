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

/**
 * How the merchant-order fence resolved this conversion's order identity.
 * Logged on conflict; never includes the raw order string.
 */
export type MerchantOrderIdentityStrategy =
  'shopee_adv_sub1' | 'trip_booking' | 'adv_sub2';

export type MerchantOrderIdentity = {
  merchantId: number;
  normalizedOrderId: string;
  /**
   * When set, several conversions may share one real merchant order (Shopee
   * line items). Folded into the claim digest so each item reserves its own
   * slot without blocking siblings.
   */
  lineItemKey: string | null;
  strategy: MerchantOrderIdentityStrategy;
};

export type MerchantOrderClaim = {
  claimId: string;
  canonicalIdentity: string;
  merchantId: number;
  normalizedOrderId: string;
  lineItemKey: string | null;
  strategy: MerchantOrderIdentityStrategy;
};

/** Involve Trip.com stamps booking type into adv_sub2 — never an order id. */
const TRIP_BOOKING_TYPE_LABELS = new Set([
  'flightinternate',
  'hotelinternate',
  'activity',
  'bundle',
  'flight',
  'hotel',
]);

const ADV_SUB_KEYS = [
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
] as const;

export function isConversionMerchantOrderClaimsReady(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] === 'true';
}

function normalizeToken(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim() : '';
}

/**
 * Heuristic: merchant/affiliate order codes (Shopee/Lazada/Trip booking ids).
 * Rejects product titles, ISO dates, country codes, and Trip booking types.
 */
export function looksLikeMerchantOrderId(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 4 || trimmed.length > 64) return false;
  if (/\s/.test(trimmed)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
  if (/^user_id:/i.test(trimmed)) return false;
  if (/^[A-Z]{2}$/i.test(trimmed)) return false;
  if (TRIP_BOOKING_TYPE_LABELS.has(trimmed.toLowerCase())) return false;
  if (/^order[_-]?[\w-]+$/i.test(trimmed)) return true;
  return /^[A-Za-z0-9._/-]+$/.test(trimmed) && /\d/.test(trimmed);
}

function offerNetwork(offerName: unknown): 'shopee' | 'trip' | 'default' {
  const name = normalizeToken(offerName).toLowerCase();
  if (!name) return 'default';
  if (name.includes('shopee')) return 'shopee';
  if (name.includes('trip.com') || name.includes('trip com')) return 'trip';
  return 'default';
}

function isSyntheticReward(conversion: Record<string, unknown>): boolean {
  return (
    conversion.quest_synthetic_reward === true ||
    (typeof conversion.reward_idempotency_key === 'string' &&
      conversion.reward_idempotency_key.trim() !== '') ||
    (typeof conversion.quest_payout_key === 'string' &&
      conversion.quest_payout_key.trim() !== '') ||
    conversion.offer_name === 'reward_conversion_quest'
  );
}

function lineItemKeyFrom(conversion: Record<string, unknown>): string | null {
  const providerId = normalizeToken(conversion.provider_conversion_id);
  if (providerId) return providerId;
  if (
    conversion.conversion_id !== undefined &&
    conversion.conversion_id !== null
  ) {
    const raw = String(conversion.conversion_id).trim();
    return raw || null;
  }
  return null;
}

/** Shopee TH: `checkout_id | order_id` in adv_sub1 (#3093). */
function resolveShopeeOrderId(
  conversion: Record<string, unknown>,
): string | null {
  const raw = normalizeToken(conversion.adv_sub1);
  if (!raw.includes('|')) return null;
  const parts = raw
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const orderId = parts[1] ?? '';
  return looksLikeMerchantOrderId(orderId) ? orderId : null;
}

/** Trip.com: first adv_sub that looks like a booking id, never the type label. */
function resolveTripBookingId(
  conversion: Record<string, unknown>,
): string | null {
  for (const key of ADV_SUB_KEYS) {
    const candidate = normalizeToken(conversion[key]);
    if (!candidate) continue;
    if (TRIP_BOOKING_TYPE_LABELS.has(candidate.toLowerCase())) continue;
    if (looksLikeMerchantOrderId(candidate)) return candidate;
  }
  return null;
}

/**
 * Resolve the real merchant-order identity for the payout fence.
 *
 * Returns null when the network's order field is unknown or unusable — callers
 * must skip the fence rather than claim a product name or booking type.
 */
export function resolveMerchantOrderIdentity(
  conversion: Record<string, unknown>,
): MerchantOrderIdentity | null {
  if (isSyntheticReward(conversion)) return null;

  const merchantId = Number(conversion.merchant_id);
  if (!Number.isSafeInteger(merchantId) || merchantId <= 0) return null;

  const network = offerNetwork(conversion.offer_name);

  if (network === 'shopee') {
    const orderId = resolveShopeeOrderId(conversion);
    const lineItemKey = lineItemKeyFrom(conversion);
    // Line items share one order id; without a per-item key the fence would
    // still collide. Prefer skipping over a false singleton claim.
    if (!orderId || !lineItemKey) return null;
    return {
      merchantId,
      normalizedOrderId: orderId,
      lineItemKey,
      strategy: 'shopee_adv_sub1',
    };
  }

  if (network === 'trip') {
    const bookingId = resolveTripBookingId(conversion);
    if (!bookingId) return null;
    return {
      merchantId,
      normalizedOrderId: bookingId,
      lineItemKey: null,
      strategy: 'trip_booking',
    };
  }

  const advSub2 = normalizeToken(conversion.adv_sub2);
  if (!advSub2 || !looksLikeMerchantOrderId(advSub2)) return null;
  return {
    merchantId,
    normalizedOrderId: advSub2,
    lineItemKey: null,
    strategy: 'adv_sub2',
  };
}

/**
 * Mongo filter for pre-claim-collection owner rows of this merchant order.
 * Multi-item networks (Shopee) return null — siblings must not block each other.
 */
export function merchantOrderExistingOwnerFilter(
  identity: Pick<
    MerchantOrderIdentity,
    'merchantId' | 'normalizedOrderId' | 'lineItemKey' | 'strategy'
  >,
): Record<string, unknown> | null {
  if (identity.lineItemKey) return null;
  if (identity.strategy === 'trip_booking') {
    return {
      merchant_id: identity.merchantId,
      $or: ADV_SUB_KEYS.map((field) => ({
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
 * Ordinary affiliate conversions claim the real advertiser order id. Synthetic
 * rewards reuse adv_sub fields for human labels and never enter this namespace.
 * Hashing keeps the raw order out of duplicate-key diagnostics and indexes.
 */
export function merchantOrderClaim(
  conversion: Record<string, unknown>,
  address: CanonicalConversionAddress = canonicalConversionAddress(conversion),
): MerchantOrderClaim | null {
  const identity = resolveMerchantOrderIdentity(conversion);
  if (!identity) return null;

  const digest = createHash('sha256')
    .update(
      `v2\0${identity.merchantId}\0${identity.normalizedOrderId}\0${identity.lineItemKey ?? ''}`,
    )
    .digest('hex');
  return {
    claimId: `merchant-order:v2:${digest}`,
    canonicalIdentity: canonicalConversionIdentity(address),
    merchantId: identity.merchantId,
    normalizedOrderId: identity.normalizedOrderId,
    lineItemKey: identity.lineItemKey,
    strategy: identity.strategy,
  };
}
