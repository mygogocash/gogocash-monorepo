"use client";

import { useQuery } from "@tanstack/react-query";

import { MARKETS_OVERVIEW_KEY, loadMarketsOverview } from "./marketsApi";

/**
 * The Markets read for 1A and 1B. The switches are live state that another
 * Super Admin can change at any time, and each question is worded from them.
 * The admin's query client keeps a read for 2 minutes and does not read again
 * on mount (`lib/query/queryClient.ts`), so this read overrides both: every
 * visit reads the state again, as the classic Markets page does.
 *
 * `current` stays false until that read has answered (or failed) since this
 * page mounted. Until then the page draws no switch from the cache, so a
 * question can never be worded from a state another admin has since changed.
 */
export function useMarketsOverview() {
  const overview = useQuery({
    queryKey: MARKETS_OVERVIEW_KEY,
    queryFn: loadMarketsOverview,
    staleTime: 0,
    refetchOnMount: "always",
  });
  return { overview, current: overview.isFetchedAfterMount };
}
