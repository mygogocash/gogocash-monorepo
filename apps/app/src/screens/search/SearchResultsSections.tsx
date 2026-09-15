import { View } from "react-native";
import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { OfferSearchMatch } from "@mobile/account/useOfferSearch";
import { trackSearchResultClicked } from "@mobile/analytics/events";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { useCopy } from "@mobile/i18n/useCopy";
import { webHomeSearchPopularPanel } from "@mobile/design/webDesignParity";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createHomeScreenStyles } from "../home/customerHomeStyles";
import { HomeSearchResultRow } from "../home/HomeSearchResultRow";
import { HomeScreenThemeProvider } from "../home/homeScreenHooks";
import { createSearchScreenStyles } from "./createSearchScreenStyles";

type SearchResultsSectionsProps = {
  readonly matches: readonly OfferSearchMatch[];
  readonly query: string;
  readonly status: "error" | "loading" | "ready";
};

function searchResultKey(item: OfferSearchMatch, index: number) {
  return item.id ?? `${item.brand}-${item.cashback}-${index}`;
}

export function SearchResultsSections({ matches, query, status }: SearchResultsSectionsProps) {
  const styles = useThemedStyles(createSearchScreenStyles);
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const homeStyles = useThemedStyles((palette) => createHomeScreenStyles(palette, surfaces));
  const homeTheme = useMemo(
    () => ({ styles: homeStyles, colors, surfaces }),
    [homeStyles, colors, surfaces]
  );
  const tc = useCopy();
  const queryClient = useQueryClient();
  const trimmed = query.trim();

  if (!trimmed) {
    return null;
  }

  return (
    <View style={styles.resultsSection}>
      <Text style={styles.resultsHeading}>{tc(webHomeSearchPopularPanel.resultsTitle)}</Text>
      <Text style={styles.resultsSubheading}>{tc(webHomeSearchPopularPanel.resultsSubtitle)}</Text>
      {status === "loading" ? (
        <Text style={styles.resultsSubheading}>{tc("Searching brands and shops…")}</Text>
      ) : null}
      {/* #1864 — one bare <Text> used to serve BOTH answers, so a backend outage
          read exactly like a typo. The shared route state keeps them distinct:
          an error is retryable (invalidating the offer-search key re-runs the
          active query — the hook exposes no refetch of its own), and no-results
          is an empty state. reason is always "no-results": a member searching
          has a catalog to search over, so "zero" would be a lie by construction. */}
      {status === "error" ? (
        <CustomerRouteState
          action={{
            label: tc("Try again"),
            onPress: () =>
              void queryClient.invalidateQueries({ queryKey: ["offer-search"] }),
          }}
          body={tc("Search is temporarily unavailable. Try again in a moment.")}
          embedded
          testID="search-error"
          variant="error"
        />
      ) : null}
      {status === "ready" && matches.length === 0 ? (
        <CustomerRouteState
          body={tc(webHomeSearchPopularPanel.noMatches)}
          embedded
          reason="no-results"
          testID="search-no-results"
          title={tc("No matches found")}
          variant="empty"
        />
      ) : null}
      {matches.length > 0 ? (
        <HomeScreenThemeProvider value={homeTheme}>
          <View style={styles.resultList}>
            {matches.map((item, index) => (
              <HomeSearchResultRow
                item={item}
                key={searchResultKey(item, index)}
                onPress={() => {
                  trackSearchResultClicked(null, {
                    resultId: item.id ?? item.brand,
                    position: index,
                    queryLength: trimmed.length,
                    resultType: "brand",
                  });
                }}
                variant="compact"
              />
            ))}
          </View>
        </HomeScreenThemeProvider>
      ) : null}
    </View>
  );
}
