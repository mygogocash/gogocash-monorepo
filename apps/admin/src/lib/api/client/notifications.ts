import type {
  AdminNotificationInboxResponse,
  AdminNotificationReadResponse,
  AdminNotificationUnreadCountResponse,
} from "@gogocash/contracts";
import { ConversionsApi } from "@/lib/api/client/conversions";

export class NotificationsApi extends ConversionsApi {
  // Admin notification inbox (the header bell). Derived server-side from pending
  // withdrawals + pending-review offers; only read state is persisted, and it is
  // SHARED across admins.
  async getAdminNotifications(
    query: { filter?: "unread" | "all"; limit?: number } = {},
  ): Promise<AdminNotificationInboxResponse> {
    const params = new URLSearchParams();
    if (query.filter) params.append("filter", query.filter);
    if (query.limit) params.append("limit", String(query.limit));
    const qs = params.toString();

    return this.request<AdminNotificationInboxResponse>(
      qs ? `/admin/notifications?${qs}` : "/admin/notifications",
      { method: "GET" },
    );
  }

  async getAdminNotificationUnreadCount(): Promise<AdminNotificationUnreadCountResponse> {
    return this.request<AdminNotificationUnreadCountResponse>(
      "/admin/notifications/unread-count",
      { method: "GET" },
    );
  }

  /** Requires API role `support`+; a viewer gets a 403 the UI renders inline. */
  async markAdminNotificationsRead(
    keys: readonly string[],
  ): Promise<AdminNotificationReadResponse> {
    return this.request<AdminNotificationReadResponse>(
      "/admin/notifications/read",
      { method: "POST", body: JSON.stringify({ keys }) },
    );
  }

  async markAllAdminNotificationsRead(): Promise<AdminNotificationReadResponse> {
    return this.request<AdminNotificationReadResponse>(
      "/admin/notifications/read-all",
      { method: "POST" },
    );
  }
}
