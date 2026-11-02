import { queryOptions } from "@tanstack/react-query";

import { apiClient } from "@/lib/api";
import { getProductAccessSummary } from "@/lib/api/adminV2SharedApi";

import {
  COUNTRIES_KEY,
  PRODUCT_ACCESS_KEY,
  REACH_KEY,
} from "./productAccessModel";

/**
 * The page's reads, shared by the page (on mount) and the 1B question (on
 * every opening), so both ask the server the same way. None retries: the
 * app's client retries a 5xx three times with backoff, and these answer at
 * once.
 */

/** Each product's mode and list count, and the GoGoCompare API brake. */
export const accessRead = queryOptions({
  queryKey: PRODUCT_ACCESS_KEY,
  queryFn: () => apiClient.getProductAccess(),
  retry: false,
});

/** The countries where each product is on (Markets owns them). */
export const countriesRead = queryOptions({
  queryKey: COUNTRIES_KEY,
  queryFn: () => apiClient.getAppChrome(),
  retry: false,
});

/** The "Members it reaches" count (BE-02, #4906). */
export const reachRead = queryOptions({
  queryKey: REACH_KEY,
  queryFn: () => getProductAccessSummary(),
  retry: false,
});

export type ReachReply = Awaited<ReturnType<typeof getProductAccessSummary>>;
