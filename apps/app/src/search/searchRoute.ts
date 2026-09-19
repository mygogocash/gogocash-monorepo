/**
 * UX-03 — the one search route/query contract.
 *
 * Deep links (`/search?q=…`), submit-sync (`setParams`) and the desktop
 * redirect all speak the same param, so a query survives navigation instead
 * of evaporating at a surface boundary. expo-router already URI-decodes
 * params; this layer only normalizes and guards malformed shapes.
 */
import { normalizeSearchQuery } from "@mobile/search/searchHistoryCore";

export const SEARCH_ROUTE_PATHNAME = "/search";
export const SEARCH_QUERY_PARAM_KEY = "q";

/**
 * Route `q` is `string | string[] | undefined` by expo-router contract, but
 * anything can arrive from a hand-built link — take the first string value,
 * normalize, and fall back to no query rather than crashing.
 */
export function parseSearchRouteQuery(param: unknown): string {
  const first = Array.isArray(param) ? param[0] : param;
  if (typeof first !== "string") {
    return "";
  }
  return normalizeSearchQuery(first);
}

/** Shareable href for a term; empty queries stay on the bare route. */
export function buildSearchRouteHref(query: string): string {
  const normalized = normalizeSearchQuery(query);
  if (!normalized) {
    return SEARCH_ROUTE_PATHNAME;
  }
  return `${SEARCH_ROUTE_PATHNAME}?${SEARCH_QUERY_PARAM_KEY}=${encodeURIComponent(normalized)}`;
}
