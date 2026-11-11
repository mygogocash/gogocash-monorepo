import { Link } from "expo-router";
import { Image, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import type { ResolvedSearchSuggestionItem } from "@mobile/account/searchSuggestionResource";
import type { OfferSearchMatch } from "@mobile/account/useOfferSearch";
import { trackCategorySelect } from "@mobile/analytics/events";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webCategoryDirectory, webHomeSearchPlaceholder, webHomeSearchPopularPanel } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { directoryBrandInitials } from "@mobile/screens/discovery/directoryInitials";
import { brandHref } from "@mobile/screens/home/homeHelpers";
import { ShopsGuideTile, type ShopsGuideStore } from "@mobile/screens/guide/shops/ShopsGuide";
import { TextInput } from "@mobile/theme/AppText";
import { getCategoryIcon } from "@mobile/theme/categoryIcons";
import { ArrowLeft, Search, XCircle } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import type { SearchCategoryCell } from "./searchGuideModel";

export type SearchGuideProps = {
  query: string;
  onQuery(value: string): void;
  onSubmit(): void;
  onBack(): void;
  recent: readonly string[];
  onRecent(term: string): void;
  onRemoveRecent(term: string): void;
  onClearRecent(): void;
  /** The grid's categories, already picked (searchCategoryGrid). */
  categories: readonly SearchCategoryCell[];
  /** Today's trending shops; the page shows the first three. */
  trending: readonly ResolvedSearchSuggestionItem[];
  onTrending(term: string): void;
  matches: readonly OfferSearchMatch[];
  status: "error" | "loading" | "ready";
  /** Today's result-click report, before the shop page opens. */
  onResult(match: OfferSearchMatch, index: number): void;
  onRetry(): void;
  /** Popular brands, shown when nothing is found. */
  popular: readonly ShopsGuideStore[];
  refreshing?: boolean;
  onRefresh?(): void;
};

/** Today's search words (SearchScreenHeader). */
const PLACEHOLDER = "Search brands";
const TRENDING_ROWS = 3;
const POPULAR_TILES = 6;
const GRID_COLUMNS = 4;
const GRID_CELL = 80;
const TILE_COLUMNS = 3;
const TILE_GAP = 12;

/**
 * Search (owner, 2026-10-11; canvas "ค้นหา" C1 + A2 and the shared
 * nothing-found board): back and a grey search pill; before typing (design C),
 * recent searches, a grid of categories and three trending shops; after typing
 * (design A), today's heading and one row per shop. Presentation only: the
 * search, history and reports stay in CustomerSearchScreen.
 */
export function SearchGuide(props: SearchGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const typed = props.query.trim().length > 0;
  return (
    <View style={styles.root} testID="search-guide-screen">
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 }]}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        refreshControl={
          props.onRefresh ? (
            <RefreshControl onRefresh={props.onRefresh} progressViewOffset={insets.top} refreshing={props.refreshing ?? false} style={{ zIndex: 1 }} tintColor={g.greenText} />
          ) : undefined
        }
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={props.onBack} />
          <View style={styles.search}>
            <Search color={g.ink3} size={18} />
            <TextInput
              accessibilityLabel={tc(webHomeSearchPlaceholder)}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              onChangeText={props.onQuery}
              onSubmitEditing={props.onSubmit}
              placeholder={tc(PLACEHOLDER)}
              placeholderTextColor={g.ink3}
              returnKeyType="search"
              // The browser's focus ring stays off (as GuideSearch).
              style={[styles.searchInput, { outlineStyle: "none" } as never]}
              testID="mobile-search-input"
              value={props.query}
            />
            {props.query ? (
              <MotionPressable hoverLift={false} accessibilityLabel={tc("Clear search")} accessibilityRole="button" hitSlop={12} onPress={() => props.onQuery("")}>
                <XCircle color={g.ink3} size={20} weight="fill" />
              </MotionPressable>
            ) : null}
          </View>
        </View>
        {typed ? <Results {...props} /> : <BeforeTyping {...props} />}
      </ScrollView>
    </View>
  );
}

function BeforeTyping(props: SearchGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  // Four 80-wide cells across the page, the row's left edge kept for a short last row.
  const columnGap = Math.max(0, Math.floor((width - GUIDE_EDGE * 2 - GRID_CELL * GRID_COLUMNS) / (GRID_COLUMNS - 1)));
  const trending = props.trending.slice(0, TRENDING_ROWS);
  return (
    <>
      {props.recent.length > 0 ? (
        <View style={styles.recent}>
          <View style={styles.sectionRow}>
            <GText bold size={16}>
              {tc("Recent searches")}
            </GText>
            <MotionPressable hoverLift={false} accessibilityRole="button" hitSlop={12} onPress={props.onClearRecent}>
              <GText bold color={g.greenText} size={14}>
                {tc("Clear all")}
              </GText>
            </MotionPressable>
          </View>
          <View style={styles.recentChips}>
            {props.recent.map((term) => (
              <View key={term} style={styles.recentChip}>
                <MotionPressable hoverLift={false} accessibilityLabel={term} accessibilityRole="button" onPress={() => props.onRecent(term)}>
                  <GText numberOfLines={1} size={14}>
                    {term}
                  </GText>
                </MotionPressable>
                <MotionPressable
                  hoverLift={false}
                  accessibilityLabel={tc(`Remove ${term} from recent searches`)}
                  accessibilityRole="button"
                  hitSlop={12}
                  onPress={() => props.onRemoveRecent(term)}
                >
                  <XCircle color={g.ink3} size={16} />
                </MotionPressable>
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {props.categories.length > 0 ? (
        <View style={props.recent.length > 0 ? styles.afterRecent : styles.firstSection}>
          <GText bold size={16}>
            {tc(webCategoryDirectory.title)}
          </GText>
          <View style={[styles.grid, { columnGap }]}>
            {props.categories.map((cell) => (
              <CategoryCell cell={cell} key={cell.title} />
            ))}
          </View>
        </View>
      ) : null}
      {trending.length > 0 ? (
        <View style={styles.trending}>
          <GText bold size={16}>
            {tc("Trending searches")}
          </GText>
          <View style={styles.rows}>
            {trending.map((item) => (
              <MotionPressable
                hoverLift={false}
                pressScale={motion.scale.subtlePress}
                accessibilityLabel={item.brand}
                accessibilityRole="button"
                key={item.brand}
                onPress={() => props.onTrending(item.brand)}
                style={styles.row}
                testID={`search-trending-${item.brand}`}
              >
                <ShopRow item={item} />
              </MotionPressable>
            ))}
          </View>
        </View>
      ) : null}
    </>
  );
}

/** One category: grey icon on a 52 Surface disc, the name under it (two lines at most); opens the category. */
function CategoryCell({ cell }: { cell: SearchCategoryCell }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const Icon = getCategoryIcon(cell.title, cell.iconKey);
  return (
    // Today's merchant_category_select fires on the Link, before it navigates.
    <Link asChild href={cell.href as never} onPress={() => trackCategorySelect(null, { categoryName: cell.title, source: "search" })}>
      <MotionPressable hoverLift={false} pressScale={motion.scale.tilePress} accessibilityLabel={tc(cell.title)} accessibilityRole="link" style={styles.cell} testID={`search-category-${cell.title}`}>
        <View style={styles.cellDisc}>
          <Icon color={g.ink2} size={22} />
        </View>
        <GText numberOfLines={2} size={12} style={styles.centre}>
          {tc(cell.title)}
        </GText>
      </MotionPressable>
    </Link>
  );
}

function Results(props: SearchGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <>
      <View style={styles.head}>
        <GText bold size={16}>
          {tc(webHomeSearchPopularPanel.resultsTitle)}
        </GText>
        <GText color={g.ink3} size={12}>
          {tc(webHomeSearchPopularPanel.resultsSubtitle)}
        </GText>
      </View>
      {props.status === "loading" ? (
        <GText color={g.ink3} size={12} style={styles.loading}>
          {tc("Searching brands and shops…")}
        </GText>
      ) : null}
      {/* #1864 — an outage stays distinct from no results; not drawn, so today's retry state is kept. */}
      {props.status === "error" ? (
        <CustomerRouteState
          action={{ label: tc("Try again"), onPress: props.onRetry }}
          body={tc("Search is temporarily unavailable. Try again in a moment.")}
          embedded
          testID="search-error"
          variant="error"
        />
      ) : null}
      {props.status === "ready" && props.matches.length === 0 ? <NothingFound popular={props.popular} /> : null}
      {props.matches.length > 0 ? (
        <View style={styles.rows}>
          {props.matches.map((match, index) => (
            <View key={match.id ?? `${match.brand}-${index}`} testID={`search-result-${match.brand}`}>
              <BrandDetailLink href={match.href ?? brandHref(match.brand)} onPress={() => props.onResult(match, index)} sourceSection="search">
                <MotionPressable hoverLift={false} pressScale={motion.scale.subtlePress} accessibilityLabel={`${match.brand} ${match.cashback}`} accessibilityRole="link" style={styles.row}>
                  <ShopRow item={match} />
                </MotionPressable>
              </BrandDetailLink>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}

/** The shared nothing-found board: today's words in the empty card, then popular brands as tiles. */
function NothingFound({ popular }: { popular: readonly ShopsGuideStore[] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const side = Math.floor((width - GUIDE_EDGE * 2 - TILE_GAP * (TILE_COLUMNS - 1)) / TILE_COLUMNS);
  return (
    <>
      <View style={styles.empty}>
        <View style={styles.emptyDisc}>
          <Search color={g.green} size={28} />
        </View>
        <GText bold size={16} style={styles.centre}>
          {tc("No matches found")}
        </GText>
        <GText color={g.ink2} size={14} style={styles.centre}>
          {tc(webHomeSearchPopularPanel.noMatches)}
        </GText>
      </View>
      {popular.length > 0 ? (
        <View style={styles.popular}>
          <GText bold size={16}>
            {tc("Popular brands")}
          </GText>
          <View style={styles.tiles}>
            {popular.slice(0, POPULAR_TILES).map((store) => (
              <ShopsGuideTile key={store.id} side={side} store={store} />
            ))}
          </View>
        </View>
      ) : null}
    </>
  );
}

type RowItem = Pick<OfferSearchMatch, "brand" | "cashback" | "category" | "logoUri">;

/** A shop row: 44 logo (or today's initials), name and category, the rate on the right. */
function ShopRow({ item }: { item: RowItem }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <>
      {item.logoUri ? (
        <Image accessibilityIgnoresInvertColors source={{ uri: item.logoUri }} style={styles.logo} />
      ) : (
        <View style={[styles.logo, styles.initials]}>
          <GText bold color={g.ink2} size={12}>
            {directoryBrandInitials(item.brand)}
          </GText>
        </View>
      )}
      <View style={styles.words}>
        <GText bold numberOfLines={1} size={14}>
          {item.brand}
        </GText>
        <GText color={g.ink3} numberOfLines={1} size={12}>
          {tc(item.category || "Others")}
        </GText>
      </View>
      <GText bold color={g.greenText} size={16}>
        {item.cashback}
      </GText>
    </>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    afterRecent: { gap: 12, marginTop: 28 },
    cell: { alignItems: "center", gap: 6, width: GRID_CELL },
    cellDisc: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 999,
      height: 52,
      justifyContent: "center",
      width: 52,
    },
    centre: { textAlign: "center" },
    empty: { alignItems: "center", gap: 8, paddingVertical: 24 },
    emptyDisc: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 56,
      justifyContent: "center",
      width: 56,
    },
    firstSection: { gap: 12, marginTop: 24 },
    grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
    head: { marginTop: 20 },
    header: { alignItems: "center", flexDirection: "row", gap: 12 },
    initials: { alignItems: "center", justifyContent: "center" },
    loading: { marginTop: 8 },
    logo: { backgroundColor: g.surface, borderRadius: 12, height: 44, width: 44 },
    page: { paddingHorizontal: GUIDE_EDGE },
    popular: { gap: 12, marginTop: 16 },
    recent: { gap: 12, marginTop: 24 },
    recentChip: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 999,
      flexDirection: "row",
      gap: 6,
      height: 36,
      paddingLeft: 14,
      paddingRight: 8,
    },
    recentChips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    root: { backgroundColor: g.page, flex: 1 },
    row: {
      alignItems: "center",
      borderBottomColor: g.line,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: 12,
      minHeight: 64,
    },
    rows: { marginTop: 4 },
    search: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 999,
      flex: 1,
      flexDirection: "row",
      gap: 8,
      height: 44,
      paddingHorizontal: 16,
    },
    searchInput: { color: g.ink, flex: 1, fontSize: 14, minWidth: 0, paddingVertical: 0 },
    sectionRow: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", minHeight: 24 },
    tiles: { columnGap: TILE_GAP, flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
    trending: { marginTop: 24 },
    words: { flex: 1, minWidth: 0 },
  });
