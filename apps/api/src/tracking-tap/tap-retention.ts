/**
 * #3109 / #3127 B2 — keep taps by order status, not a blanket 90-day delete.
 *
 * - Order Pending → keep always (no `expires_at`)
 * - Order Confirmed (partner paid) → keep 30 days after Confirmed
 * - Order Rejected → keep 90 days after Rejected
 * - Tap never led to an order → 90 days (claim window); a claim copies the tap
 */

export const TRACKING_TAP_NO_ORDER_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const TRACKING_TAP_CONFIRMED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const TRACKING_TAP_REJECTED_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** Retention bucket for a tap once (or if) it is tied to an order. */
export type TapOrderRetentionStatus =
  'pending' | 'confirmed' | 'rejected' | 'none';

/**
 * Map a stored conversion_status onto the owner retention ladder.
 * Confirmed = partner paid (`paid`). `approved` stays Pending until paid.
 */
export function tapRetentionStatusFromConversionStatus(
  conversionStatus: unknown,
): TapOrderRetentionStatus {
  const status = String(conversionStatus ?? '')
    .trim()
    .toLowerCase();
  switch (status) {
    case 'paid':
      return 'confirmed';
    case 'rejected':
      return 'rejected';
    case 'pending':
    case 'approved':
    case 'on_hold':
      return 'pending';
    default:
      return 'none';
  }
}

/**
 * When the tap should expire, or `null` to keep it (Pending / unset TTL).
 * Callers `$unset` `expires_at` when this returns null.
 */
export function tapExpiresAtForOrderStatus(
  status: TapOrderRetentionStatus,
  at: Date = new Date(),
): Date | null {
  switch (status) {
    case 'pending':
      return null;
    case 'confirmed':
      return new Date(at.getTime() + TRACKING_TAP_CONFIRMED_RETENTION_MS);
    case 'rejected':
      return new Date(at.getTime() + TRACKING_TAP_REJECTED_RETENTION_MS);
    case 'none':
      return new Date(at.getTime() + TRACKING_TAP_NO_ORDER_RETENTION_MS);
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}
