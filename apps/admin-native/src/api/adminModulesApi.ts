/**
 * Referrals and credit scores.
 *
 * These two endpoints return a FLAT page envelope — `{ data, page, limit,
 * total, totalPages }` with total at the top level — unlike /user and /admin,
 * which nest it under `pagination`. Reading `body.pagination.total` here yields
 * undefined and a permanently-zero row count, so the difference is asserted.
 *
 * Types re-declared for the same reason as the other api modules.
 */
import type { AdminApiClient } from "./client";
import {
  applyClampedMarket,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

type FlatPage<T> = {
  data?: T[];
  page?: number;
  limit?: number;
  total?: number;
  totalPages?: number;
};

export type ReferralRow = {
  id: string;
  referrerName?: string;
  refereeName?: string;
  status?: string;
  date?: string;
};

export type CreditScoreRow = {
  /** Note: userId, NOT _id — this endpoint keys by user, not by a score row. */
  userId: string;
  userName?: string;
  email?: string;
  currentScore?: number;
  tier?: string;
};

function pageParams(
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): string | null {
  const params = new URLSearchParams();
  // useListQuery is 0-indexed; both endpoints are 1-indexed.
  params.set("page", String(query.page + 1));
  params.set("limit", String(query.pageSize));
  if (query.search.trim()) params.set("search", query.search.trim());
  if (!applyClampedMarket(params, countrySet)) return null;
  return params.toString();
}

export async function listReferrals(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: ReferralRow[]; total: number }> {
  const qs = pageParams(query, countrySet);
  if (!qs) return { rows: [], total: 0 };
  const body = await client.request<FlatPage<ReferralRow>>(
    `/admin/referrals?${qs}`,
  );
  return { rows: body.data ?? [], total: body.total ?? 0 };
}

export async function listCreditScores(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: CreditScoreRow[]; total: number }> {
  const qs = pageParams(query, countrySet);
  if (!qs) return { rows: [], total: 0 };
  const body = await client.request<FlatPage<CreditScoreRow>>(
    `/admin/credit-scores?${qs}`,
  );
  return { rows: body.data ?? [], total: body.total ?? 0 };
}
