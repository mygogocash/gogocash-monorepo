import { Link } from "expo-router";
import { Image, ScrollView, StyleSheet, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { trackCategorySelect } from "@mobile/analytics/events";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webCategoryDirectory, webShopDirectory } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { CategoryDirectoryPagination } from "@mobile/screens/discovery/CategoryDirectoryPagination";
import { directoryBrandInitials } from "@mobile/screens/discovery/directoryInitials";
import { TextInput } from "@mobile/theme/AppText";
import { getCategoryIcon } from "@mobile/theme/categoryIcons";
import { ArrowLeft, ChevronRight, Search, XCircle } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { ROW_LOGOS, type CategoryGuideRow } from "./categoriesGuideModel";

export type CategoriesGuideProps = {
  /** This page's categories (already searched and paged by the screen), with counts and logos. */
  rows: readonly CategoryGuideRow[];
  query: string;
  onQuery(value: string): void;
  page: number;
  totalPages: number;
  onPage(page: number): void;
  refreshing: boolean;
  onRefresh(): void;
  onBack(): void;
};

const LOGO = 28;

/**
 * Categories, design B with grey icons (owner picked 2026-10-10; canvas
 * "หมวดหมู่" B1): one row per category under today's search. Presentation
 * only: the search, counts and pages stay in CustomerCategoryDirectoryScreen.
 */
export function CategoriesGuide(props: CategoriesGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root} testID="categories-guide-screen">
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 }]}
        refreshControl={<RefreshControl onRefresh={props.onRefresh} progressViewOffset={insets.top} refreshing={props.refreshing} style={{ zIndex: 1 }} tintColor={g.greenText} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={props.onBack} />
          <GText accessibilityRole="header" bold size={16}>
            {tc(webCategoryDirectory.title)}
          </GText>
          <View style={styles.spacer} />
        </View>
        <View style={styles.search}>
          <Search color={g.ink3} size={18} />
          <TextInput
            accessibilityLabel={tc(webCategoryDirectory.searchPlaceholder)}
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="search"
            onChangeText={props.onQuery}
            placeholder={tc(webCategoryDirectory.searchPlaceholder)}
            placeholderTextColor={g.ink3}
            returnKeyType="search"
            // The browser's focus ring stays off (as GuideSearch).
            style={[styles.searchInput, { outlineStyle: "none" } as never]}
            value={props.query}
          />
          {props.query ? (
            <MotionPressable hoverLift={false} accessibilityLabel={tc("Clear search")} accessibilityRole="button" hitSlop={12} onPress={() => props.onQuery("")}>
              <XCircle color={g.ink3} size={20} />
            </MotionPressable>
          ) : null}
        </View>
        {props.rows.length > 0 ? (
          <View style={styles.list}>
            {props.rows.map((row) => (
              <CategoryRow key={row.title} row={row} />
            ))}
          </View>
        ) : (
          <View style={styles.empty}>
            <View style={styles.emptyDisc}>
              <Search color={g.green} size={28} />
            </View>
            <GText bold size={16} style={styles.centre}>
              {tc(webCategoryDirectory.emptyTitle)}
            </GText>
            <GText color={g.ink2} size={14} style={styles.centre}>
              {tc(webCategoryDirectory.emptyBody)}
            </GText>
          </View>
        )}
        {props.totalPages > 1 ? (
          <CategoryDirectoryPagination activePage={props.page} onChangePage={props.onPage} totalPages={props.totalPages} />
        ) : null}
      </ScrollView>
    </View>
  );
}

/** One category: grey icon on a Surface disc, name, shop count, its first shops' logos, arrow. */
function CategoryRow({ row }: { row: CategoryGuideRow }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const Icon = getCategoryIcon(row.title, row.iconKey);
  const shops = `${row.count} ${tc(webShopDirectory.resultsUnit)}`;
  return (
    // Today's merchant_category_select fires on the Link, before it navigates.
    <Link asChild href={row.href as never} onPress={() => trackCategorySelect(null, { categoryName: row.title, source: "category_directory" })}>
      <MotionPressable
        hoverLift={false}
        pressScale={motion.scale.subtlePress}
        accessibilityLabel={`${tc(row.title)} ${shops}`}
        accessibilityRole="link"
        // A plain style: the Link's Slot drops a pressed-state style function on web.
        style={styles.row}
        testID={`categories-row-${row.title}`}
      >
        <View style={styles.disc} testID="categories-row-disc">
          <Icon color={g.ink2} size={22} />
        </View>
        <View style={styles.words}>
          <GText bold numberOfLines={1} size={14}>
            {tc(row.title)}
          </GText>
          <GText color={g.ink3} size={12}>
            {shops}
          </GText>
        </View>
        <View style={styles.logos}>
          {row.logos.slice(0, ROW_LOGOS).map((logo, index) => (
            <View key={logo.brand} style={[styles.logoRing, index > 0 ? styles.overlap : null]} testID={`categories-row-logo-${index}`}>
              {logo.logoUri ? (
                <Image accessibilityIgnoresInvertColors source={{ uri: logo.logoUri }} style={styles.logo} />
              ) : (
                <View style={[styles.logo, styles.initials]}>
                  <GText bold color={g.ink2} size={10}>
                    {directoryBrandInitials(logo.brand)}
                  </GText>
                </View>
              )}
            </View>
          ))}
        </View>
        <ChevronRight color={g.ink3} size={16} />
      </MotionPressable>
    </Link>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    centre: { textAlign: "center" },
    disc: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 999,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    empty: { alignItems: "center", gap: 8, marginTop: 32 },
    emptyDisc: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 56,
      justifyContent: "center",
      marginBottom: 8,
      width: 56,
    },
    initials: { alignItems: "center", backgroundColor: g.surface, justifyContent: "center" },
    list: { marginTop: 8 },
    logo: { borderRadius: 999, height: LOGO - 4, width: LOGO - 4 },
    logoRing: { backgroundColor: g.card, borderRadius: 999, padding: 2 },
    logos: { alignItems: "center", flexDirection: "row" },
    overlap: { marginLeft: -8 },
    page: { paddingHorizontal: GUIDE_EDGE },
    root: { backgroundColor: g.page, flex: 1 },
    row: {
      alignItems: "center",
      borderBottomColor: g.line,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: 12,
      minHeight: 68,
    },
    search: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 999,
      flexDirection: "row",
      gap: 8,
      height: 44,
      marginTop: 16,
      paddingHorizontal: 16,
    },
    searchInput: { color: g.ink, flex: 1, fontSize: 14, minWidth: 0, paddingVertical: 0 },
    spacer: { width: 44 },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
    words: { flex: 1, minWidth: 0 },
  });
