/**
 * Brand/offer catalogue.
 *
 * The web /brands screen is backed by the OFFER endpoint — `/offer/admin` —
 * not a `/brand` route. `/brand/:id/...` exists but serves integrations, so
 * guessing the plural would 404 into an empty catalogue.
 *
 * Returns the FLAT page envelope ({ data, page, limit, total, totalPages }),
 * the same shape as /admin/referrals and unlike /user's nested `pagination`.
 */
import type { AdminApiClient } from "./client";
import {
  applyClampedMarket,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type OfferRow = {
  _id: string;
  offer_name?: string;
  categories?: string;
  status?: string;
};

type FlatPage<T> = { data?: T[]; total?: number };

export async function listOffers(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: OfferRow[]; total: number }> {
  const params = new URLSearchParams();
  // useListQuery is 0-indexed; the endpoint is 1-indexed.
  params.set("page", String(query.page + 1));
  params.set("limit", String(query.pageSize));
  if (query.search.trim()) params.set("search", query.search.trim());
  if (!applyClampedMarket(params, countrySet)) {
    return { rows: [], total: 0 };
  }

  const body = await client.request<FlatPage<OfferRow>>(
    `/offer/admin?${params.toString()}`,
  );
  return { rows: body.data ?? [], total: body.total ?? 0 };
}

/**
 * One offer (brand) by id.
 *
 * The detail endpoint is /offer/:id — the plain namespace, NOT /offer/admin/:id.
 * /offer/admin is the admin LIST; appending an id to it is not a route.
 */
export async function getOffer(
  client: AdminApiClient,
  id: string,
): Promise<OfferRow | null> {
  const body = await client.request<OfferRow | { data?: OfferRow }>(
    `/offer/${encodeURIComponent(id)}`,
  );
  if (!body || typeof body !== "object") return null;
  const offer = "_id" in body ? body : body.data;
  return offer && "_id" in offer ? (offer as OfferRow) : null;
}
