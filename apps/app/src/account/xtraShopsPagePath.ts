import { webShopDirectory } from "@mobile/design/webDesignParity";
import { resolveApiCountryParam } from "@mobile/i18n/regionCatalogFilter";

/** A page of the shop page: today's 24 (webShopDirectory.pagination). */
const XTRA_SHOPS_PAGE_SIZE = webShopDirectory.pagination.pageSize;

// The server refuses a longer search (ExploreShopsQueryDto, @MaxLength(120)).
const SEARCH_MAX = 120;

// Today's four sorts on the server's terms. Shops carry no popularity, so "Most
// Popular" keeps the server's own order (highest cashback first).
const SERVER_SORT: Record<string, string | null> = {
  highest_cashback: "highest_cashback",
  lowest_cashback: "lowest_cashback",
  newest: "latest",
  popular: null,
};

/**
 * One page of GET /explore/shops for the shop page (owner, 2026-10-11: shops
 * only, every shop, searched by name). 0% shops stay out, as the cards drop them.
 */
export function buildXtraShopsPagePath({
  page,
  query,
  regionCode,
  sort,
}: {
  page: number;
  query: string;
  regionCode: string;
  sort: string;
}): string {
  const params = new URLSearchParams({ cashbackMin: "0.0001", limit: String(XTRA_SHOPS_PAGE_SIZE), page: String(page) });
  const country = resolveApiCountryParam(regionCode);
  if (country) params.set("country", country);
  const words = query.trim().slice(0, SEARCH_MAX);
  if (words) params.set("search", words);
  const serverSort = SERVER_SORT[sort];
  if (serverSort) params.set("sort", serverSort);
  return `/explore/shops?${params.toString()}`;
}
