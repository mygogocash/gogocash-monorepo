import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useRouter } from "expo-router";
import { isDesignMixOn } from "@mobile/design/designMix";
import { CategoryGlyph } from "@mobile/components/CategoryGlyph";
import {
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  resolveCategoryExploreStores,
  resolveCategoryIconImages,
  resolveCategoryIconKeys,
  resolveCategoryList,
} from "@mobile/account/directoryCatalogResource";
import { useCategoryOfferBrowse } from "@mobile/account/useCategoryOfferBrowse";
import { BrandCard } from "@mobile/components/BrandCard";
import { getCategoryGridMetrics } from "@mobile/screens/categoryDetailGrid";
import { DirectorySearchPanel } from "@mobile/screens/discovery/DirectorySearchPanel";
import { getMobileEnv } from "@mobile/config/env";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { resolveCategoryChips } from "@mobile/catalog/categoryChips";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import {
  getDesktopShellOffset,
  getResponsiveHomeLayoutMetrics,
  mobileShellLayout,
  type WebCategoryExploreSort,
  webCategoryExploreHealthBeauty,
  webShopDirectory,
} from "@mobile/design/webDesignParity";
import { useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { ShopsGuide, type ShopsGuideWords } from "@mobile/screens/guide/shops/ShopsGuide";
import { useGuideDirectorySheet } from "@mobile/screens/guide/shops/guideDirectorySheet";
import { brandHref } from "@mobile/screens/home/homeHelpers";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { goBackOr } from "@mobile/navigation/goBackOr";

// react-native-web leaves a persistent focus outline box on Pressable/anchor elements after a mouse
// click; suppress it on the category sidebar items and sort pills (a11y role/label are unaffected).
const webPressableFocusReset = {
  outlineStyle: "none",
  outlineWidth: 0,
} as unknown as ViewStyle;

function safeDecodeCategoryName(categoryName?: string): string {
  if (!categoryName) {
    return webCategoryExploreHealthBeauty.category;
  }

  try {
    return decodeURIComponent(categoryName);
  } catch {
    return categoryName;
  }
}

function categoryHref(category: string) {
  if (category === "All") {
    return "/brand";
  }

  return `/category/${encodeURIComponent(category)}`;
}

function getVisibleStoreCountLabel(count: number) {
  if (count === webCategoryExploreHealthBeauty.stores.length) {
    return webCategoryExploreHealthBeauty.storeCountLabel;
  }

  return `${count} ${count === 1 ? "brand" : "brands"}`;
}

export function CustomerCategoryDetailScreen({ categoryName }: { categoryName?: string }) {
  const styles = useThemedStyles(createCategoryDetailScreenStyles);
  const tc = useCopy();
  const region = useCatalogCountry();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const isDesktop = homeLayout.isDesktop;
  const showBottomNav = !isDesktop;
  const router = useRouter();
  // Local design mix: one category's page, design A = the All shops page opened
  // on the category (owner, 2026-10-10). It has a back arrow, so the hosted bar
  // stands down while it is in front.
  const categoryPageGuide = !isDesktop && isDesignMixOn("guideCategoryPage");
  const screenFocused = useScreenFocused();
  useSuppressHostedBottomNav(categoryPageGuide && screenFocused);
  // The guide's open sheet sits above the layout switch: the guide draws only below the
  // desktop line (1024), so a crossing unmounts it, and a sheet left open is open again on return.
  const sortSheet = useGuideDirectorySheet();
  // The design guide's glass bar stays outside the scroll area: react-native-web's
  // ScrollView would carry a fixed bar along with the list.
  const webBottomNavInScroll =
    showBottomNav && Platform.OS === "web" && !isDesignMixOn("guideDock");
  const category = safeDecodeCategoryName(categoryName);
  const [searchQuery, setSearchQuery] = useState("");
  // #437 — default Sort by to All (unforced catalog order), not Highest Cashback.
  const [sortBy, setSortBy] = useState<WebCategoryExploreSort>("all");
  const liveBackend = getMobileEnv().accountDataSource === "backend";
  // #438 — category-scoped `/offer?category=` browse (not home brandCatalog page-1).
  const categoryBrowse = useCategoryOfferBrowse(category, liveBackend);
  const categoryResource = useCustomerAccountResource({
    fixtureData: webCategoryExploreHealthBeauty.categories,
    resourceId: "categoryList",
  });
  const categoryIconKeys = resolveCategoryIconKeys(
    categoryResource.source,
    categoryResource.data,
  );
  const categoryIconImages = resolveCategoryIconImages(
    categoryResource.source,
    categoryResource.data,
  );
  const directoryCategories = resolveCategoryList(
    categoryResource.source,
    categoryResource.data,
    webCategoryExploreHealthBeauty.categories,
  );
  const catalogSource = liveBackend ? "backend" : "fixtures";
  const stores = useMemo(
    () =>
      resolveCategoryExploreStores({
        category,
        data: categoryBrowse.data,
        query: searchQuery,
        regionCode: region,
        sortBy,
        source: catalogSource,
      }),
    [catalogSource, category, categoryBrowse.data, region, searchQuery, sortBy]
  );
  const gridMetrics = getCategoryGridMetrics({
    contentWidth: homeLayout.contentWidth,
    isDesktop,
    viewportWidth: width,
  });
  // Interpolated with a dynamic category; wrapped as whole catalog units so the Health & Beauty
  // variant hits the shared catalog (webCategoryExploreHealthBeauty.title/subtitle/searchPlaceholder)
  // and other categories fall back to English. Not split into fragments (would be ungrammatical in Thai).
  const title = tc(`Explore your Favorite ${category}`);
  const subtitle = tc(
    `Find cashback deals from brands in ${category}. Search and sort to narrow results.`
  );
  const searchPlaceholder = tc(`Search within ${category}`);
  // Pull to refresh on the picked page: this category's shops and the chip list, read again.
  const pull = usePullToRefresh(() => Promise.all([categoryBrowse.refetch(), categoryResource.retry()]));

  if (categoryPageGuide) {
    // Today's words on the All shops page: the category's own name heads it, All
    // shops' search words replace the English "Search within …", today's empty words.
    const words: ShopsGuideWords = {
      emptyBody: "Try another brand or clear the search field.",
      emptyTitle: "No stores match that search.",
      searchLabel: webShopDirectory.searchLabel,
      searchPlaceholder: webShopDirectory.searchPlaceholder,
      sortLabel: webCategoryExploreHealthBeauty.sortLabel,
      sortPills: webCategoryExploreHealthBeauty.sortPills,
      title: category,
    };
    return (
      <ShopsGuide
        categories={resolveCategoryChips(directoryCategories, category)}
        category={category}
        count={`${stores.length} ${tc(webShopDirectory.resultsUnit)}`}
        onBack={() => goBackOr(router, "/category")}
        onCategory={(value) => {
          if (value !== category) router.push(categoryHref(value) as never);
        }}
        onPage={() => {}}
        onQuery={setSearchQuery}
        onRefresh={pull.onRefresh}
        onSort={(value) => setSortBy(value as WebCategoryExploreSort)}
        page={1}
        query={searchQuery}
        refreshing={pull.refreshing}
        sheetState={sortSheet}
        sort={sortBy}
        stores={stores.map((store) => ({ ...store, href: store.href ?? brandHref(store.brand), id: store.id ?? store.brand }))}
        totalPages={1}
        words={words}
      />
    );
  }

  const categoryContent = (
    <>
      <View style={styles.header}>
        <Text numberOfLines={2} style={[styles.title, isDesktop ? styles.titleDesktop : null]}>
          {title}
          <Text style={styles.titleIcon}> 🔎</Text>
        </Text>
        <Text numberOfLines={3} style={styles.subtitle}>
          {subtitle}
        </Text>
      </View>

      <View style={[styles.categoryLayout, isDesktop ? styles.categoryLayoutDesktop : null]}>
        <CategoryAside
          activeCategory={category}
          categories={directoryCategories}
          categoryIconImages={categoryIconImages}
          categoryIconKeys={categoryIconKeys}
          isDesktop={isDesktop}
        />

        <View
          style={[
            styles.resultsColumn,
            isDesktop
              ? {
                  gap: spacing.lg,
                  width: gridMetrics.gridWidth,
                }
              : null,
          ]}
        >
          <DirectorySearchPanel
            activeSort={sortBy}
            onSearchChange={setSearchQuery}
            onSelectSort={(value) => {
              // A new sort is a value changed (fire-and-forget; web no-op).
              if (value !== sortBy) playHaptic("segmentChange");
              setSortBy(value as WebCategoryExploreSort);
            }}
            resultsLabel={tc(getVisibleStoreCountLabel(stores.length))}
            searchLabel={searchPlaceholder}
            searchPlaceholder={searchPlaceholder}
            searchValue={searchQuery}
            sortLabel={webCategoryExploreHealthBeauty.sortLabel}
            sortPills={webCategoryExploreHealthBeauty.sortPills}
          />

          {stores.length > 0 ? (
            <View style={[styles.storeGrid, { gap: gridMetrics.gap }]}>
              {stores.map((store, index) =>
                gridMetrics.cardSize === "S" ? (
                  <BrandCard
                    accessibilityLabel={store.brand}
                    brand={store.brand}
                    brandDetailSourceSection="explore"
                    cardHeight={gridMetrics.cardHeight}
                    cardWidth={gridMetrics.cardWidth}
                    cashback={store.cashback}
                    href={store.href}
                    key={store.href ?? store.brand}
                    logoUri={store.logoUri}
                    showFavoriteHeart
                    scaleWithWidth={gridMetrics.scaleWithWidth}
                    size="S"
                    testID={`category-result-card-${index}`}
                    tint={store.tint}
                  />
                ) : (
                  <BrandCard
                    accessibilityLabel={store.brand}
                    brand={store.brand}
                    brandDetailSourceSection="explore"
                    cardHeight={gridMetrics.cardHeight}
                    cardWidth={gridMetrics.cardWidth}
                    cashback={store.cashback}
                    href={store.href}
                    key={store.href ?? store.brand}
                    logoUri={store.logoUri}
                    scaleWithWidth={gridMetrics.scaleWithWidth}
                    size="L"
                    testID={`category-result-card-${index}`}
                    tint={store.tint}
                  />
                )
              )}
            </View>
          ) : (
            <View style={styles.emptyState}>
              <Text style={styles.emptyTitle}>{tc("No stores match that search.")}</Text>
              <Text style={styles.emptyBody}>{tc("Try another brand or clear the search field.")}</Text>
            </View>
          )}
        </View>
      </View>
    </>
  );

  // DESKTOP: full-bleed shell so the footer's negative-margin breakout reaches the
  // viewport edge. Page content stays capped + centered at contentMaxWidth via an
  // inner cap; only the footer escapes the cap. Mirrors CustomerHomeScreen.
  if (isDesktop) {
    return (
      <View style={styles.viewport}>
        <View style={styles.desktopShellFrame}>
          <ScrollView
            contentContainerStyle={[
              styles.pageDesktopFullBleed,
              {
                // Match the Explore brand/shop/product directories' navbar->content gap.
              paddingTop: Math.max(8, insets.top + 8),
              },
            ]}
            showsVerticalScrollIndicator={false}
          >
            <View
              style={[
                styles.desktopContentCap,
                {
                  maxWidth: homeLayout.contentMaxWidth,
                  paddingHorizontal: homeLayout.contentHorizontalPadding,
                },
              ]}
            >
              {categoryContent}
            </View>
            <View
              style={[
                styles.desktopFooterCap,
                styles.desktopFooter,
                { maxWidth: homeLayout.contentMaxWidth },
              ]}
            >
              <CustomerDesktopFooter
                horizontalPadding={desktopFooterHorizontalOffset}
                viewportWidth={width}
              />
            </View>
          </ScrollView>
        </View>
      </View>
    );
  }

  // MOBILE: unchanged — capped phoneFrame, padded ScrollView, bottom nav.
  return (
    <View style={styles.viewport}>
      <View style={[styles.phoneFrame, { maxWidth: homeLayout.contentMaxWidth }]}>
        <ScrollView
          {...bottomNavScrollProps}
          contentContainerStyle={[
            styles.page,
            {
              paddingBottom: showBottomNav
                ? mobileShellLayout.bottomNavClearance + 24
                : mobileShellLayout.desktopBottomClearance,
              paddingHorizontal: homeLayout.contentHorizontalPadding,
              // Match the Explore brand/shop/product directories' navbar->content gap.
              paddingTop: Math.max(8, insets.top + 8),
            },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {categoryContent}
          <CustomerDesktopFooterSlot
            horizontalPadding={homeLayout.contentHorizontalPadding}
            style={styles.desktopFooter}
          />
          {webBottomNavInScroll ? (
            <CustomerMobileBottomNav
              bottomInset={insets.bottom}
              webScrollContainerChild
            />
          ) : null}
        </ScrollView>

        {showBottomNav && !webBottomNavInScroll ? (
          <CustomerMobileBottomNav bottomInset={insets.bottom} />
        ) : null}
      </View>
    </View>
  );
}

/**
 * #1416 — leave a sliver of the previous chip visible when scrolling the active
 * one into view, so the row reads as scrollable rather than as if it begins at
 * the selected category.
 */
const CATEGORY_CHIP_SCROLL_INSET = 12;

function CategoryAside({
  activeCategory,
  categories,
  categoryIconImages,
  categoryIconKeys,
  isDesktop,
}: {
  activeCategory: string;
  categories: readonly string[];
  categoryIconImages?: Readonly<Record<string, string>>;
  categoryIconKeys?: Readonly<Record<string, string>>;
  isDesktop: boolean;
}) {
  const styles = useThemedStyles(createCategoryDetailScreenStyles);
  const tc = useCopy();
  const scrollRef = useRef<ScrollView | null>(null);
  const chipOffsets = useRef<Record<string, number>>({});
  // Live GET /offer/get-category/list when the resource is backend-backed;
  // fixture taxonomy is only the fallback. The member's actual category always
  // gets a chip — see resolveCategoryChips.
  const chips = useMemo(
    () => resolveCategoryChips(categories, activeCategory),
    [activeCategory, categories],
  );

  /*
   * #1416 — the tapped category is selected but can open off-screen.
   *
   * The chip row is a horizontal ScrollView with no ref, so it always started at
   * scroll 0. Tapping a category far along the list (Health & Beauty, Travel)
   * landed on its page with the row still showing "All" and the first few chips
   * — which reads as "All is selected" even though `active` is derived correctly
   * from the route param. Scrolling the active chip into view is the missing
   * half.
   *
   * Desktop is a vertical list that shows every chip at once, so it needs none
   * of this.
   */
  const scrollChipIntoView = useCallback(
    (offset: number | undefined) => {
      if (isDesktop || offset === undefined) return;
      scrollRef.current?.scrollTo({
        animated: false,
        x: Math.max(0, offset - CATEGORY_CHIP_SCROLL_INSET),
      });
    },
    [isDesktop],
  );

  /*
   * Covers a LATER category change, once offsets are known. It cannot cover the
   * first paint: on mount `chipOffsets.current[activeCategory]` is undefined
   * because onLayout has not run, and onLayout writes to a REF — which triggers
   * no re-render, so this effect never ran again. That is why the scroll shipped
   * in cd3c1280 never actually moved the row. The onLayout handler below is the
   * half that fires on first paint.
   */
  useEffect(() => {
    scrollChipIntoView(chipOffsets.current[activeCategory]);
  }, [activeCategory, scrollChipIntoView]);

  return (
    <View style={[styles.categoryAside, isDesktop ? styles.categoryAsideDesktop : null]}>
      <Text style={[styles.categoryHeading, isDesktop ? styles.categoryHeadingDesktop : null]}>
        {tc("Categories")}
      </Text>
      {isDesktop ? <View style={styles.desktopDivider} /> : null}
      <ScrollView
        contentContainerStyle={[
          styles.categoryNav,
          isDesktop ? styles.categoryNavDesktop : styles.categoryNavMobile,
        ]}
        horizontal={!isDesktop}
        ref={scrollRef}
        showsHorizontalScrollIndicator={false}
      >
        {chips.map((category) => (
          <View
            key={category}
            onLayout={(event) => {
              const { x } = event.nativeEvent.layout;
              chipOffsets.current[category] = x;
              // First paint: the effect above already ran with no offset to use.
              if (category === activeCategory) scrollChipIntoView(x);
            }}
          >
            <CategoryNavItem
              active={category === activeCategory}
              category={category}
              iconImageUrl={categoryIconImages?.[category]}
              iconKey={categoryIconKeys?.[category]}
              isDesktop={isDesktop}
            />
          </View>
        ))}
      </ScrollView>
      {!isDesktop ? <View style={styles.mobileDivider} /> : null}
    </View>
  );
}

function CategoryNavItem({
  active,
  category,
  iconImageUrl,
  iconKey,
  isDesktop,
}: {
  active: boolean;
  category: string;
  iconImageUrl?: string;
  iconKey?: string;
  isDesktop: boolean;
}) {
  const styles = useThemedStyles(createCategoryDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const iconColor = active
    ? pickThemed(colors, colors.white, colors.onPrimaryDark)
    : colors.accent;

  return (
    <Link asChild href={categoryHref(category) as never}>
      <MotionPressable
        accessibilityRole="link"
        pressScale={motion.scale.subtlePress}
        style={StyleSheet.flatten([
          styles.categoryNavItem,
          isDesktop ? styles.categoryNavItemDesktop : styles.categoryNavItemMobile,
          active ? styles.categoryNavItemActive : null,
          webPressableFocusReset,
        ])}
      >
        <View style={styles.categoryIconCell}>
          <CategoryGlyph
            category={category}
            color={iconColor}
            iconKey={iconKey}
            imageUrl={iconImageUrl}
            size={isDesktop ? 22 : 20}
          />
        </View>
        <Text
          numberOfLines={1}
          style={[styles.categoryNavText, active ? styles.categoryNavTextActive : null]}
        >
          {tc(category)}
        </Text>
      </MotionPressable>
    </Link>
  );
}

export function createCategoryDetailScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  viewport: {
    alignItems: "center",
    backgroundColor: colors.background,
    flex: 1,
  },
  phoneFrame: {
    backgroundColor: colors.background,
    flex: 1,
    position: "relative",
    width: "100%",
  },
  desktopShellFrame: {
    backgroundColor: colors.background,
    flex: 1,
    position: "relative",
    width: "100%",
  },
  desktopContentCap: {
    alignSelf: "center",
    // Shared desktop page rhythm: clear the sticky header, separate sections.
    gap: mobileShellLayout.desktopPageSectionGap,
    paddingTop: mobileShellLayout.desktopPageTopGap,
    width: "100%",
  },
  desktopFooterCap: {
    alignSelf: "center",
    width: "100%",
  },
  pageDesktopFullBleed: {
    paddingHorizontal: 0,
  },
  page: {
    gap: spacing.homeStackGap,
  },
  desktopFooter: {
    marginTop: 0,
  },
  header: {
    gap: spacing.md,
    marginBottom: 28,
  },
  title: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 28,
    fontWeight: "800",
    lineHeight: 34,
  },
  titleDesktop: {
    fontSize: 42,
    lineHeight: 44,
  },
  titleIcon: {
    fontSize: 28,
    lineHeight: 30,
  },
  subtitle: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: typography.bodyWeight,
    lineHeight: 26,
    maxWidth: 680,
  },
  categoryLayout: {
    gap: 28,
  },
  categoryLayoutDesktop: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: spacing.xl,
  },
  categoryAside: {
    gap: 20,
    width: "100%",
  },
  categoryAsideDesktop: {
    backgroundColor: colors.fieldMuted,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    padding: spacing.lg,
    width: 280,
  },
  categoryHeading: sectionHeaderStyle(colors),
  categoryHeadingDesktop: {
    color: colors.accent,
  },
  desktopDivider: {
    backgroundColor: colors.border,
    height: 1,
    width: "100%",
  },
  mobileDivider: {
    backgroundColor: colors.border,
    height: 1,
    width: "100%",
  },
  categoryNav: {
    gap: spacing.sm,
  },
  categoryNavMobile: {
    paddingBottom: 2,
  },
  categoryNavDesktop: {
    flexDirection: "column",
    width: "100%",
  },
  categoryNavItem: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  categoryNavItemMobile: {
    borderRadius: radii.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
  },
  categoryNavItemDesktop: {
    borderRadius: radii.md,
    minHeight: 52,
    padding: spacing.md,
    width: "100%",
  },
  categoryNavItemActive: {
    backgroundColor: colors.primary,
  },
  categoryIconCell: {
    alignItems: "center",
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  categoryNavText: {
    color: colors.ink,
    flexShrink: 1,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: typography.bodyWeight,
    lineHeight: 20,
  },
  categoryNavTextActive: {
    color: colors.onPrimary,
    fontWeight: "600",
  },
  resultsColumn: {
    gap: spacing.lg,
    minWidth: 0,
    width: "100%",
  },
  filterCard: {
    backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.9)", colors.card),
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    gap: spacing.md,
    padding: spacing.md,
    boxShadow: shadows.cardCss,
  },
  searchBox: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.controlLine,
    borderRadius: radii.chip,
    borderWidth: 1,
    flexDirection: "row",
    gap: spacing.sm,
    minHeight: 48,
    // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
    overflow: "hidden",
    paddingHorizontal: spacing.md,
    boxShadow: shadows.cardCss,
  },
  searchInput: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: typography.bodyWeight,
    minWidth: 0,
    padding: 0,
  },
  sortRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  sortLabel: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "600",
    lineHeight: 24,
    marginRight: spacing.xs,
  },
  sortPill: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.chip,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 34,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  sortPillActive: {
    backgroundColor: pickThemed(colors, colors.accent, colors.primaryDark),
    borderColor: pickThemed(colors, colors.accent, colors.primaryDark),
  },
  lowestSortPill: {
    paddingHorizontal: 16,
  },
  sortPillText: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: typography.bodyWeight,
    lineHeight: 20,
  },
  sortPillTextActive: {
    color: pickThemed(colors, colors.white, colors.onPrimaryDark),
  },
  storeCount: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: typography.bodyWeight,
    lineHeight: 22,
    marginLeft: "auto",
    textAlign: "right",
  },
  storeGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    width: "100%",
  },
  emptyState: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    gap: spacing.xs,
    padding: spacing.lg,
  },
  emptyTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.title,
    fontWeight: "800",
  },
  emptyBody: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.body,
    lineHeight: 22,
  },
});
}
