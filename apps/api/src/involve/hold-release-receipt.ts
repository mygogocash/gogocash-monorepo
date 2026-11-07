import { isReleasableQuarantineReason } from 'src/common/conversion-status';

import { QUARANTINE_STATUS } from './postback-attribution';

/**
 * Release receipt for a held conversion (#3108).
 *
 * A reviewed release (`releaseQuarantinedAttribution`) writes `hold_release` on
 * the conversion, and so does the authoritative pull when it confirms a SEC-9
 * hold. A release made before receipts existed gets its receipt once, rebuilt
 * from its own audit entry, through `backfill:hold-release-receipts`
 * (hold-release-receipt-backfill.ts, #3108 item 2). Every decision that asks
 * whether a hold was released reads that field, except `leftReviewableHold`,
 * which also accepts a releasable `flag_reason` on a row released before the
 * receipt existed (such a row has no receipt until the backfill writes one).
 *
 * WHERE THE DECISION LIVES. `hold_release` is a top-level field, and
 * `INTERNAL_ATTRIBUTION_FIELDS` (conversion-ingest.service.ts) strips it from
 * every partner payload before ingest, so no partner re-read or postback can
 * set, change or remove it.
 *
 * WHY NOT `raw`. `raw` holds the partner's own fields. An Involve postback copies
 * its query string there, less the credentials (`mapPostbackQueryToConversion`,
 * involve-postback.mapper.ts:156), so a `released_at` key in `raw` proves nothing
 * about who released the hold. A postback that carried one skipped the SEC-9
 * check and blocked Release and Keep on the Held screen.
 *
 * `raw.released_*` is still written by the release, as a forensic copy that a
 * revert of this code still sees. Nothing decides from it.
 */
export const HOLD_RELEASE_FIELD = 'hold_release';

/** The releaser the authoritative pull records when it confirms a SEC-9 hold. */
export const AUTHORITATIVE_PULL_RELEASER = 'authoritative_pull';

export type HoldReleaseReceipt = { at: Date; by: string; reason: string };

/**
 * The receipt on a stored row, or null. Reads only the top-level field, and only
 * a value a release could have written: an object whose `at` is a valid date (an
 * ISO string is converted), whose `by` is a non-blank string, and whose `reason`
 * is a releasable quarantine reason.
 */
export function holdReleaseOf(row: unknown): HoldReleaseReceipt | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const receipt = (row as Record<string, unknown>)[HOLD_RELEASE_FIELD];
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return null;
  }
  const { at, by, reason } = receipt as Record<string, unknown>;
  const releasedAt =
    at instanceof Date ? at : typeof at === 'string' ? new Date(at) : null;
  if (!releasedAt || Number.isNaN(releasedAt.getTime())) return null;
  if (typeof by !== 'string' || by.trim() === '') return null;
  if (typeof reason !== 'string' || !isReleasableQuarantineReason(reason)) {
    return null;
  }
  return { at: releasedAt, by, reason };
}

/**
 * Whether a stored row carries a `hold_release` field at all, readable or not
 * (#5185 review round 1, L2). The writes that need an open hold, the reviewed
 * release (`releaseWriteGuard`) and the Keep (`recordQuarantineKeep`), match
 * only a row without the field (`$exists: false`), so the checks and screens
 * that offer them read this, not `holdReleaseOf`: a null or malformed value
 * is not an open hold either. No writer produces one today; a row that has
 * one stays closed until its data is fixed, and no money moves on it.
 */
export function hasHoldReleaseField(row: unknown): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  return (row as Record<string, unknown>)[HOLD_RELEASE_FIELD] !== undefined;
}

/**
 * Whether a stored row is a reviewable hold that a reviewed release has left:
 * the row exists, its status is not `quarantined`, and it either carries a
 * receipt or still has a releasable reason. A partner rejection of such a row is
 * not held for attribution, because a rejection pays nobody. An open hold is
 * never let through by this.
 */
export function leftReviewableHold(row: unknown): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const stored = row as Record<string, unknown>;
  const status =
    typeof stored.conversion_status === 'string'
      ? stored.conversion_status.trim().toLowerCase()
      : '';
  if (status === QUARANTINE_STATUS) return false;
  return (
    holdReleaseOf(row) !== null ||
    isReleasableQuarantineReason(stored.flag_reason)
  );
}
