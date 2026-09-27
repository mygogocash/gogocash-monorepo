import { useEffect, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { usePathname } from "expo-router";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import type { OfferSearchMatch } from "@mobile/account/useOfferSearch";
import {
  trackEmptyStateShown,
  trackErrorScreenShown,
  trackSearchResultClicked,
} from "@mobile/analytics/events";
import { getMobilePageType } from "@mobile/analytics/pageTracking";
import { ShopRowV2 } from "@mobile/components/v2/shops/BrandCardV2";
import {
  ShopListEmpty,
  ShopListErrorCard,
  ShopRowSkeletons,
  ShopSkeletonGroup,
} from "@mobile/components/v2/shops/ShopListStates";
import {
  couponCountFor,
  type CouponCounts,
} from "@mobile/components/v2/shops/shopListV2Model";
import { useSkeletonGate } from "@mobile/components/v2/shops/useSkeletonGate";
import { webHomeSearchPopularPanel } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { SearchSectionHeader, SuggestionChipList } from "./SearchV2Chips";
import {
  mapOfferSearchMatchToStore,
  searchResultCountLabel,
  type SearchResultsPhase,
} from "./searchV2Model";

/** Compact skeleton rows while a live search is in flight (spec: 3). */
const LOADING_ROWS = 3;

/*
 * The results area fades in over 140ms whenever the phase changes (loading →
 * rows, empty, error). No stagger; Reduce Motion snaps it.
 */
function PhaseFade({ children }: { readonly children: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const opacity = useSharedValue(0);
  useEffect(() => {
    opacity.value = reducedMotion
      ? 1
      : withTiming(1, timingConfig(motion.duration.fast, "out"));
  }, [opacity, reducedMotion]);
  const fadeStyle = useAnimatedStyle(
    () => ({ opacity: opacity.value }),
    Platform.OS === "web" ? [] : undefined,
  );
  return <Animated.View style={fadeStyle}>{children}</Animated.View>;
}

export type SearchV2ResultsProps = {
  readonly phase: SearchResultsPhase;
  readonly matches: readonly OfferSearchMatch[];
  /** The server holds more matches than the page: no count is claimed. */
  readonly hasMore: boolean;
  readonly couponCounts: CouponCounts;
  /** Trimmed query length (search_result_clicked carries the length only). */
  readonly queryLength: number;
  /** D5 heading for the suggestion chips, or null when there are none. */
  readonly suggestionHeading: string | null;
  readonly suggestionTerms: readonly string[];
  readonly onSelectSuggestion: (term: string) => void;
  readonly onRetry: () => void;
};

/**
 * Typing / results (GoFood results 51e4b1e3, no-results 6f0b1c31). Only shops
 * are searched: no restaurant/dish circles, no dish previews, no sponsored
 * cards and no spell-correct banner, because none of that data exists.
 */
export function SearchV2Results({
  phase,
  matches,
  hasMore,
  couponCounts,
  queryLength,
  suggestionHeading,
  suggestionTerms,
  onSelectSuggestion,
  onRetry,
}: SearchV2ResultsProps) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const pathname = usePathname() ?? "/search";
  const showSkeleton = useSkeletonGate(phase === "loading");
  // A skeleton that appeared stays for skeletonMin, so it cannot blink away.
  const displayPhase: SearchResultsPhase =
    phase === "loading" || showSkeleton ? "loading" : phase;
  const hasSuggestions = Boolean(suggestionHeading) && suggestionTerms.length > 0;

  // D9 friction parity with the legacy CustomerRouteState (empty/error only).
  useEffect(() => {
    const pageType = getMobilePageType(pathname);
    try {
      if (displayPhase === "empty") {
        trackEmptyStateShown({ pageType, emptyReason: "no-results" });
      } else if (displayPhase === "error") {
        trackErrorScreenShown({ pageType, errorType: "error", isRetryable: true });
      }
    } catch {
      // Telemetry never breaks the search surface.
    }
  }, [displayPhase, pathname]);

  let body: ReactNode = null;
  if (displayPhase === "loading") {
    body = showSkeleton ? (
      <ShopSkeletonGroup
        accessibilityLabel={tc("Searching brands and shops…")}
        testID="search-v2-loading"
      >
        <ShopRowSkeletons compact count={LOADING_ROWS} />
      </ShopSkeletonGroup>
    ) : null;
  } else if (displayPhase === "error") {
    body = (
      <ShopListErrorCard
        message={tc("Search is temporarily unavailable. Try again in a moment.")}
        onRetry={onRetry}
        testID="search-error"
      />
    );
  } else if (displayPhase === "empty") {
    body = (
      <ShopListEmpty
        body={tc(webHomeSearchPopularPanel.noMatches)}
        testID="search-no-results"
        title={tc("No matches found")}
      >
        {hasSuggestions ? (
          <View style={styles.emptySuggestions}>
            <Text
              accessibilityRole="header"
              style={[styles.emptyHeading, { color: surfaces.inkStrong }]}
            >
              {suggestionHeading}
            </Text>
            <SuggestionChipList
              centered
              onSelect={onSelectSuggestion}
              terms={suggestionTerms}
              testID="search-v2-empty-chips"
            />
          </View>
        ) : null}
      </ShopListEmpty>
    );
  } else {
    body = (
      <View>
        <View style={styles.gutter}>
          <SearchSectionHeader
            subtitle={searchResultCountLabel(matches.length, hasMore, tc)}
            testID="search-v2-results-header"
            title={tc("Shops")}
          />
        </View>
        {matches.map((match, index) => {
          const store = mapOfferSearchMatchToStore(match);
          return (
            <ShopRowV2
              couponCount={couponCountFor(store, couponCounts)}
              key={match.id ?? `${match.brand}-${index}`}
              onPress={() => {
                trackSearchResultClicked(null, {
                  resultId: match.id ?? match.brand,
                  position: index,
                  queryLength,
                  resultType: "brand",
                });
              }}
              sourceSection="search"
              store={store}
              testID={`search-result-row-${index}`}
            />
          );
        })}
      </View>
    );
  }

  const showSuggestionsBelow =
    hasSuggestions && (displayPhase === "results" || displayPhase === "error");

  return (
    <View style={styles.results} testID="search-v2-results">
      <PhaseFade key={displayPhase}>{body}</PhaseFade>
      {showSuggestionsBelow && suggestionHeading ? (
        <View style={[styles.section, styles.gutter]} testID="search-v2-more-suggestions">
          <SearchSectionHeader title={suggestionHeading} />
          <SuggestionChipList onSelect={onSelectSuggestion} terms={suggestionTerms} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  results: {
    gap: v2Space.module,
  },
  section: {
    gap: v2Space.sm,
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
  emptySuggestions: {
    alignSelf: "stretch",
    alignItems: "center",
    gap: v2Space.sm,
    marginTop: v2Space.md,
  },
  emptyHeading: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
    textAlign: "center",
  },
});
