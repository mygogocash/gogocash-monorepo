import mongoose from 'mongoose';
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
const STORED_APPROVED_CONVERSION_STATUSES = ['approved', 'paid'] as const;

/**
 * Mongo predicate for the approved state on READ paths. Exact values, so it
 * stays INDEXABLE.
 *
 * `conversion_status` is indexed on its own and as `{user_id, conversion_status}`.
 * MongoDB cannot use an index for a case-insensitive regex, and a leading
 * `\s*` removes any literal prefix, so a tolerant pattern turns every global
 * read — the 90-day profile aggregation, Top Brands ranking, the purchase-point
 * scans — into a scan and breaks the 100 ms p95 read budget.
 *
 * So tolerance for padded/mixed-case values is NOT paid for on every query. It
 * belongs to the backfill, which exists to find and normalise anomalies:
 * `anomalousApprovedConversionStatusMongoMatch()` below. Ingest lowercases and
 * trims, so only a manual write could produce such a row; run the migration's
 * dry run to confirm the count is zero before relying on that.
 *
 * Returns a fresh object per call: Mongoose mutates filter objects in place.
 *
 * TODO(paid-unify): collapse to an exact `'approved'` match once the backfill
 * reports `residual_non_canonical: 0`.
 */
export function approvedConversionStatusMongoMatch(): {
  $in: string[];
} {
  return mongoose.trusted({ $in: [...STORED_APPROVED_CONVERSION_STATUSES] });
}

/**
 * Tolerant variant for USER-SCOPED queries only.
 *
 * The harm from an exact match is specific: `listCheckWithdrawNew` and the
 * mobile wallet mapper canonicalise in JS (trim + lowercase), so a row stored
 * as `'Paid'` or `'  PAID  '` is DISPLAYED to the member as settled cashback.
 * If the withdrawal gate matched exactly, that money would be visible and not
 * withdrawable until an operator finishes the sweep and backfill.
 *
 * That divergence is worth paying for — but only where the index still does the
 * work. These predicates are always combined with a `user_id` equality (or the
 * exact `aff_sub1`), which is the prefix of `{user_id, conversion_status}`, so
 * Mongo seeks on the user and the regex only filters that member's own handful
 * of rows.
 *
 * Do NOT use this on unscoped queries. Without a selective prefix a
 * case-insensitive regex cannot seek at all, which is what turned the 90-day
 * profile aggregation and Top Brands ranking into collection scans. Those keep
 * `approvedConversionStatusMongoMatch()`; an anomalous row missing from a
 * ranking or a nightly analytics roll-up is not money a member can see but
 * cannot draw.
 */
export function approvedConversionStatusMongoMatchUserScoped(): {
  $in: RegExp[];
} {
  return anomalousApprovedConversionStatusMongoMatch();
}

/**
 * Whitespace- and case-tolerant variant, mirroring `canonicalConversionStatus`.
 *
 * ONLY for the backfill migration, which must find every anomalous row exactly
 * because the read paths above deliberately do not. Not for query paths: it is
 * not indexable (see above), and the migration runs once, offline, over a
 * bounded set.
 *
 * Anchored so it never substring-matches `'unapproved'` or `'prepaid'`.
 */
export function anomalousApprovedConversionStatusMongoMatch(): {
  $in: RegExp[];
} {
  return mongoose.trusted({
    $in: STORED_APPROVED_CONVERSION_STATUSES.map(
      (spelling) => new RegExp(`^\\s*${spelling}\\s*$`, 'i'),
    ),
  });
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

/**
 * Stored statuses that are final: the partner settled the sale (`approved`,
 * legacy `paid`) or turned it down (`rejected`, `reversed`, `cancelled`,
 * `declined`). Anything else (`pending`, `processing`, a `quarantined` hold,
 * a blank status) is still open and reads as Pending to the member.
 */
const FINAL_CONVERSION_STATUSES: ReadonlySet<string> = new Set([
  'approved',
  'paid',
  'rejected',
  'reversed',
  'cancelled',
  'declined',
]);

function trimmedLowerStatus(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isFinalConversionStatus(value: unknown): boolean {
  return FINAL_CONVERSION_STATUSES.has(trimmedLowerStatus(value));
}

/**
 * The partner statuses that turn a sale down: the same four the lifecycle treats
 * as rejected (`REJECTED_STATUSES` in conversion-lifecycle.service.ts). A
 * rejection that lands on a released order is judged with this set (#3108).
 */
const REJECTED_CONVERSION_STATUSES: ReadonlySet<string> = new Set([
  'rejected',
  'reversed',
  'cancelled',
  'declined',
]);

export function isRejectedConversionStatus(value: unknown): boolean {
  return REJECTED_CONVERSION_STATUSES.has(trimmedLowerStatus(value));
}

/**
 * #3107 — statuses only move forward (owner rule, 2 Oct 2026). A partner
 * notice or re-read may create a conversion or keep it open, but may never
 * move a final row back to an open status. The Involve re-read (#3098) and
 * the conversion lifecycle both apply this one rule.
 *
 * `incoming` is the status about to be written; a missing one reads as
 * `pending`, as the write-path normalizers default it. A final-to-final move
 * (`approved -> rejected`, `rejected -> approved`) is not judged here.
 */
export function movesFinalConversionStatusBackwards(
  stored: unknown,
  incoming: unknown,
): boolean {
  if (!isFinalConversionStatus(stored)) return false;
  return !FINAL_CONVERSION_STATUSES.has(
    trimmedLowerStatus(incoming) || 'pending',
  );
}

/**
 * Statuses a reviewed `unmatched_attribution` quarantine may be restored TO
 * (#1874).
 *
 * Allowlist, deliberately: the lifecycle treats `rejected`, `reversed`,
 * `cancelled` and `declined` as rejected states, and 4 leftover rows were
 * network-rejected BEFORE the attribution guard quarantined them. A denylist
 * would let any status nobody enumerated through into a payable state.
 *
 * Legacy `paid` is the partner's own word for approved, and it is on the
 * list (#3095, owner rule "GGC gets paid = member gets paid", 12 Nov 2026).
 * Ingest folds `paid -> approved` before quarantine today, but live data held
 * 97 rows whose stored original is `paid` (held before that fold). Without it
 * the Held screen refused them as `original_status_not_releasable`, and the
 * member read them as On hold. A release restores the stored `paid`, which
 * every approved read already matches (STORED_APPROVED_CONVERSION_STATUSES).
 */
export const RELEASABLE_QUARANTINE_ORIGINAL_STATUSES = [
  'approved',
  'paid',
  'pending',
] as const;

/**
 * Quarantine reasons an operator may release after review (#1874, SEC-9).
 *
 * `unmatched_attribution` is a missing click record. `predates_mint` and
 * `unconfirmed_first_approval` are postback-trust holds; Optimise and
 * Accesstrade have no authoritative pull to confirm them, so review is the
 * only way out. Other reasons (`amount_out_of_range`, a forged quest-reward
 * name, activation mismatches) guard different threats and stay excluded.
 *
 * Literals rather than imports from involve/: admin mirrors this list in
 * apps/admin/src/lib/conversionStatus.ts, and a spec pins each entry to the
 * constant the ingest writes.
 */
export const RELEASABLE_QUARANTINE_REASONS = [
  'unmatched_attribution',
  'predates_mint',
  'unconfirmed_first_approval',
] as const;

export function isReleasableQuarantineReason(reason: unknown): boolean {
  return (
    typeof reason === 'string' &&
    (RELEASABLE_QUARANTINE_REASONS as readonly string[]).includes(reason)
  );
}

export type ReleasableQuarantineOriginalStatus =
  (typeof RELEASABLE_QUARANTINE_ORIGINAL_STATUSES)[number];

export function isReleasableOriginalConversionStatus(
  status: unknown,
): status is ReleasableQuarantineOriginalStatus {
  return (
    typeof status === 'string' &&
    (RELEASABLE_QUARANTINE_ORIGINAL_STATUSES as readonly string[]).includes(
      status,
    )
  );
}
