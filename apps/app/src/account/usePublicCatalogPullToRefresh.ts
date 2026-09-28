import { useCallback, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { refetchPublicCatalogResources } from "@mobile/account/accountResourcePrefetch";
import { invalidateCustomerWalletQueries } from "@mobile/account/invalidateCustomerWalletQueries";
import { getMobileEnv } from "@mobile/config/env";
import { FLASH_SALE_STALE_MS } from "@mobile/screens/home/flashSale/useFlashSale";

type PublicCatalogPullToRefreshOptions = {
  /** Also refetch active GET /offer search queries (search screen). */
  includeOfferSearch?: boolean;
  /** Home v2 also presents authenticated wallet amounts. */
  includeWallet?: boolean;
  /**
   * Home v2 engagement surfaces (plan 2026-09-27-v2-engagement): Daily
   * Rewards, the More feed, Flash Sale and the floating widget. Opt-in, so a
   * pull on another screen never resets Home's feed behind it.
   */
  includeHomeEngagement?: boolean;
};

/** Roots re-read in place: `['daily-checkin']`, `['flash-sale']`, `['floating-widget']`. */
const HOME_ENGAGEMENT_REFETCH_ROOTS = [
  ["daily-checkin"],
  ["flash-sale"],
  ["floating-widget"],
] as const;

function refetchHomeEngagement(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    // The feed starts over at page 1: re-fetching an infinite query would
    // re-request every loaded page (useHomeFeed's resetHomeFeed contract).
    queryClient.resetQueries({ queryKey: ["home-feed"] }),
    ...HOME_ENGAGEMENT_REFETCH_ROOTS.map((queryKey) =>
      queryClient.refetchQueries({
        queryKey: [...queryKey],
        type: "active",
        predicate: (query) => queryKey[0] !== "flash-sale" ||
          Date.now() - query.state.dataUpdatedAt >= FLASH_SALE_STALE_MS,
      }, { cancelRefetch: false }),
    ),
  ]);
}

export function usePublicCatalogPullToRefresh(
  options: PublicCatalogPullToRefreshOptions = {},
) {
  const queryClient = useQueryClient();
  const env = getMobileEnv();
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlightRef = useRef(false);
  const includeOfferSearch = options.includeOfferSearch ?? false;
  const includeWallet = options.includeWallet ?? false;
  const includeHomeEngagement = options.includeHomeEngagement ?? false;

  const onRefresh = useCallback(async () => {
    if (refreshInFlightRef.current) {
      return;
    }

    refreshInFlightRef.current = true;
    setRefreshing(true);
    try {
      await Promise.all([
        refetchPublicCatalogResources(
          queryClient,
          env.apiUrl,
          env.accountDataSource,
        ),
        ...(includeWallet
          ? [invalidateCustomerWalletQueries(queryClient)]
          : []),
        ...(includeHomeEngagement ? [refetchHomeEngagement(queryClient)] : []),
      ]);

      if (includeOfferSearch) {
        await queryClient.refetchQueries({
          queryKey: ["offer-search"],
          type: "active",
        });
      }
    } catch (error) {
      console.warn("[usePublicCatalogPullToRefresh] refresh failed", error);
    } finally {
      refreshInFlightRef.current = false;
      setRefreshing(false);
    }
  }, [
    env.accountDataSource,
    env.apiUrl,
    includeHomeEngagement,
    includeOfferSearch,
    includeWallet,
    queryClient,
  ]);

  return { onRefresh, refreshing };
}
