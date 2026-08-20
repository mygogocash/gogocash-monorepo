/**
 * Admin (operator) accounts, and the role catalogue.
 *
 * Two non-obvious endpoints, both verified against apps/admin/src/lib/api.ts:
 *   - admin accounts live at GET /admin, NOT /admin/users or /admin/admins
 *   - roles live at GET /admin/roles and return a BARE {data} with no
 *     pagination envelope, unlike every other list in this app
 *
 * Getting either wrong is a silent 404 that renders as an empty list rather
 * than an error, so both paths are asserted in tests.
 *
 * Types re-declared for the same reason as the other api modules: apps/admin's
 * version imports the axios singleton whose interceptor deletes Authorization.
 */
import type { AdminApiClient } from "./client";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type AdminAccountRow = {
  _id: string;
  username?: string;
  email?: string;
  /** Role id — a built-in tier (`super_admin`…) or a custom role id. */
  role?: string;
  status?: string;
};

type AdminAccountsResponse = {
  data?: AdminAccountRow[];
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export async function listAdminAccounts(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: AdminAccountRow[]; total: number }> {
  // Empty assignment → empty list. Do not send ?market= — GET /admin has no
  // market field, and we do not invent admin-account geo.
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const params = new URLSearchParams();
  // useListQuery is 0-indexed, the endpoint is 1-indexed.
  params.set("page", String(query.page + 1));
  params.set("limit", String(query.pageSize));
  if (query.search.trim()) params.set("search", query.search.trim());

  const body = await client.request<AdminAccountsResponse>(
    `/admin?${params.toString()}`,
  );
  return { rows: body.data ?? [], total: body.pagination?.total ?? 0 };
}

export type RoleRow = {
  id: string;
  label: string;
  description?: string;
  system: boolean;
};

type RolesResponse = { data?: RoleRow[] };

/**
 * Roles are not paginated upstream. The shared list hook still drives this
 * screen, so the whole set is returned as one page and `total` is the length —
 * inventing a page envelope the server does not send would be a lie the UI
 * then paginates against.
 */
export async function listRoles(
  client: AdminApiClient,
): Promise<{ rows: RoleRow[]; total: number }> {
  const body = await client.request<RolesResponse>("/admin/roles");
  const rows = Array.isArray(body.data) ? body.data : [];
  return { rows, total: rows.length };
}
