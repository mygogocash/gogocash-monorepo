import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { resolveLiveBrandCards } from "@mobile/account/brandCatalogResource";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveCategoryDirectoryCards } from "@mobile/account/directoryCatalogResource";
import { usePublicCatalogPullToRefresh } from "@mobile/account/usePublicCatalogPullToRefresh";
import {
  orderPopularSearchTerms,
  rankPopularLiveBrandTerms,
  resolveSearchSuggestionItem,
} from "@mobile/account/searchSuggestionResource";
import { useOfferSearch } from "@mobile/account/useOfferSearch";
import {
  trackSearchOpen,
  trackSearchSubmit,
  trackSearchSubmitted,
} from "@mobile/analytics/events";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import {
  SearchPillV2,
  ShopsV2PinnedHeader,
  V2HeaderCircleButton,
} from "@mobile/components/v2/shops/SearchPillV2";
import { usePublicCouponCounts } from "@mobile/components/v2/shops/usePublicCouponCounts";
import {
  webCategoryDirectory,
  webHomePromoSections,
  webHomeSearchPlaceholder,
} from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import {
  clearSearchHistory,
  normalizeSearchQuery,
  readSearchHistory,
  recordSearchQuery,
  removeSearchHistoryItem,
} from "@mobile/search/searchHistory";
import { dedupeSearchTerms } from "@mobile/search/searchHistoryCore";
import { SEARCH_QUERY_PARAM_KEY, parseSearchRouteQuery } from "@mobile/search/searchRoute";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { ChevronLeft } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { SearchV2Landing } from "./SearchV2Landing";
import { SearchV2Results } from "./SearchV2Results";
import {
  buildSearchCategoryItems,
  resolveSearchPhase,
  SEARCH_SUGGESTION_CHIP_PREVIEW,
  selectSuggestionRows,
  suggestionHeading,
} from "./searchV2Model";
import { useSearchSuggestionTerms } from "./useSearchSuggestionTerms";

const MOBILE_SEARCH_PLACEHOLDER = "Search brands";
/** Tablet band: keep rows and chips at a readable measure. */
const CONTENT_MAX_WIDTH = 720;

/**
 * v2 /search (GoFood Search tab and results; spec item "/search — Search").
 *
 * Mobile and tablet only: useCustomerShellVariant() is "legacy" at desktop
 * widths, where CustomerSearchScreen still redirects to Home with the query.
 * Behaviour kept from the legacy screen: the ?q= param seeds and follows the
 * field; search_open fires once per mount; search_submit fires when results
 * resolve (bounded metadata, never the raw term); an explicit submission syncs
 * the URL in place and is the only thing that writes search history.
 */
export function SearchV2Screen() {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const region = useCatalogCountry();
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const searchOpenTrackedRef = useRef(false);
  const searchSubmitTrackedKeyRef = useRef<string | null>(null);
  const params = useLocalSearchParams<{ q?: string | string[] }>();
  const paramQuery = parseSearchRouteQuery(params.q);
  const [query, setQuery] = useState(paramQuery);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);

  const brandCatalogResource = useCustomerAccountResource({
    fixtureData: webHomePromoSections,
    resourceId: "brandCatalog",
  });
  const categoryResource = useCustomerAccountResource({
    fixtureData: webCategoryDirectory.cards,
    resourceId: "categoryList",
  });
  const couponCounts = usePublicCouponCounts();
  const { onRefresh: onPullToRefresh, refreshing } = usePublicCatalogPullToRefresh({
    includeOfferSearch: true,
  });

  const liveCards = useMemo(
    () => resolveLiveBrandCards(brandCatalogResource.source, brandCatalogResource.data, [], region),
    [brandCatalogResource.source, brandCatalogResource.data, region],
  );
  // Same chain as legacy: curated featured terms → live catalog ranked by
  // cashback → fixtures (fixtures mode only). The v2 hook also says which one.
  const liveFallbackTerms = useMemo(() => rankPopularLiveBrandTerms(liveCards), [liveCards]);
  const suggestions = useSearchSuggestionTerms(liveFallbackTerms);
  const popularOrderVariant = useUiFlag<"control" | "test">(
    "home-search-popular-order-v1",
    "control",
    ["control", "test"],
  );
  const suggestionTerms = useMemo(
    () => orderPopularSearchTerms(suggestions.terms, popularOrderVariant),
    [popularOrderVariant, suggestions.terms],
  );
  const heading = suggestionHeading(suggestions.source, tc);
  const allSuggestionTerms = useMemo(() => dedupeSearchTerms(suggestionTerms), [suggestionTerms]);

  const fallbackTint = pickThemed(colors, colors.fieldMuted, colors.field);
  const { rows: suggestionRows, chipTerms } = useMemo(
    () =>
      selectSuggestionRows(suggestionTerms, (term) =>
        resolveSearchSuggestionItem(term, liveCards, fallbackTint),
      ),
    [fallbackTint, liveCards, suggestionTerms],
  );
  const landingChips = showAllSuggestions
    ? chipTerms
    : chipTerms.slice(0, SEARCH_SUGGESTION_CHIP_PREVIEW);
  const showSeeAll = !showAllSuggestions && chipTerms.length > SEARCH_SUGGESTION_CHIP_PREVIEW;

  const categoryCards = useMemo(() => {
    // Backend mode: never flash the fixture categories while the list loads.
    if (categoryResource.source === "backend" && categoryResource.data == null) return [];
    return resolveCategoryDirectoryCards(
      categoryResource.source,
      categoryResource.data,
      webCategoryDirectory.cards,
    );
  }, [categoryResource.data, categoryResource.source]);
  const categoryItems = useMemo(
    () => buildSearchCategoryItems(categoryCards, tc),
    [categoryCards, tc],
  );

  const trimmedQuery = normalizeSearchQuery(query);
  const hasQuery = trimmedQuery.length > 0;
  const { matches, status, hasMore = false } = useOfferSearch(trimmedQuery);

  useEffect(() => {
    setQuery(paramQuery);
  }, [paramQuery]);

  useEffect(() => {
    let active = true;
    void readSearchHistory().then((history) => {
      if (active) {
        setRecentSearches(history);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Mobile parity for DesktopHeaderSearch's search_open: opening the dedicated
  // search surface is the "search opened" signal, fired once. This screen only
  // mounts below the desktop breakpoint (desktop redirects home in legacy).
  useEffect(() => {
    if (searchOpenTrackedRef.current) {
      return;
    }
    searchOpenTrackedRef.current = true;
    trackSearchOpen(null, { source: "mobile_search" });
  }, []);

  // Results-resolved signal (UX-06-AC01) — bounded metadata only (no raw
  // term). Explicit submissions emit trackSearchSubmitted in commitSearch.
  useEffect(() => {
    if (!hasQuery || status === "loading") {
      return;
    }
    const key = `${trimmedQuery}|${status}|${matches.length}`;
    if (searchSubmitTrackedKeyRef.current === key) {
      return;
    }
    searchSubmitTrackedKeyRef.current = key;
    trackSearchSubmit(null, {
      source: "mobile_search",
      resultCount: matches.length,
      hasResults: matches.length > 0,
      queryLength: trimmedQuery.length,
    });
  }, [hasQuery, matches.length, status, trimmedQuery]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/" as never);
  }, [router]);

  const commitSearch = useCallback(
    async (nextQuery: string) => {
      const normalized = normalizeSearchQuery(nextQuery);
      if (!normalized) {
        return;
      }
      setQuery(normalized);
      trackSearchSubmitted(null, {
        source: "mobile_search",
        queryLength: normalized.length,
      });
      // One explicit submission syncs the URL in place (no push per keystroke).
      router.setParams({ [SEARCH_QUERY_PARAM_KEY]: normalized });
      const history = await recordSearchQuery(normalized);
      setRecentSearches(history);
    },
    [router],
  );

  const handleSubmit = useCallback(() => {
    void commitSearch(query);
  }, [commitSearch, query]);

  const handleSelectTerm = useCallback(
    (term: string) => {
      void commitSearch(term);
    },
    [commitSearch],
  );

  const handleClearHistory = useCallback(() => {
    void clearSearchHistory().then(() => setRecentSearches([]));
  }, []);

  const handleRemoveRecent = useCallback((term: string) => {
    void removeSearchHistoryItem(term).then(setRecentSearches);
  }, []);

  const handleRetry = useCallback(() => {
    // The hook exposes no refetch: re-run only the search on screen (type
    // "active"), never every cached term under the "offer-search" prefix.
    void queryClient.refetchQueries({ queryKey: ["offer-search"], type: "active" });
  }, [queryClient]);

  const handleRefresh = useCallback(() => {
    // publicCoupons is not in the public-catalog refetch set.
    void couponCounts.retry();
    void onPullToRefresh();
  }, [couponCounts, onPullToRefresh]);

  return (
    <View style={[styles.screen, { backgroundColor: surfaces.page }]} testID="search-v2-screen">
      <ShopsV2PinnedHeader
        leading={
          <V2HeaderCircleButton
            accessibilityLabel={tc("Back")}
            icon={ChevronLeft}
            onPress={handleBack}
            testID="search-v2-back"
          />
        }
        testID="search-v2-header"
      >
        <SearchPillV2
          accessibilityLabel={tc(webHomeSearchPlaceholder)}
          autoFocus
          onChangeText={setQuery}
          onClear={() => setQuery("")}
          onSubmitEditing={handleSubmit}
          placeholder={tc(MOBILE_SEARCH_PLACEHOLDER)}
          testID="mobile-search-input"
          value={query}
        />
      </ShopsV2PinnedHeader>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + v2Space.xl }]}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            onRefresh={handleRefresh}
            refreshing={refreshing}
            tintColor={colors.primaryDark}
          />
        }
        showsVerticalScrollIndicator={false}
        testID="search-v2-scroll"
      >
        {hasQuery ? (
          <SearchV2Results
            couponCounts={couponCounts.counts}
            hasMore={hasMore}
            matches={matches}
            onRetry={handleRetry}
            onSelectSuggestion={handleSelectTerm}
            phase={resolveSearchPhase(status, matches.length)}
            queryLength={trimmedQuery.length}
            suggestionHeading={heading}
            suggestionTerms={allSuggestionTerms}
          />
        ) : (
          <SearchV2Landing
            categoryItems={categoryItems}
            onClearHistory={handleClearHistory}
            onRemoveRecent={handleRemoveRecent}
            onSelectRecent={handleSelectTerm}
            onSelectSuggestion={handleSelectTerm}
            onShowAll={() => setShowAllSuggestions(true)}
            recentSearches={recentSearches}
            showSeeAll={showSeeAll}
            suggestionChips={landingChips}
            suggestionHeading={heading}
            suggestionRows={suggestionRows}
          />
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    alignSelf: "center",
    width: "100%",
    maxWidth: CONTENT_MAX_WIDTH,
    paddingTop: v2Space.md,
  },
});
