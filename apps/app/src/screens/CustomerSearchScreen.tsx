import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";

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
import {
  trackSearchOpen,
  trackSearchResultClicked,
  trackSearchSubmit,
  trackSearchSubmitted,
} from "@mobile/analytics/events";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import { isDesignMixOn } from "@mobile/design/designMix";
import { getResponsiveHomeLayoutMetrics, webHomePromoSections } from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import {
  clearSearchHistory,
  normalizeSearchQuery,
  readSearchHistory,
  recordSearchQuery,
  removeSearchHistoryItem,
} from "@mobile/search/searchHistory";
import {
  SEARCH_QUERY_PARAM_KEY,
  parseSearchRouteQuery,
} from "@mobile/search/searchRoute";
import { dedupeSearchTerms } from "@mobile/search/searchHistoryCore";
import { spacing } from "@mobile/theme/tokens";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { SearchGuideData } from "./guide/search/SearchGuideData";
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
  const queryClient = useQueryClient();
  const searchOpenTrackedRef = useRef(false);
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ q?: string | string[] }>();
  const paramQuery = parseSearchRouteQuery(params.q);
  const [query, setQuery] = useState(paramQuery);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  const { width } = useWindowDimensions();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  // UX-03: the desktop search surface is home, so a visit that opens at desktop
  // width goes there. A window that crosses the desktop line later (a foldable
  // opened, a tablet turned, a browser resized) keeps this page and the words
  // typed in it (foldable plan, slice 1.4).
  const [opensOnDesktop] = useState(() => homeLayout.isDesktop);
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
    if (!opensOnDesktop) {
      return;
    }
    // UX-03: the desktop search surface is home — but the query must survive
    // the trip so home can seed its search field (dropping it strands deep
    // links and shared URLs on an empty home).
    router.replace(
      (paramQuery
        ? { pathname: "/", params: { [SEARCH_QUERY_PARAM_KEY]: paramQuery } }
        : "/") as never,
    );
  }, [opensOnDesktop, paramQuery, router]);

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
    if (opensOnDesktop || searchOpenTrackedRef.current) {
      return;
    }
    searchOpenTrackedRef.current = true;
    trackSearchOpen(null, { source: "mobile_search" });
  }, [opensOnDesktop]);

  // Results-resolved signal (UX-06-AC01) — bounded metadata only (no raw
  // term). Explicit submissions emit trackSearchSubmitted in commitSearch, so
  // dashboards must not read this as submission intent. It still counts after
  // the page crosses the desktop line, because the page is still shown.
  useEffect(() => {
    if (opensOnDesktop || !hasQuery || status === "loading") {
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
  }, [hasQuery, opensOnDesktop, matches.length, status, trimmedQuery]);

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
      // UX-06-AC01: the explicit-submission signal — distinct from the
      // results-resolved trackSearchSubmit below, so a refresh can never
      // masquerade as a submission.
      trackSearchSubmitted(null, {
        source: "mobile_search",
        queryLength: normalized.length,
      });
      // UX-03-AC06: one explicit submission syncs the URL in place — no push,
      // so typing never writes a history entry per character and Back still
      // returns to a meaningful origin.
      router.setParams({ [SEARCH_QUERY_PARAM_KEY]: normalized });
      const history = await recordSearchQuery(normalized);
      setRecentSearches(history);
    },
    [router],
  );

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

  if (opensOnDesktop) {
    return null;
  }

  // Local design mix: Search, design C before typing and A after (owner,
  // 2026-10-11) — today's search, history, trending shops and reports, drawn
  // by the new page.
  if (isDesignMixOn("guideSearch")) {
    return (
      <SearchGuideData
        matches={matches}
        onBack={handleBack}
        onClearRecent={() => {
          void handleClearHistory();
        }}
        onQuery={setQuery}
        onRecent={handleSelectRecent}
        onRefresh={onPullToRefresh}
        onRemoveRecent={(term) => {
          void handleRemoveRecent(term);
        }}
        onResult={(item, index) => {
          trackSearchResultClicked(null, {
            resultId: item.id ?? item.brand,
            position: index,
            queryLength: trimmedQuery.length,
            resultType: "brand",
          });
        }}
        onRetry={() => {
          void queryClient.invalidateQueries({ queryKey: ["offer-search"] });
        }}
        onSubmit={handleSubmit}
        onTrending={(term) => {
          void commitSearch(term);
        }}
        query={query}
        recent={recentSearches}
        refreshing={refreshing}
        status={status}
        trending={trendingItems}
      />
    );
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
