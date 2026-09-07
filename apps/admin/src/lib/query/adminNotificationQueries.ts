import { ADMIN_NOTIFICATION_KINDS } from "@gogocash/contracts";
import type {
  AdminNotificationInboxResponse,
  AdminNotificationItem,
  AdminNotificationKind,
} from "@gogocash/contracts";

import { apiClient } from "@/lib/api";

export const ADMIN_NOTIFICATIONS_QUERY_KEY = [
  "admin",
  "notifications",
] as const;

/**
 * How often the bell re-checks. 30s is a deliberate compromise: the two source
 * queries are indexed and capped at 50 rows each, so the cost is small, and an
 * operator watching for a new withdrawal should not have to reload the page.
 */
export const ADMIN_NOTIFICATIONS_POLL_MS = 30_000;

export async function fetchAdminNotifications(
  filter: "unread" | "all",
): Promise<AdminNotificationInboxResponse> {
  return apiClient.getAdminNotifications({ filter, limit: 50 });
}

export function markAdminNotificationsRead(
  keys: readonly string[],
): Promise<{ marked: number }> {
  return apiClient.markAdminNotificationsRead(keys);
}

export function markAllAdminNotificationsRead(): Promise<{ marked: number }> {
  return apiClient.markAllAdminNotificationsRead();
}

/**
 * Badge text. `hasMore` means the server's window saturated, so the exact total
 * is unknown — showing "50" then would state a number nobody measured, which is
 * the same failure as the "Alert sent to info@gogocash.co" copy this replaced.
 */
export function formatUnreadBadge(
  unreadCount: number,
  hasMore: boolean,
): string {
  if (unreadCount <= 0) return "";
  return hasMore ? `${unreadCount}+` : String(unreadCount);
}

/**
 * Split the merged feed into one bucket per kind.
 *
 * Keyed BY KIND rather than by hand-named buckets: the sections are derived
 * from the shared vocabulary, so a kind added to the contract cannot be
 * silently dropped from the bell. It used to name `withdrawals` and `offers`
 * explicitly, which is fine for two and a growing liability at five.
 */
export function partitionByKind(
  items: readonly AdminNotificationItem[],
): Record<AdminNotificationKind, AdminNotificationItem[]> {
  const buckets = Object.fromEntries(
    ADMIN_NOTIFICATION_KINDS.map((kind) => [
      kind,
      [] as AdminNotificationItem[],
    ]),
  ) as Record<AdminNotificationKind, AdminNotificationItem[]>;

  for (const item of items) {
    buckets[item.kind]?.push(item);
  }
  return buckets;
}

/** Optimistic local mark-read, so the badge reacts before the round trip. */
export function applyOptimisticRead(
  data: AdminNotificationInboxResponse,
  keys: readonly string[],
  filter: "unread" | "all",
): AdminNotificationInboxResponse {
  const marked = new Set(keys);
  const items = data.items.map((item) =>
    marked.has(item.key) ? { ...item, read: true } : item,
  );
  const visible = filter === "unread" ? items.filter((i) => !i.read) : items;
  return {
    ...data,
    items: visible,
    unreadCount: items.filter((i) => !i.read).length,
  };
}
