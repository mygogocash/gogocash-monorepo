import { useQuery } from "@tanstack/react-query";

import { mapOffersToCatalogBrands } from "@mobile/api/catalogMapper";
import { isOfferListResponse, type OfferListResponse } from "@mobile/api/catalogTypes";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { getMobileEnv } from "@mobile/config/env";
import { filterCatalogItemsByRegion } from "@mobile/i18n/regionCatalogFilter";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

import { mapCatalogBrandsToDirectoryStores } from "./directoryCatalogResource";
import { buildOfferSearchPath, CATEGORY_OFFER_BROWSE_LIMIT } from "./searchResource";

/** Upper bound so a bad `totalPages` cannot start an unbounded fetch. */
export const DIRECTORY_OFFER_BROWSE_MAX_PAGES = 20;

/**
 * #2841 — All Brands must list every live shop, not only page 1. The API
 * clamps public `limit` to 100, so this reads page 1, then every other page,
 * and merges them. A failed page fails the whole load: a partial list would
 * hide shops again without a sign.
 */
export async function fetchAllDirectoryOfferPages(
  fetchPage: (page: number) => Promise<OfferListResponse>,
): Promise<OfferListResponse> {
  const first = await fetchPage(1);
  if (!isOfferListResponse(first)) {
    return first;
  }
  const lastPage = Math.min(
    Math.max(1, first.totalPages || 1),
    DIRECTORY_OFFER_BROWSE_MAX_PAGES,
  );
  const rest = await Promise.all(
    Array.from({ length: lastPage - 1 }, (_, index) => fetchPage(index + 2)),
  );
  const seenIds = new Set<string>();
  const data = [first, ...rest]
    .flatMap((page) => (isOfferListResponse(page) ? page.data : []))
    .filter((offer) => {
      if (seenIds.has(offer._id)) {
        return false;
      }
      seenIds.add(offer._id);
      return true;
    });
  return { ...first, data };
}

/**
 * #462 — All Brands / All Shops default browse must not reuse home
 * `brandCatalog` page-1 (`limit=20`). Active brands outside that page were
 * invisible until the user typed a search (`limit=80`).
 */
export function useDirectoryOfferBrowse(enabled: boolean) {
  const env = getMobileEnv();
  const catalogCountry = useCatalogCountry();
  const sessionHydrated = useMobileSessionHydrated();
  const canFetch = enabled && sessionHydrated;

  const browseQuery = useQuery<OfferListResponse, Error>({
    enabled: canFetch,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      return fetchAllDirectoryOfferPages((page) =>
        client.get<OfferListResponse>(
          buildOfferSearchPath({
            limit: CATEGORY_OFFER_BROWSE_LIMIT,
            page,
            regionCode: catalogCountry,
          }),
        ),
      );
    },
    queryKey: ["directory-offer-browse", env.apiUrl, catalogCountry],
    retry: false,
  });

  const retry = () => {
    void browseQuery.refetch();
  };
  /** Pull to refresh: re-read the list when this page reads it; settles when it is in. */
  const refresh = async () => {
    if (canFetch) await browseQuery.refetch();
  };

  if (!enabled) {
    return {
      error: null as Error | null,
      refresh,
      retry,
      status: "idle" as const,
      stores: null as readonly BrandDirectoryStore[] | null,
    };
  }

  if (browseQuery.isPending) {
    return {
      error: null as Error | null,
      refresh,
      retry,
      status: "loading" as const,
      stores: null as readonly BrandDirectoryStore[] | null,
    };
  }

  if (browseQuery.isError || !isOfferListResponse(browseQuery.data)) {
    return {
      error: browseQuery.error ?? new Error("Failed to load brands"),
      refresh,
      retry,
      status: "error" as const,
      stores: [] as readonly BrandDirectoryStore[],
    };
  }

  return {
    error: null as Error | null,
    refresh,
    retry,
    status: "ready" as const,
    stores: mapCatalogBrandsToDirectoryStores(
      filterCatalogItemsByRegion(mapOffersToCatalogBrands(browseQuery.data), catalogCountry),
    ),
  };
}
