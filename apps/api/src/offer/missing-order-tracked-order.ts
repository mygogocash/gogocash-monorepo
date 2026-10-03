/**
 * #3094 — is this missing-order claim for an order we already tracked?
 *
 * One reading of "this conversion is that order", shared by the customer claim
 * guard (`OfferService.saveMissingOrder`), the admin Submit guard and claim
 * detail (`MissingOrdersService`) and the admin partner stats
 * (`missing-order-partner-outcome.ts`), so the three cannot drift.
 *
 * Partners keep the shop's order number in one of adv_sub1..5. The value is
 * either the order number itself (Involve Shopee: adv_sub2) or several parts
 * joined by `|` (#3093: Shopee TH puts `checkout_id | order_id` in adv_sub1).
 * A claim matches only a WHOLE part, never a substring, so an order number
 * inside a product name or a longer id does not count.
 *
 * Privacy: every Mongo filter built here is scoped to one member's `user_id`.
 * Nothing here ever looks across accounts.
 */
import type { Types } from 'mongoose';
import type { MissingOrderTrackedStatus } from '@gogocash/contracts';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';

export const TRACKED_ORDER_FIELDS = [
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
] as const;

/**
 * Shorter order numbers are too likely to equal some unrelated short value
 * (a quantity, a programme code), so they never block a claim.
 */
export const MIN_TRACKED_ORDER_NUMBER_LENGTH = 6;
/** Bounds the regex built from member input; real order numbers are far shorter. */
export const MAX_TRACKED_ORDER_NUMBER_LENGTH = 64;

export type TrackedOrderConversionFields = Partial<
  Record<(typeof TRACKED_ORDER_FIELDS)[number], unknown>
>;

type CaseInsensitiveRegex = { $regex: string; $options: 'i' };

/**
 * The claim's order number as compared: trimmed, NFKC-folded (full-width
 * characters from a phone keyboard), upper case. Null when it is too short or
 * too long to look up safely; the claim then goes through as before.
 */
export function normalizeClaimOrderNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKC').trim().toUpperCase();
  if (
    normalized.length < MIN_TRACKED_ORDER_NUMBER_LENGTH ||
    normalized.length > MAX_TRACKED_ORDER_NUMBER_LENGTH
  ) {
    return null;
  }
  return normalized;
}

/** Every whole order-number part a conversion carries, upper case. */
export function conversionOrderNumbers(
  conversion: TrackedOrderConversionFields,
): string[] {
  const parts = new Set<string>();
  for (const field of TRACKED_ORDER_FIELDS) {
    const value = conversion[field];
    if (typeof value !== 'string') continue;
    for (const part of value.split('|')) {
      const token = part.trim().toUpperCase();
      if (token) parts.add(token);
    }
  }
  return [...parts];
}

export function conversionCarriesOrderNumber(
  conversion: TrackedOrderConversionFields,
  orderNumber: string,
): boolean {
  const wanted = orderNumber.trim().toUpperCase();
  return wanted !== '' && conversionOrderNumbers(conversion).includes(wanted);
}

/** Matches the order number as a whole `|`-separated part of a field. */
function wholePartRegex(orderNumber: string): CaseInsensitiveRegex {
  return {
    $regex: `(^|\\|)\\s*${escapeRegexLiteral(orderNumber)}\\s*(\\||$)`,
    $options: 'i',
  };
}

/**
 * The member's own conversions carrying the order number. `user_id` comes
 * first so Mongo seeks on the `user_id_1` index and the regexes only filter
 * that member's rows.
 */
export function trackedOrderFilter(
  userObjectId: Types.ObjectId,
  orderNumber: string,
): {
  user_id: Types.ObjectId;
  $or: Record<string, CaseInsensitiveRegex>[];
} {
  const pattern = wholePartRegex(orderNumber);
  return {
    user_id: userObjectId,
    $or: TRACKED_ORDER_FIELDS.map((field) => ({ [field]: pattern })),
  };
}

/**
 * The member's own open claims for the order number, under any programme of
 * any shop. Claims keep a typed order number (`order_id`, legacy `orderId`),
 * so the whole value is compared, case-blind.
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
 * One conversion's status in the closed set the customer is told. Anything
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
 * One order can arrive as several conversions, one per item. Approved when any
 * item is approved, pending while any item is still open, otherwise rejected.
 */
export function combinedTrackedOrderStatus(
  rawStatuses: readonly unknown[],
): MissingOrderTrackedStatus {
  const statuses = rawStatuses.map(trackedOrderStatus);
  if (statuses.includes('approved')) return 'approved';
  if (statuses.includes('pending') || statuses.length === 0) return 'pending';
  return 'rejected';
}
