import type { ResolvedSearchSuggestionItem } from "@mobile/account/searchSuggestionResource";
import { isFeaturedSearchResponse, resolveFeaturedSearchTerms } from "@mobile/account/useFeaturedSearch";
import type { OfferSearchMatch } from "@mobile/account/useOfferSearch";
import type { CategoryCircleItem } from "@mobile/components/v2/shops/CategoryCircle";
import {
  shopCountLabel,
  type ShopListStore,
  type ShopListTranslate,
} from "@mobile/components/v2/shops/shopListV2Model";
import { excludeTrendingFromGrid } from "@mobile/screens/search/searchGridTerms";
import { dedupeSearchTerms } from "@mobile/search/searchHistoryCore";

/*
 * Pure model for the v2 /search screen (GoFood Search tab, spec item
 * "/search — Search" in shops-gofood-research.json). Everything is derived from
 * data the legacy screen already loads: the admin featured terms, the live
 * brand catalog, the offer search and search history. No popularity, trending
 * or rating claim is made that the data cannot back.
 */

/* --------------------------------------------------- suggestion source (D5) */

/**
 * Where the suggestion terms came from:
 * - `featured`: the admin's curated list (GET /offer/search/featured);
 * - `cashbackRank`: the rankPopularLiveBrandTerms fallback (live catalog by rate);
 * - `fixture`: fixtures-mode stand-in for the curated list (never in backend mode);
 * - `none`: nothing to suggest.
 */
export type SearchSuggestionSource = "featured" | "cashbackRank" | "fixture" | "none";

/**
 * resolveFeaturedSearchTerms (same chain, same caps) plus the source flag the
 * v2 heading needs. The legacy hook returns bare strings, which cannot tell a
 * curated list from the cashback ranking.
 */
export function resolveSearchSuggestionTerms({
  allowFixtureFallback = true,
  backendTerms,
  fallbackTerms,
}: {
  readonly allowFixtureFallback?: boolean;
  readonly backendTerms: readonly string[] | null;
  readonly fallbackTerms?: readonly string[];
}): { readonly terms: string[]; readonly source: SearchSuggestionSource } {
  const terms = resolveFeaturedSearchTerms({ allowFixtureFallback, backendTerms, fallbackTerms });
  if (terms.length === 0) return { source: "none", terms };
  if (dedupeSearchTerms([...(backendTerms ?? [])]).length > 0) return { source: "featured", terms };
  if (dedupeSearchTerms([...(fallbackTerms ?? [])]).length > 0) {
    return { source: "cashbackRank", terms };
  }
  return { source: "fixture", terms };
}

/** Admin terms from a featured-search payload, or null when it is not one. */
export function featuredTermsFromResponse(payload: unknown): string[] | null {
  if (!isFeaturedSearchResponse(payload)) return null;
  return (payload.data ?? [])
    .map((row) => (typeof row?.term === "string" ? row.term.trim() : ""))
    .filter(Boolean);
}

/**
 * Decision D5: "Trending searches" (owner, 2026-09-27; was "Popular
 * searches") only when a person chose the terms on the admin featured-search
 * endpoint (the fixture list stands in for that list in demo mode); "Highest
 * cashback" when they are the catalog ranked by rate, which is exactly what
 * that list is. A cashback ranking is never called trending.
 */
export function suggestionHeading(
  source: SearchSuggestionSource,
  tc: ShopListTranslate,
): string | null {
  if (source === "none") return null;
  return source === "cashbackRank" ? tc("Highest cashback") : tc("Trending searches");
}

/* ------------------------------------------------------- rows and chips */

/** Owner spec 2026-08-06: five suggestion rows (was SearchTrendingBrands). */
export const SEARCH_SUGGESTION_ROW_LIMIT = 5;
/** Suggestion chips shown before "See all" on the landing. */
export const SEARCH_SUGGESTION_CHIP_PREVIEW = 8;

export type SearchSuggestionRow = {
  readonly term: string;
  readonly item: ResolvedSearchSuggestionItem;
};

/**
 * The first `limit` terms that resolve to a real shop become compact rows; the
 * rest become search chips. The chips exclude the row terms exactly as the
 * legacy grid excluded the trending rows (excludeTrendingFromGrid), so one
 * brand never shows twice. A term with no shop behind it (an admin keyword
 * like "flights") stays a chip that runs the search instead of linking to a
 * guessed /shop/{slug}.
 */
export function selectSuggestionRows(
  terms: readonly string[],
  resolve: (term: string) => ResolvedSearchSuggestionItem,
  limit: number = SEARCH_SUGGESTION_ROW_LIMIT,
): { readonly rows: SearchSuggestionRow[]; readonly chipTerms: string[] } {
  const unique = dedupeSearchTerms(terms);
  const rows: SearchSuggestionRow[] = [];
  for (const term of unique) {
    if (rows.length >= limit) break;
    const item = resolve(term);
    if (item.href) rows.push({ term, item });
  }
  return {
    rows,
    chipTerms: excludeTrendingFromGrid(
      unique,
      rows.map((row) => row.term),
    ),
  };
}

export function mapSuggestionItemToStore(item: ResolvedSearchSuggestionItem): ShopListStore {
  return {
    brand: item.brand,
    cashback: item.cashback,
    category: item.category,
    href: item.href,
    logoUri: item.logoUri,
    tint: item.logoBackground,
  };
}

export function mapOfferSearchMatchToStore(match: OfferSearchMatch): ShopListStore {
  return {
    brand: match.brand,
    cashback: match.cashback,
    category: match.category,
    expireInDays: match.expireInDays,
    href: match.href,
    id: match.id,
    logoUri: match.logoUri,
    showGrabCoupon: match.showGrabCoupon,
    tint: match.logoBackground,
  };
}

/* -------------------------------------------------------------- results */

export type SearchResultsPhase = "loading" | "error" | "empty" | "results";

export function resolveSearchPhase(
  status: "error" | "loading" | "ready",
  matchCount: number,
): SearchResultsPhase {
  if (status === "loading") return "loading";
  if (status === "error") return "error";
  return matchCount > 0 ? "results" : "empty";
}

/**
 * "{n} shops" only when every match is on screen. The live search returns one
 * page of 20; when the server holds more, the loaded count would understate
 * the catalogue, so no count is claimed at all.
 */
export function searchResultCountLabel(
  count: number,
  hasMore: boolean,
  tc: ShopListTranslate,
): string | null {
  if (hasMore || count <= 0) return null;
  return shopCountLabel(count, tc);
}

/** Same English as the legacy chip's label, now a translatable template. */
export function removeRecentSearchLabel(term: string, tc: ShopListTranslate): string {
  return tc("Remove {term} from recent searches", { term });
}

/* ----------------------------------------------------------- categories */

type SearchCategoryCard = {
  readonly title: string;
  readonly iconKey?: string;
  readonly imageUri?: string;
  readonly href?: string;
};

/**
 * "Browse by category" circles (GoFood "Explore by cuisine" under the search).
 * Decision D2: each pushes /category/{encodeURIComponent(name)}; "All" is not a
 * category page.
 */
export function buildSearchCategoryItems(
  cards: readonly SearchCategoryCard[],
  tc: ShopListTranslate,
): CategoryCircleItem[] {
  return cards
    .filter((card) => card.title.trim() && card.title !== "All")
    .map((card) => ({
      id: card.title,
      label: tc(card.title),
      iconKey: card.iconKey,
      imageUri: card.imageUri,
      href: `/category/${encodeURIComponent(card.title)}`,
      testID: `search-v2-category-${card.title}`,
    }));
}
