/**
 * MyCashback user list.
 *
 * Note this endpoint is a POST with a JSON body, not a GET with a query string
 * — unlike /admin/activity. Types re-declared for the same reason as the other
 * api modules: apps/admin's version imports the axios singleton whose
 * interceptor deletes the Authorization header.
 */
import type { AdminApiClient } from "./client";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type MyCashbackUser = {
  _id: string;
  email?: string;
  name?: string;
  status?: string;
  mycashback_link?: string;
};

export type MyCashbackListResponse = {
  data?: MyCashbackUser[];
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export async function listMyCashbackUsers(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: MyCashbackUser[]; total: number }> {
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const body = await client.request<MyCashbackListResponse>(
    "/admin/list-mycashback-users",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        // 1-indexed upstream, 0-indexed in useListQuery.
        page: query.page + 1,
        limit: query.pageSize,
        search: query.search,
      }),
    },
  );
  return { rows: body.data ?? [], total: body.pagination?.total ?? 0 };
}
