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
  "withdrawal_pending",
  "offer_pending_review",
  // Someone is BLOCKED behind each of these three, which is the bar for
  // appearing in the bell at all. A dead brand the system already hid is not
  // here: nobody is waiting on it, and optional items are how a bell stops
  // being read.
  "affiliate_reservation_stuck",
  "conversion_on_hold",
  "missing_order_claim",
] as const;

export type AdminNotificationKind = (typeof ADMIN_NOTIFICATION_KINDS)[number];

/**
 * Inbox item keys: `<prefix>:<hex id>`.
 *
 * `w` withdrawal, `o` offer, `s` stuck affiliate reservation, `c` on-hold
 * conversion, `m` missing-order claim.
 *
 * Two id shapes, both hex: 24 characters for a Mongo ObjectId, and 64 for a
 * stuck reservation, whose id is a sha256 of its identity rather than a
 * document id.
 *
 * The rule stays TIGHT on purpose. This key is accepted from the client on
 * mark-read and written straight into the shared read-state collection, so a
 * permissive pattern here is an injection surface rather than a convenience —
 * hence exact lengths, lowercase hex only, and an ENUMERATED prefix set.
 *
 * The prefixes are listed rather than matched as `[a-z]` so this predicate and
 * the API's `parseAdminNotificationKey` agree exactly. A looser class would let
 * the frontend accept a key for a kind that does not exist, which the API would
 * then reject on parse — a divergence with no symptom until someone hits it.
 */
export const ADMIN_NOTIFICATION_KEY_PATTERN =
  /^[wocms]:(?:[0-9a-f]{24}|[0-9a-f]{64})$/;

export function isAdminNotificationKey(value: unknown): value is string {
  return (
    typeof value === "string" && ADMIN_NOTIFICATION_KEY_PATTERN.test(value)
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
  /**
   * Per-admin, not global: one admin marking an item read leaves it unread
   * for everyone else. Read state is keyed on (item + admin), so a shared
   * queue cannot be silently cleared out from under a colleague.
   */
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
