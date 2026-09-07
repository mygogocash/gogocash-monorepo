import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { resolveLiveBrandCards } from "@mobile/account/brandCatalogResource";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { usePublicCatalogPullToRefresh } from "@mobile/account/usePublicCatalogPullToRefresh";
import {
  orderPopularSearchTerms,
  rankPopularLiveBrandTerms,
  resolveSearchSuggestionItem,
} from "@mobile/account/searchSuggestionResource";
import { useFeaturedSearchTerms } from "@mobile/account/useFeaturedSearch";
import { useOfferSearch } from "@mobile/account/useOfferSearch";
import { trackSearchOpen, trackSearchSubmit } from "@mobile/analytics/events";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import { getResponsiveHomeLayoutMetrics, webHomePromoSections } from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import {
  clearSearchHistory,
  normalizeSearchQuery,
  readSearchHistory,
  recordSearchQuery,
  removeSearchHistoryItem,
} from "@mobile/search/searchHistory";
import { dedupeSearchTerms } from "@mobile/search/searchHistoryCore";
import { spacing } from "@mobile/theme/tokens";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { SearchRecentChips } from "./search/SearchRecentChips";
import { SearchResultsSections } from "./search/SearchResultsSections";
import { SearchScreenHeader } from "./search/SearchScreenHeader";
import { SearchSuggestionsGrid } from "./search/SearchSuggestionsGrid";
import { SearchTrendingBrands } from "./search/SearchTrendingBrands";
import { excludeTrendingFromGrid } from "./search/searchGridTerms";
import { createSearchScreenStyles } from "./search/createSearchScreenStyles";

const SUGGESTION_PREVIEW_ROWS = 2;
// Owner spec 2026-08-06: five trending brands. Was 8, which as text chips just
// meant a longer rail; as rows it would fill the screen AND leave nothing for the
// Popular brands grid below, since the grid now excludes whatever trending showed.
const TRENDING_TERM_LIMIT = 5;

export function CustomerSearchScreen() {
  const styles = useThemedStyles(createSearchScreenStyles);
  const { colors } = useTheme();
  const region = useCatalogCountry();
  const router = useRouter();
  const searchOpenTrackedRef = useRef(false);
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ q?: string }>();
  const paramQuery = typeof params.q === "string" ? params.q : "";
  const [query, setQuery] = useState(paramQuery);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  const { width } = useWindowDimensions();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  const brandCatalogResource = useCustomerAccountResource({
    fixtureData: webHomePromoSections,
    resourceId: "brandCatalog",
  });
  const { onRefresh: onPullToRefresh, refreshing } = usePublicCatalogPullToRefresh({
    includeOfferSearch: true,
  });
  const liveCards = useMemo(
    () => resolveLiveBrandCards(brandCatalogResource.source, brandCatalogResource.data, [], region),
    [brandCatalogResource.source, brandCatalogResource.data, region],
  );
  // Same fallback chain as the home popover: curated featured terms -> live
  // brand catalog ranked by cashback -> fixtures last resort. Staging's
  // featured endpoint is empty, so without this the trending chips and the
  // suggestions grid rendered fixture demo brands (issue #248).
  const liveFallbackTerms = useMemo(() => rankPopularLiveBrandTerms(liveCards), [liveCards]);
  const featuredTerms = useFeaturedSearchTerms(liveFallbackTerms);
  const popularOrderVariant = useUiFlag<"control" | "test">(
    "home-search-popular-order-v1",
    "control",
    ["control", "test"],
  );
  const suggestionTerms = useMemo(
    () => orderPopularSearchTerms(featuredTerms, popularOrderVariant),
    [featuredTerms, popularOrderVariant],
  );
  const columnCount = homeLayout.contentWidth >= 768 ? 3 : 2;
  const trimmedQuery = normalizeSearchQuery(query);
  const hasQuery = trimmedQuery.length > 0;
  const { matches, status } = useOfferSearch(trimmedQuery);
  const previewCount = columnCount * SUGGESTION_PREVIEW_ROWS;
  const searchSubmitTrackedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!homeLayout.isDesktop) {
      return;
    }
    router.replace("/" as never);
  }, [homeLayout.isDesktop, router]);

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
  // mobile search surface is the "search opened" signal. Fire once, and only on
  // the mobile surface (desktop redirects to "/" above, so don't count it).
  useEffect(() => {
    if (homeLayout.isDesktop || searchOpenTrackedRef.current) {
      return;
    }
    searchOpenTrackedRef.current = true;
    trackSearchOpen(null, { source: "mobile_search" });
  }, [homeLayout.isDesktop]);

  // search_submit after results resolve — bounded metadata only (no raw term).
  useEffect(() => {
    if (homeLayout.isDesktop || !hasQuery || status === "loading") {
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
  }, [hasQuery, homeLayout.isDesktop, matches.length, status, trimmedQuery]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/" as never);
  }, [router]);

  const commitSearch = useCallback(async (nextQuery: string) => {
    const normalized = normalizeSearchQuery(nextQuery);
    if (!normalized) {
      return;
    }
    setQuery(normalized);
    const history = await recordSearchQuery(normalized);
    setRecentSearches(history);
  }, []);

  const handleSubmit = useCallback(() => {
    void commitSearch(query);
  }, [commitSearch, query]);

  const handleSelectRecent = useCallback(
    (term: string) => {
      void commitSearch(term);
    },
    [commitSearch]
  );

  const handleClearHistory = useCallback(async () => {
    await clearSearchHistory();
    setRecentSearches([]);
  }, []);

  const handleRemoveRecent = useCallback(async (term: string) => {
    const history = await removeSearchHistoryItem(term);
    setRecentSearches(history);
  }, []);

  const trendingTerms = useMemo(
    () => dedupeSearchTerms(suggestionTerms).slice(0, TRENDING_TERM_LIMIT),
    [suggestionTerms]
  );

  /**
   * Trending rows and this grid were both slices of the same ranked array from
   * index 0, so the grid repeated the trending brands. Invisible enough as text
   * chips; as rows with logos and rates it showed the same five brands twice.
   * While a query is typed trending is hidden, so nothing needs excluding.
   */
  const trendingItems = useMemo(
    () => trendingTerms.map((term) => resolveSearchSuggestionItem(term, liveCards, colors.field)),
    [colors.field, liveCards, trendingTerms],
  );

  const suggestionGridTerms = useMemo(() => {
    const uniqueTerms = dedupeSearchTerms(suggestionTerms);
    if (hasQuery) {
      return uniqueTerms;
    }
    const withoutTrending = excludeTrendingFromGrid(uniqueTerms, trendingTerms);
    if (showAllSuggestions) {
      return withoutTrending;
    }
    return withoutTrending.slice(0, previewCount);
  }, [hasQuery, previewCount, showAllSuggestions, suggestionTerms, trendingTerms]);

  if (homeLayout.isDesktop) {
    return null;
  }

  // The popular banner is gone: a card with no onPress in the top slot, saying
  // what the section headings already said. Its space is what lets five trending
  // rows clear the keyboard.
  const showGridBelowQuery = hasQuery && status !== "loading";
  const showSuggestionsGrid =
    suggestionGridTerms.length > 0 && (!hasQuery || showGridBelowQuery);
  const showSeeAll =
    !hasQuery && !showAllSuggestions && suggestionTerms.length > previewCount;

  return (
    <View style={styles.screen}>
      <SearchScreenHeader
        onBack={handleBack}
        onChangeQuery={setQuery}
        onSubmit={handleSubmit}
        query={query}
        topInset={insets.top}
      />
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            maxWidth: homeLayout.contentMaxWidth,
            paddingHorizontal: Math.max(spacing.md, homeLayout.contentHorizontalPadding),
          },
        ]}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            onRefresh={onPullToRefresh}
            refreshing={refreshing}
            tintColor={colors.primaryDark}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        <SearchRecentChips
          items={recentSearches}
          onClear={() => {
            void handleClearHistory();
          }}
          onRemove={(term) => {
            void handleRemoveRecent(term);
          }}
          onSelect={handleSelectRecent}
        />
        {hasQuery ? <SearchResultsSections matches={matches} query={query} status={status} /> : null}
        {showGridBelowQuery ? <View style={styles.sectionDivider} /> : null}
        {!hasQuery ? (
          <SearchTrendingBrands
            items={trendingItems}
            onSelect={(term) => {
              void commitSearch(term);
            }}
          />
        ) : null}
        {showSuggestionsGrid ? (
          <SearchSuggestionsGrid
            columnCount={columnCount}
            contentWidth={homeLayout.contentWidth}
            liveCards={liveCards}
            onShowAll={() => setShowAllSuggestions(true)}
            showSeeAll={showSeeAll}
            terms={suggestionGridTerms}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}
