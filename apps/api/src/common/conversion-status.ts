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
 * Mongo predicate matching every stored spelling of approved — the server-side
 * mirror of `canonicalConversionStatus`.
 *
 * These two MUST recognise the same set. `canonicalConversionStatus` does
 * `.trim().toLowerCase()`, so the JS read paths (`listCheckWithdrawNew`, the
 * mobile wallet mapper) report `'Paid'` and `'  PAID  '` alike as approved
 * cashback. Any variant this predicate fails to match is money the wallet
 * displays but `POST /withdraw/check` withholds — and, because the backfill
 * derives its scope from this same function, a variant missed here is also a
 * row the migration silently strands while reporting `residual_non_canonical: 0`.
 *
 * Hence `\s*` on both ends (mirrors `.trim()`) and the `i` flag (mirrors
 * `.toLowerCase()`), still anchored so it never substring-matches a longer
 * status like `'unapproved'` or `'prepaid'`.
 *
 * Known limit: Mongo evaluates this with PCRE, whose `\s` is ASCII-only, while
 * JS `.trim()` also strips Unicode spaces (e.g. U+00A0). A row padded with
 * exotic whitespace would still diverge. Nothing writes such values — ingest
 * lowercases and trims — so this is a theoretical residue, not a live gap; the
 * contract phase removes it entirely by making every row exactly `'approved'`.
 *
 * Returns a fresh object per call: Mongoose mutates filter objects in place.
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
      (spelling) => new RegExp(`^\\s*${spelling}\\s*$`, 'i'),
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
