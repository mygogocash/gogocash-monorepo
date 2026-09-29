import { ConversionQuery, ResponseConversion } from "@/types/api";
import { isValidRewardIdempotencyKey } from "@/lib/rewardGrantCommand";
import { WithdrawsApi } from "@/lib/api/client/withdraws";

export class ConversionsApi extends WithdrawsApi {
  async createConversionReward(
    body: {
      reward_type: string;
      reward_amount: number;
      reward_currency: string;
      user: string;
    },
    idempotencyKey: string,
    expectedAdminId: string,
    token?: string,
  ): Promise<unknown> {
    if (!isValidRewardIdempotencyKey(idempotencyKey)) {
      throw new Error(
        "A valid Idempotency-Key is required to create a reward.",
      );
    }
    const headers: Record<string, string> = {
      "Idempotency-Key": idempotencyKey,
    };
    const normalizedExpectedAdminId = expectedAdminId.trim();
    if (!normalizedExpectedAdminId || normalizedExpectedAdminId.length > 128) {
      throw new Error(
        "The reviewed reward must be bound to the signed-in admin.",
      );
    }
    headers["X-Expected-Admin-Id"] = normalizedExpectedAdminId;
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/withdraw/create-conversion-reward`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  async distributeQuestRank(
    body: {
      quest_id: string;
      rank: number;
      user: string;
      expected_amount: number;
      expected_currency: string;
    },
    idempotencyKey: string,
    expectedAdminId: string,
    token?: string,
  ): Promise<unknown> {
    if (!isValidRewardIdempotencyKey(idempotencyKey)) {
      throw new Error(
        "A valid Idempotency-Key is required to distribute a quest prize.",
      );
    }
    const headers: Record<string, string> = {
      "Idempotency-Key": idempotencyKey,
    };
    const normalizedExpectedAdminId = expectedAdminId.trim();
    if (!normalizedExpectedAdminId || normalizedExpectedAdminId.length > 128) {
      throw new Error(
        "The reviewed prize must be bound to the signed-in admin.",
      );
    }
    headers["X-Expected-Admin-Id"] = normalizedExpectedAdminId;
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/withdraw/distribute-quest-rank`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  async createAdminPoint(
    body: {
      point_name: string;
      point_amount: number;
      user: string;
    },
    token?: string,
  ): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return this.request(`/point/admin-create-point`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  async getConversion(
    query: ConversionQuery = {},
    token?: string,
  ): Promise<ResponseConversion> {
    // Build query parameters
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.status) params.append("status", query.status);
    if (query.key) params.append("key", query.key);
    // #1890 — launch-market scope; the API ignores an unsupported value.
    if (query.market) params.append("market", query.market);

    const queryString = params.toString();
    const endpoint = queryString
      ? `/admin/conversion-all?${queryString}`
      : "/admin/conversion-all";

    return this.request<ResponseConversion>(endpoint, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  async getCreatedConversions(
    query: ConversionQuery = {},
    token?: string,
  ): Promise<ResponseConversion> {
    const params = new URLSearchParams();
    if (query.search) params.append("search", query.search);
    if (query.limit) params.append("limit", query.limit.toString());
    if (query.page) params.append("page", query.page.toString());
    if (query.status) params.append("status", query.status);
    if (query.key) params.append("key", query.key);
    const queryString = params.toString();
    const endpoint = queryString
      ? `/admin/created-conversions?${queryString}`
      : "/admin/created-conversions";
    return this.request<ResponseConversion>(endpoint, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  /**
   * Record a manual conversion. `POST /admin/add-conversion`, superadmin-only.
   *
   * Replaces the /api/mock/admin/add-conversion route this form used to call,
   * which fabricated a success response and created nothing. The server owns
   * identity and forces `pending` — there is no conversion_status parameter on
   * purpose, because an approved row is immediately withdrawable.
   */
  async addManualConversion(body: {
    offer_id: number;
    user: string;
    sale_amount: number;
    payout: number;
    currency?: string;
    order_id: string;
    remark?: string;
  }): Promise<{
    provider_conversion_id: string;
    conversion_id: number;
    conversion_status: string;
    offer_name: string;
  }> {
    return this.request(`/admin/add-conversion`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }
}
