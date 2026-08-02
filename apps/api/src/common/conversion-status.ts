/**
 * The single canonical approved state for an affiliate conversion.
 *
 * Involve Asia reports a settled commission as `paid`; AccessTrade uses `paid`
 * and `success`; Optimise uses `paid` and `validated`. All of them mean the
 * same thing to GoGoCash — the merchant confirmed the sale and the payout is
 * earned — so the platform stores exactly one value for it.
 */
export const CANONICAL_APPROVED_CONVERSION_STATUS = 'approved';

/**
 * The one `paid -> approved` rule. Input must ALREADY be trimmed + lowercased;
 * this deliberately does no shaping of its own so each caller keeps ownership
 * of its own defaulting (which differs, and load-bearingly so — see
 * `canonicalConversionStatus` below).
 */
export function foldPaidToApproved(normalized: string): string {
  return normalized === 'paid'
    ? CANONICAL_APPROVED_CONVERSION_STATUS
    : normalized;
}

/**
 * Every spelling of the approved state that may appear in ALREADY-STORED rows.
 *
 * Ingest has folded `paid -> approved` since the normalizers landed, so new
 * rows only ever use `approved` — but rows written before that still carry
 * `paid`, and a money-path predicate that matches only `approved` silently
 * hides them (the member is never paid for a conversion they earned).
 *
 * Use this in Mongo `$in` predicates that run BEFORE any stage could rewrite
 * the field. Once the backfill migration reports a zero residual count, this
 * collapses to `['approved']` and every call site contracts with it.
 *
 * TODO(paid-unify): drop 'paid' after conversion-paid-status.migration reports
 * `residual_non_canonical: 0` on production.
 */
export const STORED_APPROVED_CONVERSION_STATUSES = [
  'approved',
  'paid',
] as const;

/**
 * Mongo predicate matching every stored spelling of approved, CASE-INSENSITIVELY.
 *
 * Case matters here: the read paths that canonicalise in JS (`listCheckWithdrawNew`,
 * the mobile wallet mapper) lowercase before comparing, so a row stored as `'Paid'`
 * is reported to the member as approved cashback. A case-SENSITIVE `$in` would
 * exclude that same row from the withdrawable-balance gate — the wallet would show
 * money the member cannot draw. The backfill migration also matches `/^paid$/i`,
 * so the expand phase has to accept the same variants it promises to fix.
 *
 * Returns a fresh object per call: Mongoose mutates filter objects in place.
 *
 * Anchored (`^…$`) so this never substring-matches a longer status.
 *
 * TODO(paid-unify): collapse to an exact `'approved'` match once the backfill
 * migration reports `residual_non_canonical: 0`. The migration derives its own
 * scope from THIS matcher, so widening it here automatically widens the
 * backfill — they cannot drift apart.
 */
export function approvedConversionStatusMongoMatch(): {
  $in: RegExp[];
} {
  return {
    $in: STORED_APPROVED_CONVERSION_STATUSES.map(
      (spelling) => new RegExp(`^${spelling}$`, 'i'),
    ),
  };
}

/**
 * Read-path canonicaliser for a status already stored in Mongo.
 *
 * Unlike the write-path normalizers (`normalizeConversionStatus` in
 * involve-postback.mapper.ts and `status()` in conversion-lifecycle.service.ts)
 * this does NOT default a missing status to `pending`. A read must never invent
 * a status: defaulting here would silently move status-less legacy rows into
 * the pending-cashback bucket and misreport a member's balance. Absent stays
 * absent (`''`) so the caller can classify it as unknown.
 */
export function canonicalConversionStatus(value: unknown): string {
  return foldPaidToApproved(
    String(value ?? '')
      .trim()
      .toLowerCase(),
  );
}
