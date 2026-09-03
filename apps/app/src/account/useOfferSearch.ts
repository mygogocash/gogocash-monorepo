import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { type OfferListResponse } from "@mobile/api/catalogTypes";
import { buildOfferSearchPath } from "@mobile/account/searchResource";
import { resolveOfferSearchResult } from "@mobile/account/resolveOfferSearchResult";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

export type OfferSearchMatch = {
  readonly brand: string;
  readonly cashback: string;
  readonly href?: string;
  readonly id?: string;
  readonly logoBackground: string;
  readonly logoText: string;
  readonly logoTextColor: string;
  readonly logoUri?: string;
};

export function useOfferSearch(query: string) {
  const env = useMemo(() => getMobileEnv(), []);
  const catalogCountry = useCatalogCountry();
  const sessionHydrated = useMobileSessionHydrated();
  const trimmed = query.trim();
  const shouldSearch =
    env.accountDataSource === "backend" && sessionHydrated && trimmed.length > 0;

  const searchQuery = useQuery<OfferListResponse, Error>({
    enabled: shouldSearch,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      return client.get<OfferListResponse>(
        buildOfferSearchPath({ limit: 20, page: 1, query: trimmed, regionCode: catalogCountry }),
      );
    },
    queryKey: ["offer-search", trimmed, env.apiUrl, catalogCountry],
    /*
     * 2026-09-03 — was `retry: false`, which made ONE transient failure
     * terminal for that query string: react-query caches the error against the
     * key, so retyping the same word returned the cached failure and the member
     * saw a dead search that "never worked for that brand". A single retry
     * covers the common flaky-network case; more would delay the error state
     * long enough to read as a hang.
     */
    retry: 1,
  });

  if (env.accountDataSource === "backend" && trimmed.length > 0 && !sessionHydrated) {
    return { matches: [], status: "loading" as const };
  }

  return resolveOfferSearchResult(query, env.accountDataSource, searchQuery, catalogCountry);
}
