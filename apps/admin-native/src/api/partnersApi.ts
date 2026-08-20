/**
 * Partner admin API.
 *
 * Types are RE-DECLARED here rather than imported from apps/admin. That is not
 * duplication for its own sake: apps/admin's partnersApi.ts imports the axios
 * singleton at module scope, whose request interceptor DELETES the
 * Authorization header (auth arrives from the NextAuth cookie via the
 * same-origin BFF) — the exact opposite of what a Bearer-token native client
 * needs. Importing it would also drag mockApiCore and window.location into a
 * React Native bundle.
 *
 * apps/admin's own header documents the same policy for the same reason: the
 * shapes are kept structural so an API tightening breaks tsc and forces review.
 */
import type { AdminApiClient } from "./client";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type PartnerStatus = "active" | "suspended" | "pending" | "revoked";

export type PartnerAppSummary = {
  partner_key: string;
  display_name: string;
  status: PartnerStatus | string;
  created_at?: string;
};

export type PartnersListResponse = {
  data?: PartnerAppSummary[];
};

export async function listPartners(
  client: AdminApiClient,
  countrySet?: AdminCountrySet,
): Promise<PartnerAppSummary[]> {
  if (!canFetchForCountrySet(countrySet)) {
    return [];
  }
  const body = await client.request<PartnersListResponse | PartnerAppSummary[]>(
    "/admin/partners",
  );
  // The endpoint has been observed returning both a bare array and a {data}
  // envelope depending on version; tolerate both rather than render an empty
  // table against a shape change.
  if (Array.isArray(body)) return body;
  return body.data ?? [];
}

/**
 * One partner by key.
 *
 * The key is path-segment interpolated, so it MUST be encoded: partner keys are
 * operator-supplied and a `/` or `?` would otherwise rewrite the request path
 * into a different endpoint entirely.
 */
export async function getPartner(
  client: AdminApiClient,
  key: string,
): Promise<PartnerAppSummary | null> {
  const body = await client.request<
    PartnerAppSummary | { data?: PartnerAppSummary }
  >(`/admin/partners/${encodeURIComponent(key)}`);
  if (!body || typeof body !== "object") return null;
  const partner = "partner_key" in body ? body : body.data;
  // A response without the identifying field is a shape change, not a partner.
  return partner && "partner_key" in partner
    ? (partner as PartnerAppSummary)
    : null;
}
