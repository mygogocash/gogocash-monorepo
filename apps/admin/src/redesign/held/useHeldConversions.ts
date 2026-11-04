"use client";

import { useQuery } from "@tanstack/react-query";

import { listHeldConversionsForReview } from "@/lib/api/moneyOperationsApi";

import { CLASSIC_HELD_LIST_KEY } from "./heldModel";

/**
 * Page 17's own key (#5185). Its list carries the Review panel's facts (the
 * member's full user ID, the username and the click proof), so it never
 * shares the classic panel's entry, whose plain list must stay without them.
 */
const HELD_REVIEW_LIST_KEY = [...CLASSIC_HELD_LIST_KEY, "review"] as const;

/**
 * The held list for page 17 (#4202): at most 500 rows in the server's order,
 * each with its member, D3 name and click proof (#5185, `include_review`).
 * Off for an admin outside head office, because the API answers only head
 * office. No retry, so a failed read shows "Could not load" at once.
 */
export function useHeldConversions(enabled: boolean) {
  return useQuery({
    queryKey: HELD_REVIEW_LIST_KEY,
    queryFn: listHeldConversionsForReview,
    enabled,
    retry: false,
  });
}
