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
      return client.get<OfferListResponse>(
        buildOfferSearchPath({
          limit: CATEGORY_OFFER_BROWSE_LIMIT,
          page: 1,
          regionCode: catalogCountry,
        }),
      );
    },
    queryKey: ["directory-offer-browse", env.apiUrl, catalogCountry],
    retry: false,
  });

  const retry = () => {
    void browseQuery.refetch();
  };

  if (!enabled) {
    return {
      error: null as Error | null,
      retry,
      status: "idle" as const,
      stores: null as readonly BrandDirectoryStore[] | null,
    };
  }

  if (browseQuery.isPending) {
    return {
      error: null as Error | null,
      retry,
      status: "loading" as const,
      stores: null as readonly BrandDirectoryStore[] | null,
    };
  }

  if (browseQuery.isError || !isOfferListResponse(browseQuery.data)) {
    return {
      error: browseQuery.error ?? new Error("Failed to load brands"),
      retry,
      status: "error" as const,
      stores: [] as readonly BrandDirectoryStore[],
    };
  }

  return {
    error: null as Error | null,
    retry,
    status: "ready" as const,
    stores: mapCatalogBrandsToDirectoryStores(
      filterCatalogItemsByRegion(mapOffersToCatalogBrands(browseQuery.data), catalogCountry),
    ),
  };
}
