/**
 * Customer user list.
 *
 * The endpoint is `/user` — NOT `/admin/users`, which does not exist. Verified
 * against apps/admin/src/lib/api.ts getUsers(), which builds the same query
 * string. Types re-declared for the same reason as the other api modules:
 * apps/admin's version imports the axios singleton whose interceptor deletes
 * the Authorization header.
 */
import type { AdminApiClient } from "./client";
import {
  applyClampedMarket,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type AdminUserRow = {
  _id: string;
  email?: string;
  name?: string;
  username?: string;
  status?: string;
  role?: string;
};

export type UsersListResponse = {
  data?: AdminUserRow[];
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export async function listUsers(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: AdminUserRow[]; total: number }> {
  const params = new URLSearchParams();
  // useListQuery is 0-indexed; this endpoint is 1-indexed. Sending the raw
  // value would show page 2 to an operator who asked for page 1 and silently
  // hide the first page of users.
  params.set("page", String(query.page + 1));
  params.set("limit", String(query.pageSize));
  // Omit rather than send an empty `search`: the API treats a present-but-empty
  // filter differently from an absent one.
  if (query.search.trim()) params.set("search", query.search.trim());
  if (!applyClampedMarket(params, countrySet)) {
    return { rows: [], total: 0 };
  }

  const body = await client.request<UsersListResponse>(
    `/user?${params.toString()}`,
  );

  // Normalise rather than trust — a shape change must render an empty list,
  // never crash the screen on `.map` of undefined.
  return { rows: body.data ?? [], total: body.pagination?.total ?? 0 };
}
