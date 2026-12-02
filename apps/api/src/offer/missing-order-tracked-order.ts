/**
 * #3094 — is this missing-order claim for an order we already tracked?
 *
 * Shared by the customer claim guard (`OfferService.saveMissingOrder`) and the
 * admin claim detail and Submit guard (`MissingOrdersService`), so the two
 * cannot drift.
 *
 * Which value on a conversion IS the shop's order is decided by one reader
 * only: `resolveMerchantOrderIdentity` (#3093), the per-network reading the
 * merchant-order fence uses. Shopee's order is the second part of `adv_sub1`
 * (`checkout_id | order_id`), Trip.com's is its booking id, and every other
 * shop's is `adv_sub2`. A checkout id, a sibling order of the same checkout, a
 * product name or a booking type therefore never counts as the order, and
 * synthetic quest rewards never count at all.
 *
 * The Mongo filter below only narrows the read. It selects the member's rows
 * where some adv_sub field holds the typed text as the whole value or as one
 * whole `|`-separated part, which covers every value the reader can return.
 * The reader then decides, row by row.
 *
 * Privacy: every Mongo filter built here is scoped to one member's `user_id`.
 * Nothing here ever looks across accounts.
 */
import type { Types } from 'mongoose';
import type { MissingOrderTrackedStatus } from '@gogocash/contracts';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  MERCHANT_ORDER_ADV_SUB_FIELDS,
  looksLikeMerchantOrderId,
  resolveMerchantOrderIdentity,
  type MerchantOrderIdentity,
} from 'src/quest-task-engine/merchant-order-claim';

/**
 * Every conversion field `resolveMerchantOrderIdentity` reads, plus what the
 * callers report. Dropping one would make the reader skip a real order.
 */
export const TRACKED_ORDER_PROJECTION = [
  'merchant_id',
  'offer_name',
  ...MERCHANT_ORDER_ADV_SUB_FIELDS,
  'conversion_id',
  'provider_conversion_id',
  'quest_synthetic_reward',
  'reward_idempotency_key',
  'quest_payout_key',
  'conversion_status',
  'datetime_conversion',
].join(' ');

/**
 * Rows the narrowing read may return. One order is a handful of order lines;
 * the identity then keeps only the rows that really are this order.
 */
export const MISSING_ORDER_TRACKED_LOOKUP_LIMIT = 20;

type CaseInsensitiveRegex = { $regex: string; $options: 'i' };

export type TrackedOrderFilter = {
  user_id: Types.ObjectId;
  $or: Record<string, CaseInsensitiveRegex>[];
};

/**
 * The claim's order number as compared: NFKC-folded (full-width characters
 * from a phone keyboard), trimmed, upper case. Null unless it passes the
 * reader's own order-number rule (`looksLikeMerchantOrderId`): no conversion
 * can carry anything else as its order. That rule's character set also keeps
 * control characters out of the regex below (Mongo refuses an embedded NUL,
 * which would surface as a 500). On null the claim goes through as before.
 */
export function normalizeClaimOrderNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKC').trim();
  return looksLikeMerchantOrderId(normalized) ? normalized.toUpperCase() : null;
}

/**
 * The member's own conversions that may carry the order number. `user_id`
 * comes first so Mongo seeks on the `user_id_1` index and the regexes only
 * filter that member's rows. A narrowing step only: pass each row to
 * `trackedOrderIdentity` before treating it as the order.
 */
export function trackedOrderFilter(
  userObjectId: Types.ObjectId,
  orderNumber: string,
): TrackedOrderFilter {
  const pattern: CaseInsensitiveRegex = {
    $regex: `(^|\\|)\\s*${escapeRegexLiteral(orderNumber)}\\s*(\\||$)`,
    $options: 'i',
  };
  return {
    user_id: userObjectId,
    $or: MERCHANT_ORDER_ADV_SUB_FIELDS.map((field) => ({ [field]: pattern })),
  };
}

/**
 * The reader's identity for the conversion when its order is this order
 * number, otherwise null. Case-blind: members type order numbers by hand.
 */
export function trackedOrderIdentity(
  conversion: Record<string, unknown>,
  orderNumber: string,
): MerchantOrderIdentity | null {
  const identity = resolveMerchantOrderIdentity(conversion);
  return identity &&
    identity.normalizedOrderId.toUpperCase() === orderNumber.toUpperCase()
    ? identity
    : null;
}

/**
 * The member's own open claims for the order number, under any programme of
 * any shop. Claims keep the typed order number (`order_id`, legacy
 * `orderId`), so the whole value is compared, case-blind. Same shape as the
 * member's own claim-list search.
 */
export function claimedOrderFilter(
  userObjectId: Types.ObjectId,
  orderNumber: string,
): {
  user_id: Types.ObjectId;
  status: { $ne: 'rejected' };
  $or: Record<string, CaseInsensitiveRegex>[];
} {
  const pattern: CaseInsensitiveRegex = {
    $regex: `^\\s*${escapeRegexLiteral(orderNumber)}\\s*$`,
    $options: 'i',
  };
  return {
    user_id: userObjectId,
    status: { $ne: 'rejected' },
    $or: [{ order_id: pattern }, { orderId: pattern }],
  };
}

/** The lifecycle's rejected states (conversion-lifecycle.service.ts). */
const REJECTED_CONVERSION_STATUSES = new Set([
  'rejected',
  'reversed',
  'cancelled',
  'declined',
]);

/**
 * One conversion's status in the closed set the member is told. Anything
 * neither approved nor rejected (pending, a quarantined row, a blank status)
 * reads as pending: the shop has not given its final answer.
 */
export function trackedOrderStatus(raw: unknown): MissingOrderTrackedStatus {
  const status = canonicalConversionStatus(raw);
  if (status === 'approved') return 'approved';
  if (REJECTED_CONVERSION_STATUSES.has(status)) return 'rejected';
  return 'pending';
}

/**
 * One order can arrive as several conversions, one per order line. Approved
 * when any line is approved, pending while any line is still open, otherwise
 * rejected.
 */
export function combinedTrackedOrderStatus(
  rawStatuses: readonly unknown[],
): MissingOrderTrackedStatus {
  const statuses = rawStatuses.map(trackedOrderStatus);
  if (statuses.includes('approved')) return 'approved';
  if (statuses.includes('pending') || statuses.length === 0) return 'pending';
  return 'rejected';
}
