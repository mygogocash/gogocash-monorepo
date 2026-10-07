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
import { Types } from 'mongoose';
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
const MIN_TRACKED_ORDER_NUMBER_LENGTH = 6;
/** Bounds the regex built from member input; real order numbers are far shorter. */
const MAX_TRACKED_ORDER_NUMBER_LENGTH = 64;

/**
 * Order numbers one regex carries when many are looked up at once (admin
 * partner stats). At most 64 characters each, so a pattern stays a few KB.
 */
const TRACKED_ORDER_NUMBERS_PER_PATTERN = 50;

export type TrackedOrderField = (typeof TRACKED_ORDER_FIELDS)[number];

export type TrackedOrderConversionFields = Partial<
  Record<TrackedOrderField, unknown>
>;

type CaseInsensitiveRegex = { $regex: string; $options: 'i' };

export type TrackedOrderFilter = {
  user_id: Types.ObjectId;
  $or: Record<string, CaseInsensitiveRegex>[];
};

/**
 * C0 controls, DEL and the C1 range: never part of an order number. A
 * code-point scan rather than a character class, which trips
 * `no-control-regex` (same reading as `point/admin-point-grant.ts`).
 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * The claim's order number as compared: trimmed, NFKC-folded (full-width
 * characters from a phone keyboard), upper case. Null when it is too short or
 * too long to look up safely, or carries a control character inside (Mongo
 * refuses a regex with an embedded NUL, which would surface as a 500); the
 * claim then goes through as before.
 */
export function normalizeClaimOrderNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKC').trim().toUpperCase();
  if (
    normalized.length < MIN_TRACKED_ORDER_NUMBER_LENGTH ||
    normalized.length > MAX_TRACKED_ORDER_NUMBER_LENGTH ||
    hasControlCharacter(normalized)
  ) {
    return null;
  }
  return normalized;
}

function fieldOrderNumbers(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split('|')
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
}

/** Every whole order-number part a conversion carries, upper case. */
export function conversionOrderNumbers(
  conversion: TrackedOrderConversionFields,
): string[] {
  const parts = new Set<string>();
  for (const field of TRACKED_ORDER_FIELDS) {
    for (const part of fieldOrderNumbers(conversion[field])) parts.add(part);
  }
  return [...parts];
}

/**
 * The first adv_sub field that carries the order number as a whole part. For
 * logs: which field a partner keeps the order in, never the order itself.
 */
export function matchedOrderField(
  conversion: TrackedOrderConversionFields,
  orderNumber: string,
): TrackedOrderField | null {
  const wanted = orderNumber.trim().toUpperCase();
  if (!wanted) return null;
  return (
    TRACKED_ORDER_FIELDS.find((field) =>
      fieldOrderNumbers(conversion[field]).includes(wanted),
    ) ?? null
  );
}

export function conversionCarriesOrderNumber(
  conversion: TrackedOrderConversionFields,
  orderNumber: string,
): boolean {
  const wanted = orderNumber.trim().toUpperCase();
  return wanted !== '' && conversionOrderNumbers(conversion).includes(wanted);
}

/** Matches any of the order numbers as a whole `|`-separated part of a field. */
function wholePartRegex(orderNumbers: readonly string[]): CaseInsensitiveRegex {
  const alternatives = orderNumbers.map(escapeRegexLiteral).join('|');
  return {
    $regex: `(^|\\|)\\s*(?:${alternatives})\\s*(\\||$)`,
    $options: 'i',
  };
}

/**
 * The member's own conversions carrying the order number (or any of several).
 * `user_id` comes first so Mongo seeks on the `user_id_1` index and the
 * regexes only filter that member's rows.
 */
export function trackedOrderFilter(
  userObjectId: Types.ObjectId,
  orderNumbers: string | readonly string[],
): TrackedOrderFilter {
  const pattern = wholePartRegex(
    typeof orderNumbers === 'string' ? [orderNumbers] : orderNumbers,
  );
  return {
    user_id: userObjectId,
    $or: TRACKED_ORDER_FIELDS.map((field) => ({ [field]: pattern })),
  };
}

/**
 * Filters for many members' claims at once (admin partner stats): one
 * `trackedOrderFilter` per member and per chunk of that member's order
 * numbers. Each filter is scoped to a single `user_id`, so OR-ing them still
 * never reads one member's conversion for another member's claim. Keys are
 * 24-hex member ids; anything else is skipped.
 */
export function trackedOrderFilters(
  orderNumbersByUser: ReadonlyMap<string, Iterable<string>>,
): TrackedOrderFilter[] {
  const filters: TrackedOrderFilter[] = [];
  for (const [userId, orderNumbers] of orderNumbersByUser) {
    if (!OBJECT_ID_HEX.test(userId)) continue;
    const userObjectId = new Types.ObjectId(userId);
    const numbers = [...orderNumbers];
    for (
      let start = 0;
      start < numbers.length;
      start += TRACKED_ORDER_NUMBERS_PER_PATTERN
    ) {
      filters.push(
        trackedOrderFilter(
          userObjectId,
          numbers.slice(start, start + TRACKED_ORDER_NUMBERS_PER_PATTERN),
        ),
      );
    }
  }
  return filters;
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
 * neither partner-settled nor rejected (pending, a quarantined row, a blank
 * status) reads as pending: the shop has not given its final answer.
 *
 * #3107: Involve `paid` (Confirmed) stays distinct on storage, but for this
 * closed set it still means the shop settled the sale — map to `approved`.
 */
export function trackedOrderStatus(raw: unknown): MissingOrderTrackedStatus {
  const status = canonicalConversionStatus(raw);
  if (status === 'approved' || status === 'paid') return 'approved';
  if (REJECTED_CONVERSION_STATUSES.has(status)) return 'rejected';
  return 'pending';
}

/**
 * One order can arrive as several conversions, one per item. Approved when any
 * item is partner-settled (approved or paid), pending while any item is still
 * open, otherwise rejected.
 */
export function combinedTrackedOrderStatus(
  rawStatuses: readonly unknown[],
): MissingOrderTrackedStatus {
  const statuses = rawStatuses.map(trackedOrderStatus);
  if (statuses.includes('approved')) return 'approved';
  if (statuses.includes('pending') || statuses.length === 0) return 'pending';
  return 'rejected';
}
