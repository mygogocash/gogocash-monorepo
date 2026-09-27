import { StyleSheet, View } from "react-native";

import { ShopRowV2 } from "@mobile/components/v2/shops/BrandCardV2";
import {
  CategoryCircleGrid,
  type CategoryCircleItem,
} from "@mobile/components/v2/shops/CategoryCircle";
import { useCopy } from "@mobile/i18n/useCopy";
import { v2Space } from "@mobile/theme/v2Tokens";

import {
  RecentSearchesSection,
  SearchSectionHeader,
  SearchTextAction,
  SuggestionChipList,
} from "./SearchV2Chips";
import { SearchV2DiscoverBanners } from "./SearchV2DiscoverBanners";
import { mapSuggestionItemToStore, type SearchSuggestionRow } from "./searchV2Model";

export type SearchV2LandingProps = {
  readonly recentSearches: readonly string[];
  readonly onSelectRecent: (term: string) => void;
  readonly onRemoveRecent: (term: string) => void;
  readonly onClearHistory: () => void;
  /** D5 heading ("Trending searches" / "Highest cashback"), null when no terms. */
  readonly suggestionHeading: string | null;
  readonly suggestionRows: readonly SearchSuggestionRow[];
  readonly suggestionChips: readonly string[];
  readonly showSeeAll: boolean;
  readonly onShowAll: () => void;
  readonly onSelectSuggestion: (term: string) => void;
  readonly categoryItems: readonly CategoryCircleItem[];
};

/**
 * Empty-query landing (GoFood Search tab aa661f19, Grab recent chips
 * c9e4881b, Gojek search "Discover"), in the owner's order: recent searches
 * with Clear all, Discover (CMS banners, then real destination pages), "Search
 * by category" circles into /category/{name}, and last the suggestion rows and
 * chips under the D5 heading ("Trending searches", or "Highest cashback" when
 * the list is the cashback ranking).
 */
export function SearchV2Landing({
  recentSearches,
  onSelectRecent,
  onRemoveRecent,
  onClearHistory,
  suggestionHeading,
  suggestionRows,
  suggestionChips,
  showSeeAll,
  onShowAll,
  onSelectSuggestion,
  categoryItems,
}: SearchV2LandingProps) {
  const tc = useCopy();
  const hasSuggestions =
    Boolean(suggestionHeading) && (suggestionRows.length > 0 || suggestionChips.length > 0);

  return (
    <View style={styles.landing} testID="search-v2-landing">
      <RecentSearchesSection
        items={recentSearches}
        onClear={onClearHistory}
        onRemove={onRemoveRecent}
        onSelect={onSelectRecent}
      />
      <SearchV2DiscoverBanners />
      {categoryItems.length > 0 ? (
        <View style={styles.section} testID="search-v2-categories">
          <View style={styles.gutter}>
            <SearchSectionHeader title={tc("Search by category")} />
          </View>
          <CategoryCircleGrid
            columns={4}
            entranceKey="search:categories"
            items={categoryItems}
            testID="search-v2-category-grid"
          />
        </View>
      ) : null}
      {hasSuggestions && suggestionHeading ? (
        <View style={styles.section} testID="search-v2-suggestions">
          <View style={styles.gutter}>
            <SearchSectionHeader
              testID="search-v2-suggestions-heading"
              title={suggestionHeading}
              trailing={
                showSeeAll ? (
                  <SearchTextAction
                    label={tc("See all")}
                    onPress={onShowAll}
                    testID="search-v2-suggestions-see-all"
                  />
                ) : null
              }
            />
          </View>
          {suggestionRows.length > 0 ? (
            <View>
              {suggestionRows.map((row, index) => (
                <ShopRowV2
                  key={row.term.toLowerCase()}
                  sourceSection="search"
                  store={mapSuggestionItemToStore(row.item)}
                  testID={`search-v2-suggestion-row-${index}`}
                  variant="compact"
                />
              ))}
            </View>
          ) : null}
          {suggestionChips.length > 0 ? (
            <View style={styles.gutter}>
              <SuggestionChipList onSelect={onSelectSuggestion} terms={suggestionChips} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  landing: {
    gap: v2Space.module,
  },
  section: {
    gap: v2Space.sm,
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
});
