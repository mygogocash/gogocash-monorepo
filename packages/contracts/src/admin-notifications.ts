/**
 * Shared contract for the admin notification inbox (`GET /admin/notifications`).
 *
 * The inbox answers "what needs an operator's attention right now", so it is
 * DERIVED on read from pending withdrawals and pending-review offers rather than
 * stored as its own event log. That choice is why there is no `id` here: an item
 * IS its subject record, keyed by `key`. Read state is the only thing persisted.
 *
 * A consequence worth knowing before building on this: the inbox shows open work
 * only, never history. An item that gets approved by another admin simply leaves
 * the list on the next fetch, which is also why it can never go stale. If a true
 * event log is ever needed, `AdminActivityEvent` already exists and is the right
 * home — do not grow a third store.
 */

/** What kind of work an inbox item represents. */
export const ADMIN_NOTIFICATION_KINDS = [
  'withdrawal_pending',
  'offer_pending_review',
] as const;

export type AdminNotificationKind = (typeof ADMIN_NOTIFICATION_KINDS)[number];

/**
 * `w:<24-hex>` for a withdrawal, `o:<24-hex>` for an offer.
 *
 * The prefix keeps the two id spaces from colliding in the shared read-state
 * collection, and makes a key self-describing in a log line.
 */
export const ADMIN_NOTIFICATION_KEY_PATTERN = /^[wo]:[0-9a-f]{24}$/;

export function isAdminNotificationKey(value: unknown): value is string {
  return (
    typeof value === 'string' && ADMIN_NOTIFICATION_KEY_PATTERN.test(value)
  );
}

export interface AdminNotificationItem {
  /** Stable identity of the underlying record. See ADMIN_NOTIFICATION_KEY_PATTERN. */
  readonly key: string;
  readonly kind: AdminNotificationKind;
  /** The subject record's own id, without the kind prefix. */
  readonly entityId: string;
  /** Short label, e.g. "New withdrawal request" or "New brand pending review". */
  readonly title: string;
  /** Primary detail: the member's display name, or the offer name. */
  readonly primary: string;
  /** Secondary detail: formatted amount, or the affiliate partner. */
  readonly secondary: string;
  /** ISO timestamp of the underlying record's creation. */
  readonly occurredAt: string;
  /**
   * Admin route that resolves this item. Server-owned rather than rebuilt in the
   * client, so a route change does not need a matching frontend edit.
   */
  readonly href: string;
  /** Shared across all admins: one of them marking it read clears it for everyone. */
  readonly read: boolean;
}

export interface AdminNotificationInboxResponse {
  readonly items: readonly AdminNotificationItem[];
  /**
   * Unread count within the fetched window, NOT the global total. When
   * `hasMore` is true the real count is higher, and the UI must present it as
   * "50+" rather than as an exact number.
   */
  readonly unreadCount: number;
  /** True when either bucket hit its per-bucket cap, so the window is partial. */
  readonly hasMore: boolean;
}

export interface AdminNotificationReadRequest {
  readonly keys: readonly string[];
}

export interface AdminNotificationReadResponse {
  /** Keys newly marked read by this call; already-read keys are not counted. */
  readonly marked: number;
}

export interface AdminNotificationUnreadCountResponse {
  readonly unreadCount: number;
  readonly hasMore: boolean;
}
