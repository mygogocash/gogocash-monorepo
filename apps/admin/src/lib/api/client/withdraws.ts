import {
  WithdrawQuery,
  ResponseWithdraws,
  ResponseFee,
  FeeSettingsForm,
} from "@/types/api";
import { BrandsApi } from "@/lib/api/client/brands";

export class WithdrawsApi extends BrandsApi {
  async getWithdraws(
    query: WithdrawQuery = {},
    token?: string,
  ): Promise<ResponseWithdraws> {
    // Build query parameters
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.status) params.append("status", query.status);
    if (query.method) params.append("method", query.method);
    if (query.market) params.append("market", query.market);
    // Only meaningful when `status` is absent — the API ignores it otherwise —
    // but it is sent unconditionally so the request mirrors the caller's query
    // rather than this method second-guessing it.
    if (query.excludeStatus)
      params.append("excludeStatus", query.excludeStatus);

    const queryString = params.toString();
    const endpoint = queryString
      ? `/admin/withdraw-all?${queryString}`
      : "/admin/withdraw-all";

    return this.request<ResponseWithdraws>(endpoint, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  /**
   * Mark a manual (MiniPay) withdraw request as paid. Accepts the on-chain
   * tx hash of the admin-side payout. Backend endpoint is
   * `PATCH /withdraw/:id/mark-paid` (admin-guarded).
   */
  async markWithdrawPaid(
    id: string,
    acknowledgement: {
      txHash: string;
      chain: "CELO";
      currency: "USDT" | "USDC" | "cUSD";
      amount: number;
      recipient: string;
    },
    token?: string,
  ): Promise<{ success: boolean; data: unknown }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<{ success: boolean; data: unknown }>(
      `/withdraw/${id}/mark-paid`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          tx_hash: acknowledgement.txHash,
          acknowledged_chain: acknowledgement.chain,
          acknowledged_currency: acknowledgement.currency,
          acknowledged_amount: acknowledgement.amount,
          acknowledged_recipient: acknowledgement.recipient,
        }),
      },
    );
  }

  async getFee(token?: string): Promise<ResponseFee[]> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/admin/get-fee-rate`, {
      method: "GET",
      headers,
    });
  }

  async updateFee(
    query: FeeSettingsForm,
    token?: string,
  ): Promise<ResponseFee> {
    const { id, ...dt } = query;
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request<ResponseFee>(`/admin/update-fee-rate/${id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(dt),
    });
  }
}
