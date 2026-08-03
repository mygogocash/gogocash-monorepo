/**
 * The single source of truth for withdrawal status vocabulary (#1351).
 *
 * Before this module the vocabulary was re-declared inline at every consumer —
 * four balance-deduction `$in` arrays in `withdraw.service.ts`, the admin
 * transition whitelist, the mycashback settled-history list, the dashboard
 * fold, two customer-app mappers — and they did not agree. The disagreements
 * were not cosmetic; each one moved money:
 *
 *   - `paid` is a LIVE terminal payout state (`markWithdrawPaid` writes it),
 *     but the wallet's "Already Withdrawn" total and the admin's
 *     "Total Withdrawn" tile both matched `=== 'approved'` exactly, so a
 *     customer who WAS paid saw 0 and support was told the payout never left.
 *   - `completed` is the spelling the schema comment documented for years. No
 *     current writer produces it, but a legacy row carrying it matched NO
 *     deduction filter, so its already-spent amount was offered back as
 *     withdrawable — while the admin dashboard simultaneously counted it as
 *     paid out.
 *
 * Everything below is exact string values, never regex: these feed Mongo
 * predicates on indexed fields (`{status, createdAt}`, `{withdraw_mode, status}`)
 * and a case-insensitive pattern would turn every money read into a collection
 * scan. Tolerance for padded/mixed-case values belongs in JS, via
 * `canonicalWithdrawStatus`, at the point of comparison.
 */

/** Requested and awaiting payout. The amount is reserved, not yet sent. */
const PENDING = 'pending' as const;

/**
 * Terminal states meaning the payout actually left GoGoCash.
 *
 * Two live spellings, deliberately not folded into one: `approved` is what the
 * bank-transfer flow writes once an operator attaches payout evidence, and
 * `paid` is what `markWithdrawPaid` writes for manual/on-chain payouts with a
 * verified tx hash. `completed` is legacy-only — kept here so historical rows
 * are read correctly, and excluded from `WITHDRAW_ADMIN_SETTABLE_STATUSES` so
 * nothing can create a new one.
 */
export const WITHDRAW_SETTLED_STATUSES = [
  'approved',
  'paid',
  'completed',
] as const;

/**
 * Statuses whose `amount_net` is already spoken for and must NOT be offered as
 * withdrawable again.
 *
 * This is the double-spend guard. A status missing here is money the ledger
 * treats as unspent even though the row says otherwise, so the customer can
 * withdraw it a second time. Settled + pending is the whole reserved set;
 * `rejected` is the only status that genuinely releases the reservation.
 */
export const WITHDRAW_RESERVED_STATUSES = [
  PENDING,
  ...WITHDRAW_SETTLED_STATUSES,
] as const;

/** Every value that may legitimately appear in a stored `withdraws.status`. */
export const WITHDRAW_KNOWN_STATUSES = [
  ...WITHDRAW_RESERVED_STATUSES,
  'rejected',
] as const;

/**
 * What an admin may set a withdrawal TO — deliberately narrower than
 * `WITHDRAW_KNOWN_STATUSES`.
 *
 * The two vocabularies were previously one list, which is why a legacy
 * `completed` row froze: the transition guard rejected any row whose CURRENT
 * status was outside the admin list, so recognising `completed` as actionable
 * would have also made it settable and let the bad spelling back in. Splitting
 * source-domain from target-domain resolves that without reopening the door.
 */
export const WITHDRAW_ADMIN_SETTABLE_STATUSES = [
  PENDING,
  'approved',
  'paid',
  'rejected',
] as const;

export type WithdrawKnownStatus = (typeof WITHDRAW_KNOWN_STATUSES)[number];
export type WithdrawAdminSettableStatus =
  (typeof WITHDRAW_ADMIN_SETTABLE_STATUSES)[number];

/**
 * Read-path canonicaliser for a status already stored in Mongo.
 *
 * Trims and lowercases only — it does NOT default a missing status to
 * `pending`. Mirrors `canonicalConversionStatus`: a read must never invent a
 * status, because defaulting would move status-less legacy rows into the
 * pending bucket and misreport a member's balance. Absent stays absent (`''`)
 * so the caller classifies it as unknown.
 */
export function canonicalWithdrawStatus(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

/** True when the payout actually left GoGoCash (approved | paid | completed). */
export function isSettledWithdrawStatus(value: unknown): boolean {
  return (WITHDRAW_SETTLED_STATUSES as readonly string[]).includes(
    canonicalWithdrawStatus(value),
  );
}

/** True when the amount is already spoken for and must not be re-offered. */
export function isReservedWithdrawStatus(value: unknown): boolean {
  return (WITHDRAW_RESERVED_STATUSES as readonly string[]).includes(
    canonicalWithdrawStatus(value),
  );
}

/** True only for the pending (requested, not yet paid) state. */
export function isPendingWithdrawStatus(value: unknown): boolean {
  return canonicalWithdrawStatus(value) === PENDING;
}

/**
 * Mongo predicate for the reserved set. Exact values so the status indexes
 * still seek. Returns a fresh object per call: Mongoose mutates filter objects
 * in place, so a shared literal would leak across queries.
 */
export function reservedWithdrawStatusMongoMatch(): { $in: string[] } {
  return { $in: [...WITHDRAW_RESERVED_STATUSES] };
}

/** Mongo predicate for the settled (money actually sent) set. */
export function settledWithdrawStatusMongoMatch(): { $in: string[] } {
  return { $in: [...WITHDRAW_SETTLED_STATUSES] };
}
