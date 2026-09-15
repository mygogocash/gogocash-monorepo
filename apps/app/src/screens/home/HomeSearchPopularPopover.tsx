import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Pressable, ScrollView, View } from "react-native";
import type { LiveCompactBrandCard } from "@mobile/account/brandCatalogResource";
import {
  orderPopularSearchTerms,
  rankPopularLiveBrandTerms,
  resolveSearchSuggestionItem,
} from "@mobile/account/searchSuggestionResource";
import { useFeaturedSearchTerms } from "@mobile/account/useFeaturedSearch";
import { useOfferSearch } from "@mobile/account/useOfferSearch";
import { trackSearchResultClicked, trackSearchSubmit } from "@mobile/analytics/events";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import { webHomeSearchPopularPanel } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  clearSearchHistory,
  normalizeSearchQuery,
  readSearchHistory,
  removeSearchHistoryItem,
} from "@mobile/search/searchHistory";
import { SearchRecentChips } from "@mobile/screens/search/SearchRecentChips";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { runFadeSlideTiming } from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { HomeSearchIntro } from "./HomeSearchIntro";
import { HomeSearchResultRow } from "./HomeSearchResultRow";
import { useHomeScreenStyles } from "./homeScreenHooks";
import { resolveSearchPopoverFrame, type SearchAnchorFrame } from "./searchPopoverFrame";

export function HomeSearchPopularPopover({
  // REQUIRED on purpose: without the measured anchor the popover falls back to
  // a centered panel instead of hugging the search input, so every caller must
  // wire the frame reported by DesktopHeaderSearch.
  anchor,
  horizontalPadding,
  liveCards = [],
  onClose,
  onExited,
  onSelectRecent,
  query,
  top,
  viewportWidth,
  visible,
}: {
  anchor: SearchAnchorFrame | null;
  horizontalPadding: number;
  liveCards?: readonly LiveCompactBrandCard[];
  onClose: () => void;
  onExited: () => void;
  onSelectRecent: (term: string) => void;
  query: string;
  top: number;
  viewportWidth: number;
  visible: boolean;
}) {
  const styles = useHomeScreenStyles();
  const tc = useCopy();
  const { colors } = useTheme();
  const { matches: searchMatches, status: searchStatus } = useOfferSearch(query);
  const fallbackTint = pickThemed(colors, colors.fieldMuted, colors.field);
  const liveFallbackTerms = useMemo(() => rankPopularLiveBrandTerms(liveCards), [liveCards]);
  const featuredTerms = useFeaturedSearchTerms(liveFallbackTerms);
  const popularOrderVariant = useUiFlag<"control" | "test">(
    "home-search-popular-order-v1",
    "control",
    ["control", "test"],
  );
  const popularTerms = useMemo(
    () => orderPopularSearchTerms(featuredTerms, popularOrderVariant),
    [featuredTerms, popularOrderVariant],
  );
  const popularItems = useMemo(
    () => popularTerms.map((term) => resolveSearchSuggestionItem(term, liveCards, fallbackTint)),
    [fallbackTint, liveCards, popularTerms],
  );
  const popoverFrame = resolveSearchPopoverFrame({
    anchor,
    fallbackHorizontalPadding: horizontalPadding,
    fallbackTop: top,
    viewportWidth,
  });
  const trimmedQuery = normalizeSearchQuery(query);
  const hasSearchQuery = trimmedQuery.length > 0;
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const searchSubmitTrackedKeyRef = useRef<string | null>(null);
  const popoverOpacity = useMemo(() => new Animated.Value(0), []);
  const popoverTranslateY = useMemo(() => new Animated.Value(-8), []);

  useEffect(() => {
    if (!visible) {
      return;
    }

    let active = true;
    void readSearchHistory().then((history) => {
      if (active) {
        setRecentSearches(history);
      }
    });

    return () => {
      active = false;
    };
  }, [visible]);

  // Desktop search_submit after results resolve — bounded metadata only.
  useEffect(() => {
    if (!visible || !hasSearchQuery || searchStatus === "loading") {
      return;
    }
    const key = `${trimmedQuery}|${searchStatus}|${searchMatches.length}`;
    if (searchSubmitTrackedKeyRef.current === key) {
      return;
    }
    searchSubmitTrackedKeyRef.current = key;
    trackSearchSubmit(null, {
      source: "desktop_header",
      resultCount: searchMatches.length,
      hasResults: searchMatches.length > 0,
      queryLength: trimmedQuery.length,
    });
  }, [
    hasSearchQuery,
    searchMatches.length,
    searchStatus,
    trimmedQuery,
    visible,
  ]);

  const handleClearHistory = useCallback(async () => {
    await clearSearchHistory();
    setRecentSearches([]);
  }, []);

  const handleRemoveRecent = useCallback(async (term: string) => {
    const history = await removeSearchHistoryItem(term);
    setRecentSearches(history);
  }, []);

  useEffect(() => {
    popoverOpacity.stopAnimation();
    popoverTranslateY.stopAnimation();

    if (visible) {
      popoverTranslateY.setValue(-8);
      runFadeSlideTiming({
        durationIn: motion.duration.base,
        opacity: popoverOpacity,
        slideOffset: -8,
        translateY: popoverTranslateY,
        visible: true,
      }).start();

      return () => {
        popoverOpacity.stopAnimation();
        popoverTranslateY.stopAnimation();
      };
    }

    runFadeSlideTiming({
      opacity: popoverOpacity,
      slideOffset: -8,
      translateY: popoverTranslateY,
      visible: false,
    }).start(({ finished }) => {
      if (finished) {
        onExited();
      }
    });

    return () => {
      popoverOpacity.stopAnimation();
      popoverTranslateY.stopAnimation();
    };
  }, [onExited, popoverOpacity, popoverTranslateY, visible]);

  return (
    <View style={[styles.searchPopoverLayer, { pointerEvents: visible ? "box-none" : "none" }]}>
      <Pressable
        accessibilityLabel={tc("Close search suggestions")}
        accessibilityRole="button"
        onPress={onClose}
        style={styles.searchPopoverBackdrop}
      />
      <Animated.View
        style={[
          styles.searchPopoverPosition,
          {
            left: popoverFrame.left,
            opacity: popoverOpacity,
            top: popoverFrame.top,
            transform: [{ translateY: popoverTranslateY }],
            width: popoverFrame.width,
          },
        ]}
      >
        <View style={styles.searchPopover}>
          <ScrollView
            contentContainerStyle={styles.searchPopoverContent}
            showsVerticalScrollIndicator={false}
            style={styles.searchPopoverScroll}
          >
            {hasSearchQuery ? (
              <View style={styles.searchTypedContent}>
                {searchStatus === "loading" ? (
                  <Text style={styles.searchResultsSubtitle}>
                    {tc("Searching brands and shops…")}
                  </Text>
                ) : null}
                {searchStatus === "error" ? (
                  <Text style={styles.searchNoMatchCard}>
                    {tc(
                      "We could not load search results. Check your connection and try again.",
                    )}
                  </Text>
                ) : null}
                {searchStatus === "ready" && searchMatches.length > 0 ? (
                  <>
                    <View style={styles.searchResultsHeading}>
                      <Text style={styles.searchResultsTitle}>
                        {tc(webHomeSearchPopularPanel.resultsTitle)}
                      </Text>
                      <Text style={styles.searchResultsSubtitle}>
                        {tc(webHomeSearchPopularPanel.resultsSubtitle)}
                      </Text>
                    </View>
                    <View style={styles.searchResultListCompact}>
                      {searchMatches.map((item, index) => (
                        <HomeSearchResultRow
                          item={item}
                          key={item.id ?? `${item.brand}-${index}`}
                          onPress={() => {
                            trackSearchResultClicked(null, {
                              resultId: item.id ?? item.brand,
                              position: index,
                              queryLength: trimmedQuery.length,
                              resultType: "brand",
                            });
                          }}
                          variant="compact"
                        />
                      ))}
                    </View>
                    <View style={styles.searchDivider} />
                  </>
                ) : null}
                {/*
                  2026-09-03 — a member typed a brand, saw one small grey line
                  and then a list of OTHER brands, read it as "nothing
                  happened", and scrolled down to tap a brand from that list
                  instead. The list below is `popularItems`, a different data
                  source from `searchMatches`; nothing said so, so it looked
                  like a wrong answer rather than a fallback.

                  Two changes: the no-match line now repeats the query back so
                  it is unmistakably a response to what they typed, and the
                  popular list carries its own heading so it reads as an
                  alternative rather than as results.
                */}
                {searchStatus === "ready" && searchMatches.length === 0 ? (
                  <Text style={styles.searchNoMatchCard}>
                    {tc("No shops match “{query}” yet.").replace(
                      "{query}",
                      trimmedQuery,
                    )}
                  </Text>
                ) : null}
                <HomeSearchIntro variant="compact" />
                {searchStatus !== "ready" || searchMatches.length === 0 ? (
                  <Text style={styles.searchResultsSubtitle}>
                    {tc("Popular shops instead")}
                  </Text>
                ) : null}
                <View style={styles.searchResultListCompact}>
                  {popularItems.map((item) => (
                    <HomeSearchResultRow item={item} key={`${item.brand}-${item.cashback}`} variant="compact" />
                  ))}
                </View>
              </View>
            ) : (
              <>
                <SearchRecentChips
                  items={recentSearches}
                  onClear={() => {
                    void handleClearHistory();
                  }}
                  onRemove={(term) => {
                    void handleRemoveRecent(term);
                  }}
                  onSelect={onSelectRecent}
                />
                <HomeSearchIntro variant="large" />
                <View style={styles.searchResultList}>
                  {popularItems.map((item) => (
                    <HomeSearchResultRow item={item} key={`${item.brand}-${item.cashback}`} variant="large" />
                  ))}
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </Animated.View>
    </View>
  );
}
