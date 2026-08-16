import { apiClient } from "@/lib/api";
import type { OffersQuery, OffersResponse } from "@/types/api";

/** Default first page of offers — used for prefetch and initial list state. */
export const DEFAULT_OFFERS_LIST_QUERY: OffersQuery = {
  search: "",
  limit: 10,
  page: 1,
  country: "",
  market: "",
};

/**
 * Stable query key for TanStack Query (serializable, order-stable).
 * Prefix `["offers", "list"]` is invalidated after offer mutations.
 */
export function offersListQueryKey(q: OffersQuery) {
  return [
    "offers",
    "list",
    q.search ?? "",
    q.page ?? 1,
    q.limit ?? 10,
    q.country ?? "",
    q.category ?? "",
    q.status ?? "",
    q.type ?? "",
    // #1890 — the market MUST be part of the key. It is a server-side filter,
    // so omitting it would let a market change hit the cached previous page
    // and never refetch: the operator picks VN and keeps reading the TH list.
    q.market ?? "",
  ] as const;
}

export async function fetchOffersList(
  query: OffersQuery,
): Promise<OffersResponse> {
  return apiClient.getOffers(query);
}

/** Invalidate all commission-management brand pickers after offer/brand mutations. */
export const COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY = [
  "commission-management-brands",
] as const;
