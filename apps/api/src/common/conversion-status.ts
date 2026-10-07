/**
 * Partner-approved (not yet paid) network spelling.
 *
 * #3107: Involve `paid` is Confirmed / withdrawable and must stay distinct
 * from `approved`. `foldPaidToApproved` is retained only for call sites that
 * have not yet migrated; new write/read money paths must preserve `paid`.
 */
export const CANONICAL_APPROVED_CONVERSION_STATUS = 'approved';

/**
 * @deprecated #3107 — do not fold Involve `paid` into `approved`. Preserved
 * for non-money call sites mid-migration; write-path normalizers and
 * `canonicalConversionStatus` no longer call this.
 *
 * Input must ALREADY be trimmed + lowercased.
 */
export function foldPaidToApproved(normalized: string): string {
  return normalized === 'paid'
    ? CANONICAL_APPROVED_CONVERSION_STATUS
    : normalized;
}

/**
 * Spellings that mean "partner approved the sale" for non-withdrawable reads
 * (quest ranks, profile aggregates, Top Brands). Withdrawable balance uses
 * {@link confirmedConversionStatusMongoMatch} in member-conversion-status.ts
 * instead — #3107 Confirmed = partner paid only.
 *
 * `paid` stays in this set so a Confirmed row still counts toward quest /
 * lifetime purchase stats.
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
  return { $in: [...STORED_APPROVED_CONVERSION_STATUSES] };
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
 *
 * #3107: `paid` is preserved (not folded to `approved`). Member-facing lists
 * should prefer {@link mapMemberConversionStatusForRow}.
 */
export function canonicalConversionStatus(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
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
 * `paid` is releasable after #3107: ingest preserves Involve `paid`, so a
 * quarantined partner-paid hold must restore to `paid` (Confirmed), not invent
 * `approved`.
 */
export const RELEASABLE_QUARANTINE_ORIGINAL_STATUSES = [
  'approved',
  'paid',
  'pending',
] as const;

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
