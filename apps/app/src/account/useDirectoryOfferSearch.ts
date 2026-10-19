import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { mapOffersToCatalogBrands } from "@mobile/api/catalogMapper";
import { isOfferListResponse, type OfferListResponse } from "@mobile/api/catalogTypes";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { getMobileEnv } from "@mobile/config/env";
import { filterCatalogItemsByRegion } from "@mobile/i18n/regionCatalogFilter";
import { SEARCH_DEBOUNCE_MS, useDebouncedValue } from "@mobile/hooks/useDebouncedValue";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

import { buildOfferSearchPath } from "./searchResource";
import { mapCatalogBrandsToDirectoryStores } from "./directoryCatalogResource";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

export function useDirectoryOfferSearch(query: string, enabled: boolean) {
  const env = getMobileEnv();
  const catalogCountry = useCatalogCountry();
  const sessionHydrated = useMobileSessionHydrated();
  const trimmed = query.trim();
  // One request per pause in typing, not per keystroke; clearing the field
  // takes effect at once.
  const debounced = useDebouncedValue(trimmed, SEARCH_DEBOUNCE_MS);
  const term = trimmed.length === 0 ? "" : debounced;
  const shouldFetch = enabled && sessionHydrated && term.length > 0;

  const searchQuery = useQuery<OfferListResponse, Error>({
    enabled: shouldFetch,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      return client.get<OfferListResponse>(
        buildOfferSearchPath({ limit: 80, page: 1, query: term, regionCode: catalogCountry }),
      );
    },
    // The last results stay up while the next term loads, instead of a spinner per pause.
    placeholderData: keepPreviousData,
    queryKey: ["directory-offer-search", term, env.apiUrl, catalogCountry],
    retry: false,
  });

  if (!shouldFetch) {
    return { status: "idle" as const, stores: null as readonly BrandDirectoryStore[] | null };
  }

  if (searchQuery.isPending) {
    return { status: "loading" as const, stores: null as readonly BrandDirectoryStore[] | null };
  }

  if (searchQuery.isError || !isOfferListResponse(searchQuery.data)) {
    return { status: "error" as const, stores: [] as readonly BrandDirectoryStore[] };
  }

  return {
    status: "ready" as const,
    stores: mapCatalogBrandsToDirectoryStores(
      filterCatalogItemsByRegion(mapOffersToCatalogBrands(searchQuery.data), catalogCountry),
    ),
  };
}
