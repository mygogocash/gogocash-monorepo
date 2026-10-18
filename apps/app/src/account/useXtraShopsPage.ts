import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

import { mapExploreShopsToDirectoryStores, type ExploreShopRow } from "./exploreShopsResource";
import { buildXtraShopsPagePath } from "./xtraShopsPagePath";

type ExploreShopsPage = { data?: ExploreShopRow[]; total?: number; totalPages?: number };

function isExploreShopsPage(value: unknown): value is ExploreShopsPage {
  return typeof value === "object" && value !== null && Array.isArray((value as ExploreShopsPage).data);
}

/**
 * One page of every Xtra shop, searched and sorted by the server (owner,
 * 2026-10-11: the shop page lists shops only — all of them, not the first 40).
 * A new page or search shows loading, never the last answer's shops.
 */
export function useXtraShopsPage({ enabled, page, query, sort }: { enabled: boolean; page: number; query: string; sort: string }) {
  const env = getMobileEnv();
  const catalogCountry = useCatalogCountry();
  const sessionHydrated = useMobileSessionHydrated();
  const queryClient = useQueryClient();
  const path = buildXtraShopsPagePath({ page, query, regionCode: catalogCountry, sort });
  const pageQuery = useQuery<ExploreShopsPage, Error>({
    enabled: enabled && sessionHydrated,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      return client.get<ExploreShopsPage>(path);
    },
    queryKey: ["xtra-shops-page", env.apiUrl, path],
    retry: false,
  });
  // Reloads the page in view (and marks the rest stale); a switched-off page asks nothing.
  const retry = () => {
    void queryClient.invalidateQueries({ queryKey: ["xtra-shops-page"] });
  };
  /** Pull to refresh: the same reload, settling once the page in view is read again. */
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["xtra-shops-page"] });
  const empty = { refresh, retry, stores: [] as readonly BrandDirectoryStore[], total: 0, totalPages: 0 };

  if (!enabled) return { ...empty, status: "idle" as const };
  if (pageQuery.isPending) return { ...empty, status: "loading" as const };
  if (pageQuery.isError || !isExploreShopsPage(pageQuery.data)) return { ...empty, status: "error" as const };
  return {
    refresh,
    retry,
    status: "ready" as const,
    stores: mapExploreShopsToDirectoryStores(pageQuery.data),
    total: pageQuery.data.total ?? 0,
    totalPages: pageQuery.data.totalPages ?? 0,
  };
}
