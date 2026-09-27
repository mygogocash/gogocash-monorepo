import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { buildFeaturedSearchPath } from "@mobile/account/searchResource";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";

import {
  featuredTermsFromResponse,
  resolveSearchSuggestionTerms,
  type SearchSuggestionSource,
} from "./searchV2Model";

/**
 * useFeaturedSearchTerms with the source flag Decision D5 needs. Same request,
 * same query key ("featured-search-terms") and same fallback chain, so it
 * shares the cache with Home and legacy search; it only also reports whether
 * the terms are the admin's curated list or the cashback-ranked fallback.
 */
export function useSearchSuggestionTerms(fallbackTerms: readonly string[]): {
  readonly terms: string[];
  readonly source: SearchSuggestionSource;
} {
  const env = useMemo(() => getMobileEnv(), []);
  const shouldFetch = env.accountDataSource === "backend";

  const featuredQuery = useQuery<unknown, Error>({
    enabled: shouldFetch,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      return client.get<unknown>(buildFeaturedSearchPath());
    },
    queryKey: ["featured-search-terms", env.apiUrl],
    retry: false,
  });

  const featuredData = featuredQuery.data;
  const featuredFailed = featuredQuery.isError;
  const backendTerms = useMemo(
    () => (shouldFetch && !featuredFailed ? featuredTermsFromResponse(featuredData) : null),
    [featuredData, featuredFailed, shouldFetch],
  );

  return useMemo(
    () =>
      resolveSearchSuggestionTerms({
        allowFixtureFallback: !shouldFetch,
        backendTerms,
        fallbackTerms,
      }),
    [backendTerms, fallbackTerms, shouldFetch],
  );
}
