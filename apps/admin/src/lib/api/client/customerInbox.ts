import type {
  CustomerInboxThreadDetail,
  CustomerInboxListQuery,
  CustomerInboxThreadPage,
  CustomerInboxSendResult,
} from "@/lib/customerInboxTypes";
import { MarketsApi } from "@/lib/api/client/markets";

export class CustomerInboxApi extends MarketsApi {
  /**
   * `GET /admin/customer-inbox?paged=1` — keyset-paged thread list, newest
   * activity first. The legacy array response (no `paged`) is no longer read
   * by admin, so the API can drop it (plan §5.5 contract step).
   */
  async listCustomerInboxThreads(
    query: CustomerInboxListQuery = {},
    token?: string,
  ): Promise<CustomerInboxThreadPage> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const params = new URLSearchParams({ paged: "1" });
    if (query.channel) params.set("channel", query.channel);
    if (query.status) params.set("status", query.status);
    if (query.unanswered) params.set("unanswered", "1");
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.limit) params.set("limit", String(query.limit));
    return this.request<CustomerInboxThreadPage>(
      `/admin/customer-inbox?${params.toString()}`,
      { method: "GET", headers },
    );
  }

  /** `GET /admin/customer-inbox/:id?paged=1` — newest messages, then older via `before`. */
  async getCustomerInboxThread(
    threadId: string,
    page: { before?: string; limit?: number } = {},
    token?: string,
  ): Promise<CustomerInboxThreadDetail> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const params = new URLSearchParams({ paged: "1" });
    if (page.before) params.set("before", page.before);
    if (page.limit) params.set("limit", String(page.limit));
    return this.request<CustomerInboxThreadDetail>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}?${params.toString()}`,
      { method: "GET", headers },
    );
  }

  async linkCustomerInboxThread(
    threadId: string,
    userId: string,
    token?: string,
  ): Promise<CustomerInboxThreadDetail> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<CustomerInboxThreadDetail>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/link`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ userId }),
      },
    );
  }

  /**
   * Staff reply. `clientRequestId` is generated once per compose and reused on
   * retry, so a retried request never sends the reply twice (plan §5.5, T9).
   */
  async sendCustomerInboxReply(
    threadId: string,
    body: string,
    clientRequestId?: string,
    token?: string,
  ): Promise<CustomerInboxSendResult> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<CustomerInboxSendResult>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/send`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(
          clientRequestId
            ? { body, client_request_id: clientRequestId }
            : { body },
        ),
      },
    );
  }

  /** `POST …/:id/close` — idempotent; the member's next message re-opens it. */
  async closeCustomerInboxThread(
    threadId: string,
    token?: string,
  ): Promise<void> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    await this.request<unknown>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/close`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
  }

  /** `POST …/:id/read` — sets `staff_last_read_at = now` (idempotent). */
  async markCustomerInboxThreadRead(
    threadId: string,
    token?: string,
  ): Promise<void> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    await this.request<unknown>(
      `/admin/customer-inbox/${encodeURIComponent(threadId)}/read`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
  }
}
