/**
 * Withdrawals — READ ONLY, and deliberately unreachable.
 *
 * This is a money-path surface. `resolveScreenTarget("/withdraw")` refuses to
 * route it to native without an explicit per-route parallel-run approval, so
 * this module can exist, be typed and be tested while nothing can reach it.
 *
 * There is no approve, reject, or retry here and there must not be until the
 * parallel-run gate has been exercised against real data in a non-payout
 * window. GET /admin/withdraw-all is @Roles('viewer'); every mutating withdraw
 * route is a higher role and stays unported.
 */
import type { AdminApiClient } from "./client";
import {
  applyClampedMarket,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type AdminWithdrawal = {
  _id: string;
  amount?: number;
  currency?: string;
  status?: string;
  method?: string;
  created_at?: string;
  user_email?: string;
};

export type WithdrawListResponse = {
  data?: AdminWithdrawal[];
  total?: number;
  pagination?: { total?: number };
};

export async function listWithdrawals(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: AdminWithdrawal[]; total: number }> {
  const params = new URLSearchParams();
  params.set("page", String(query.page + 1));
  params.set("limit", String(query.pageSize));
  if (query.search) params.set("search", query.search);
  if (!applyClampedMarket(params, countrySet)) {
    return { rows: [], total: 0 };
  }

  const body = await client.request<WithdrawListResponse>(
    `/admin/withdraw-all?${params.toString()}`,
  );
  const rows = body.data ?? [];
  // Prefer an explicit total. Falling back to rows.length on a money screen
  // would understate how many withdrawals exist, which is the kind of wrong
  // number an operator acts on.
  const total = body.total ?? body.pagination?.total ?? rows.length;
  return { rows, total };
}
