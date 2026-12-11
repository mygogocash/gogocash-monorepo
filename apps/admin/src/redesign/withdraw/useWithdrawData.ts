"use client";

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";

import { apiClient } from "@/lib/api";
import type { WithdrawQuery } from "@/types/api";

/** Every Withdraw query sits under this key, so one invalidation refreshes the page. */
const WITHDRAW_QUERY_KEY = ["admin", "withdraw"] as const;

/**
 * The overview frames (#3523). `enabled` is false for an admin with no
 * market in scope: the old page never asked the API for such an admin.
 * `refetchOnMount: "always"` reads it again each time a page opens, for the
 * Money overview, whose counts this page's own decisions change.
 */
export function useWithdrawSummary(
  market: string | undefined,
  enabled: boolean,
  refetchOnMount?: "always",
) {
  return useQuery({
    queryKey: [...WITHDRAW_QUERY_KEY, "summary", market ?? "all"],
    queryFn: () => apiClient.getWithdrawSummary(market),
    enabled,
    ...(refetchOnMount ? { refetchOnMount } : {}),
  });
}

/** One page of a list. The previous page stays on screen while the next loads. */
export function useWithdrawList(query: WithdrawQuery, enabled: boolean) {
  return useQuery({
    queryKey: [...WITHDRAW_QUERY_KEY, "list", query],
    queryFn: () => apiClient.getWithdraws(query),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/** Refreshes the frames, every list and every count after a decision. */
export function useRefreshWithdraw() {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: WITHDRAW_QUERY_KEY }),
    [queryClient],
  );
}
