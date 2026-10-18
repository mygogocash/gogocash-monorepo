import { useQuery } from "@tanstack/react-query";

import { isOfferListResponse, type OfferListResponse } from "@mobile/api/catalogTypes";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

import {
  buildOfferSearchPath,
  CATEGORY_OFFER_BROWSE_LIMIT,
} from "./searchResource";

/**
 * #438 — category detail browse must hit `/offer?category=…` (not home
 * `brandCatalog` page-1). Admin-assigned brands outside the first 20 global
 * offers were invisible until the user typed an exact name search.
 */
export function useCategoryOfferBrowse(category: string, enabled: boolean) {
  const env = getMobileEnv();
  const catalogCountry = useCatalogCountry();
  const sessionHydrated = useMobileSessionHydrated();
  const trimmedCategory = category.trim();
  const shouldFetch =
    enabled &&
    sessionHydrated &&
    trimmedCategory.length > 0 &&
    trimmedCategory.toLowerCase() !== "all";

  const browseQuery = useQuery<OfferListResponse, Error>({
    enabled: shouldFetch,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      return client.get<OfferListResponse>(
        buildOfferSearchPath({
          category: trimmedCategory,
          limit: CATEGORY_OFFER_BROWSE_LIMIT,
          page: 1,
          regionCode: catalogCountry,
        }),
      );
    },
    queryKey: ["category-offer-browse", trimmedCategory, env.apiUrl, catalogCountry],
    retry: false,
  });
  /** Pull to refresh: re-read this category's shops when the page reads them; settles when they are in. */
  const refetch = async () => {
    if (shouldFetch) await browseQuery.refetch();
  };

  if (!shouldFetch) {
    return {
      data: null as OfferListResponse | null,
      refetch,
      status: "idle" as const,
    };
  }

  if (browseQuery.isPending) {
    return {
      data: null as OfferListResponse | null,
      refetch,
      status: "loading" as const,
    };
  }

  if (browseQuery.isError || !isOfferListResponse(browseQuery.data)) {
    return {
      data: { data: [], limit: CATEGORY_OFFER_BROWSE_LIMIT, page: 1, total: 0, totalPages: 0 },
      refetch,
      status: "error" as const,
    };
  }

  return {
    data: browseQuery.data,
    refetch,
    status: "ready" as const,
  };
}
