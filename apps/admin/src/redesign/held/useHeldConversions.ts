"use client";

import { useQuery } from "@tanstack/react-query";

import { listHeldConversions } from "@/lib/api/moneyOperationsApi";

/** The classic Held panel's key (#2889), so both pages share one cache entry. */
const HELD_QUERY_KEY = ["money-operations", "held-conversions"] as const;

/**
 * The held list for page 17 (#4202): at most 500 rows in the server's order.
 * Off for an admin outside head office, because the API answers only head
 * office. No retry, so a failed read shows "Could not load" at once.
 */
export function useHeldConversions(enabled: boolean) {
  return useQuery({
    queryKey: HELD_QUERY_KEY,
    queryFn: listHeldConversions,
    enabled,
    retry: false,
  });
}
