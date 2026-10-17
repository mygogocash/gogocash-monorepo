import {
  useInfiniteQuery,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import { HOME_FEED_SNAPSHOT_TTL_MS, type HomeFeedResponse } from "@gogocash/contracts";
import type { HomeFeedEndReason } from "@gogocash/analytics-schema";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";
import { isHomeMoreFeedEnabled } from "@mobile/config/featureFlags";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { resolveApiCountryParam } from "@mobile/i18n/regionCatalogFilter";
import { useBangkokDayClock } from "@mobile/screens/v2/deals/useBangkokDayClock";

import { fetchHomeFeedPage, isHomeFeedLive, isHomeFeedOfflineError } from "./homeFeedApi";
import {
  HOME_FEED_MAX_PAGES,
  resolveHomeFeedView,
  reuseStableEntries,
  type HomeFeedEntry,
  type HomeFeedFooter,
  type HomeFeedStatus,
} from "./homeFeedModel";

/** Root of every feed query key: `['home-feed', apiUrl, region]`. */
export const HOME_FEED_QUERY_KEY_ROOT = ["home-feed"] as const;

export function homeFeedQueryKey(apiUrl: string, region: string) {
  return [...HOME_FEED_QUERY_KEY_ROOT, apiUrl, region] as const;
}

/**
 * Pull-to-refresh for the feed: drop every loaded page and start again at
 * page 1. `refetchQueries` on an infinite query would re-request every loaded
 * page instead, so I-home's pull-to-refresh calls this.
 */
export function resetHomeFeed(queryClient: QueryClient): Promise<void> {
  return queryClient.resetQueries({ queryKey: HOME_FEED_QUERY_KEY_ROOT });
}

export type HomeFeedState = {
  readonly status: HomeFeedStatus;
  readonly entries: readonly HomeFeedEntry[];
  readonly footer: HomeFeedFooter;
  readonly endReason: HomeFeedEndReason | null;
  readonly pagesLoaded: number;
  /** Bangkok-day "now" the expiry labels were computed with. */
  readonly now: number;
  /** Next page if one exists and nothing is in flight; a no-op otherwise. Stable identity. */
  readonly loadMore: () => void;
  /** Page 1 again after a first-page failure, else the failed next page. Stable identity. */
  readonly retry: () => void;
};

const NO_IDS: readonly string[] = [];
const NO_PAGES: readonly HomeFeedResponse[] = [];
const ID_SEPARATOR = "\u0000";

/**
 * "More from GoGoCash" data: `useInfiniteQuery` over the public feed, keyed
 * `['home-feed', apiUrl, region]` (a region change is a new query from page
 * 1). Off unless the client flag is on and the app reads the backend, so a
 * flag-off or fixtures build makes no request and renders nothing.
 */
export function useHomeFeed({
  excludeIds = NO_IDS,
}: {
  /** Ids already rendered higher on Home (Promotions coupons, Top Brands offers). */
  readonly excludeIds?: readonly string[];
} = {}): HomeFeedState {
  const env = useMemo(() => getMobileEnv(), []);
  const region = useCatalogCountry();
  const now = useBangkokDayClock();
  const live = isHomeFeedLive({
    accountDataSource: env.accountDataSource,
    apiUrl: env.apiUrl,
    flagEnabled: isHomeMoreFeedEnabled(),
  });
  const country = resolveApiCountryParam(region) ?? null;

  const query = useInfiniteQuery<
    HomeFeedResponse,
    Error,
    InfiniteData<HomeFeedResponse, string | null>,
    ReturnType<typeof homeFeedQueryKey>,
    string | null
  >({
    enabled: live,
    queryKey: homeFeedQueryKey(env.apiUrl, region),
    initialPageParam: null,
    queryFn: async ({ pageParam, signal }) => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new ApiError(
          "No mobile session store is available.",
          0,
          "SESSION_STORE_UNAVAILABLE",
        );
      }
      return fetchHomeFeedPage(client, { country, cursor: pageParam, signal });
    },
    getNextPageParam: (lastPage, allPages) =>
      allPages.length >= HOME_FEED_MAX_PAGES ? undefined : (lastPage.nextCursor ?? undefined),
    // Same freshness as the server snapshot; a focus or reconnect would
    // re-request every loaded page, so both wait for an explicit retry.
    staleTime: HOME_FEED_SNAPSHOT_TTL_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  // A caller passes a fresh array each render; the set only changes with its ids.
  const excludeKey = excludeIds.join(ID_SEPARATOR);
  const excludeSet = useMemo(
    () => new Set(excludeKey ? excludeKey.split(ID_SEPARATOR) : NO_IDS),
    [excludeKey],
  );
  const pages = query.data?.pages ?? NO_PAGES;
  const failure = query.error
    ? isHomeFeedOfflineError(query.error)
      ? ("offline" as const)
      : ("error" as const)
    : null;
  const view = useMemo(
    () =>
      resolveHomeFeedView({
        live,
        pages,
        // A retry in flight shows the shimmer again, not the stale error.
        firstPageError: pages.length === 0 && query.isError && !query.isFetching ? failure : null,
        nextPageError: pages.length > 0 && query.isFetchNextPageError ? failure : null,
        isFetchingNextPage: query.isFetchingNextPage,
        excludeIds: excludeSet,
        now,
      }),
    [
      excludeSet,
      failure,
      live,
      now,
      pages,
      query.isError,
      query.isFetching,
      query.isFetchNextPageError,
      query.isFetchingNextPage,
    ],
  );

  // Same entry objects across page appends, so memoised cards stay put.
  const stableEntriesRef = useRef<readonly HomeFeedEntry[]>([]);
  const entries = useMemo(() => {
    const stable = reuseStableEntries(stableEntriesRef.current, view.entries);
    stableEntriesRef.current = stable;
    return stable;
  }, [view.entries]);

  // Latest values for the stable callbacks below (the imperative handle keeps them).
  const latest = useRef({ query, view });
  latest.current = { query, view };

  const loadMore = useCallback(() => {
    const { query: current, view: currentView } = latest.current;
    if (!currentView.canLoadMore || current.isFetching) return;
    void current.fetchNextPage({ cancelRefetch: false });
  }, []);

  const retry = useCallback(() => {
    const { query: current } = latest.current;
    if (current.isFetching) return;
    if ((current.data?.pages.length ?? 0) === 0) {
      void current.refetch();
    } else {
      void current.fetchNextPage({ cancelRefetch: false });
    }
  }, []);

  // A page that added no card (fully deduped) fetches the next one, at most
  // HOME_FEED_MAX_AUTO_HOPS times in a row (the model decides).
  // Keyed on the page count too: TanStack can batch a fetch's "fetching" and
  // "success" notifications into one render, so `autoHop` and `isFetching`
  // alone may look unchanged after a hop lands and the next hop would stall.
  useEffect(() => {
    if (!view.autoHop || query.isFetching) return;
    void latest.current.query.fetchNextPage({ cancelRefetch: false });
  }, [view.autoHop, query.isFetching, pages.length]);

  return {
    status: view.status,
    entries,
    footer: view.footer,
    endReason: view.endReason,
    pagesLoaded: pages.length,
    now,
    loadMore,
    retry,
  };
}
