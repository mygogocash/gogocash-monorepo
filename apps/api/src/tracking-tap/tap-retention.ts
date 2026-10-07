/**
 * #3109 / flow B2 — status-based tap retention.
 *
 * Replaces the fixed 90-day TTL on `occurred_at`. Mongo TTL keys on
 * `expires_at` with `expireAfterSeconds: 0` (same pattern as the Involve mint
 * ledger). Rules (owner, 2 Oct 2026):
 *
 * - Order **Pending** → keep always (`expires_at` unset)
 * - Order **Confirmed** (partner paid) → 30 days after Confirmed
 * - Order **Rejected** → 90 days after Rejected
 * - Tap never led to an order → 90 days (claim window)
 */

export const TAP_RETENTION_NO_ORDER_MS = 90 * 24 * 60 * 60 * 1000;
export const TAP_RETENTION_CONFIRMED_MS = 30 * 24 * 60 * 60 * 1000;
export const TAP_RETENTION_REJECTED_MS = 90 * 24 * 60 * 60 * 1000;

/** Partner-paid Confirmed (money rule 3 / #3107). */
export const TAP_CONFIRMED_STATUSES = ['paid'] as const;

/** Terminal reject statuses on conversion ingest. */
export const TAP_REJECTED_STATUSES = ['rejected'] as const;

/** Open / in-flight statuses that must never TTL-delete the tap. */
export const TAP_PENDING_STATUSES = [
  'pending',
  'approved',
  'pending_review',
] as const;

export type TapRetentionOutcome =
  | { kind: 'keep' }
  | { kind: 'expire_at'; at: Date };

export function isTapConfirmedStatus(status: string): boolean {
  return (TAP_CONFIRMED_STATUSES as readonly string[]).includes(
    status.trim().toLowerCase(),
  );
}

export function isTapRejectedStatus(status: string): boolean {
  return (TAP_REJECTED_STATUSES as readonly string[]).includes(
    status.trim().toLowerCase(),
  );
}

export function isTapPendingStatus(status: string): boolean {
  return (TAP_PENDING_STATUSES as readonly string[]).includes(
    status.trim().toLowerCase(),
  );
}

/** Default when a tap is written and no order is linked yet. */
export function noOrderTapExpiresAt(from: Date = new Date()): Date {
  return new Date(from.getTime() + TAP_RETENTION_NO_ORDER_MS);
}

/**
 * Retention for a tap once it is linked to an order (or claim settles with a
 * partner status). Pending keeps forever; Confirmed/Rejected set absolute
 * expiry from `at` (usually now / status change time).
 */
export function retentionForOrderStatus(
  status: string,
  at: Date = new Date(),
): TapRetentionOutcome {
  const normalized = status.trim().toLowerCase();
  if (isTapPendingStatus(normalized)) return { kind: 'keep' };
  if (isTapConfirmedStatus(normalized)) {
    return {
      kind: 'expire_at',
      at: new Date(at.getTime() + TAP_RETENTION_CONFIRMED_MS),
    };
  }
  if (isTapRejectedStatus(normalized)) {
    return {
      kind: 'expire_at',
      at: new Date(at.getTime() + TAP_RETENTION_REJECTED_MS),
    };
  }
  // Unknown status: keep (fail closed — do not delete while unsure).
  return { kind: 'keep' };
}
