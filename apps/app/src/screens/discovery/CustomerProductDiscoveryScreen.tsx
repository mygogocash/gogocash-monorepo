import { useCallback, useMemo, useState } from "react";
import {
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Search as SearchIcon } from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { useSpecificPageBanner } from "@mobile/account/specificPageBannerResource";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { useBottomNavHosted, useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { useDirectoryOfferBrowse } from "@mobile/account/useDirectoryOfferBrowse";
import { isDesignMixOn } from "@mobile/design/designMix";
import { DISCOVER_GUIDE_WORDS, DiscoverGuide } from "@mobile/screens/guide/discover/DiscoverGuide";
import { useGuideDirectorySheet } from "@mobile/screens/guide/shops/guideDirectorySheet";
import {
  DISCOVER_SAMPLES,
  discoverResults,
  withLiveShops,
} from "@mobile/screens/guide/discover/discoverGuideModel";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  filterDirectoryStoresByRegion,
  resolveCategoryIconImages,
  resolveCategoryIconKeys,
  resolveCategoryList,
} from "@mobile/account/directoryCatalogResource";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";

import { createDiscoveryScreenStyles } from "./customerDiscoveryStyles";
import { webSearchInputFocusReset } from "./directoryAssets";

import {
  getDesktopShellOffset,
  getProductDiscoveryGridMetrics,
  getProductDiscoveryResults,
  getResponsiveHomeLayoutMetrics,
  webProductDiscovery,
  webShopDirectory,
  type WebProductDiscoveryCashbackMin,
  type WebProductDiscoveryProduct,
  type WebProductDiscoverySort,
} from "@mobile/design/webDesignParity";
import { goBackOr } from "@mobile/navigation/goBackOr";

import {
  DirectoryVirtualizedGrid,
  getProductDiscoveryCardHeight,
} from "./directoryVirtualizedGrid";
import { ProductDiscoveryCard } from "./ProductDiscoveryCard";
import { ProductDiscoveryMobileFilters } from "./ProductDiscoveryMobileFilters";
import { ProductDiscoverySidebar } from "./ProductDiscoverySidebar";
import { ProductDiscoveryTermsDialog } from "./ProductDiscoveryTermsDialog";
import { ShopDirectoryPagination } from "./ShopDirectoryPagination";
import { SpecificPageBannerCarousel } from "./SpecificPageBannerCarousel";

export function CustomerProductDiscoveryScreen() {
  const styles = useThemedStyles(createDiscoveryScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const region = useCatalogCountry();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  // The (tabs) layout renders one dock outside the scene; only the stack
  // routes that reach this screen still render their own.
  const bottomNavHosted = useBottomNavHosted();
  // Local design mix: Discover, layout 1 (owner, 2026-10-11). It has a back arrow,
  // so the hosted bar stands down while it is in front (as All shops).
  const discoverGuide = !homeLayout.isDesktop && isDesignMixOn("guideDiscover");
  const screenFocused = useScreenFocused();
  useSuppressHostedBottomNav(discoverGuide && screenFocused);
  // The guide's open sheet sits above the layout switch: the guide draws only below the
  // desktop line (1024), so a crossing unmounts it, and a sheet left open is open again on return.
  const sortSheet = useGuideDirectorySheet();
  // No product data exists yet: the guide shows the drawing's samples, each on a
  // real shop from today's full shop list (its live rate and page).
  const liveShops = useDirectoryOfferBrowse(discoverGuide);
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [selectedCashbackMin, setSelectedCashbackMin] =
    useState<WebProductDiscoveryCashbackMin>(0);
  const [sortBy, setSortBy] = useState<WebProductDiscoverySort>("popular");
  const [currentPage, setCurrentPage] = useState(1);
  const [termsVisible, setTermsVisible] = useState(false);
  const [termsClosing, setTermsClosing] = useState(false);
  const pageSize = webProductDiscovery.pagination.pageSize;
  const sidebarWidth = homeLayout.isDesktop ? 280 : homeLayout.contentWidth;
  const layoutGap = homeLayout.isDesktop ? 32 : 20;
  const gridContentWidth = homeLayout.isDesktop
    ? Math.max(0, homeLayout.contentWidth - sidebarWidth - layoutGap)
    : homeLayout.contentWidth;
  const gridMetrics = getProductDiscoveryGridMetrics({
    contentWidth: gridContentWidth,
    viewportWidth: width,
  });
  const specificPageBanner = useSpecificPageBanner("discover", webProductDiscovery.promo);
  const categoryResource = useCustomerAccountResource({
    fixtureData: webProductDiscovery.categories.map((category) => category.label),
    resourceId: "categoryList",
  });
  const directoryCategoryIconKeys = resolveCategoryIconKeys(
    categoryResource.source,
    categoryResource.data,
  );
  const directoryCategoryIconImages = resolveCategoryIconImages(
    categoryResource.source,
    categoryResource.data,
  );
  const productResults = useMemo(
    () =>
      filterDirectoryStoresByRegion(
        getProductDiscoveryResults({
          category: selectedCategory,
          minCashback: selectedCashbackMin,
          query: searchQuery,
          sortBy,
        }),
        region,
      ),
    [region, searchQuery, selectedCashbackMin, selectedCategory, sortBy]
  );
  const totalPages = Math.max(1, Math.ceil(productResults.length / pageSize));
  const activePage = Math.min(currentPage, totalPages);
  const visibleProducts = productResults.slice((activePage - 1) * pageSize, activePage * pageSize);
  const resultsLabel = `${productResults.length} ${tc(webProductDiscovery.resultsUnit)}`;

  const updateSearchQuery = (value: string) => {
    setSearchQuery(value);
    setCurrentPage(1);
  };
  const updateCategory = (value: string) => {
    if (value !== selectedCategory) playHaptic("segmentChange");
    setSelectedCategory(value);
    setCurrentPage(1);
  };
  const updateCashbackMin = (value: WebProductDiscoveryCashbackMin) => {
    if (value !== selectedCashbackMin) playHaptic("segmentChange");
    setSelectedCashbackMin(value);
    setCurrentPage(1);
  };
  // Pull to refresh: back to the first page, the banner and (on the picked page) the
  // shop list that lends each card its rate read again; the spinner holds until they are in.
  const { onRefresh, refreshing } = usePullToRefresh(() => {
    setCurrentPage(1);
    return Promise.all([specificPageBanner.retry(), discoverGuide ? liveShops.refresh() : undefined]);
  });
  const openTerms = useCallback(() => {
    setTermsClosing(false);
    setTermsVisible(true);
  }, []);
  const closeTerms = () => {
    setTermsClosing(true);
    setTimeout(() => {
      setTermsVisible(false);
      setTermsClosing(false);
    }, motion.duration.fast);
  };
  const productDiscoveryRowHeight = getProductDiscoveryCardHeight(gridMetrics.cardWidth);
  const renderProductDiscoveryCard = useCallback(
    (product: WebProductDiscoveryProduct) => (
      <ProductDiscoveryCard
        cardWidth={gridMetrics.cardWidth}
        onOpenTerms={openTerms}
        product={product}
      />
    ),
    [gridMetrics.cardWidth, openTerms]
  );

  const productContent = (
    <>
      {specificPageBanner.promo ? (
        <SpecificPageBannerCarousel
          contentWidth={homeLayout.contentWidth}
          isDesktop={homeLayout.isDesktop}
          pageTarget={specificPageBanner.target}
          promo={specificPageBanner.promo}
        />
      ) : null}

      <View style={styles.productDiscoveryHeader}>
        <Text
          style={[
            styles.productDiscoveryTitle,
            homeLayout.isDesktop ? styles.productDiscoveryTitleDesktop : null,
          ]}
        >
          {tc(webProductDiscovery.title)}
        </Text>
        <Text style={styles.productDiscoverySubtitle}>{tc(webProductDiscovery.subtitle)}</Text>
        {/*
          The only way into the coupon catalogue (#2611). Before this, brand
          coupons lived exclusively inside a shop's own detail page, so a member
          without a brand in mind could not reach one. Discover is where someone
          with nothing specific in mind already is.
        */}
        <MotionPressable
          accessibilityRole="link"
          onPress={() => router.push("/coupons")}
          pressScale={motion.scale.subtlePress}
          style={styles.productDiscoveryCouponLink}
          testID="discover-coupon-browse-link"
        >
          <Text style={styles.productDiscoveryCouponLinkText}>
            {tc("Browse coupons")}
          </Text>
        </MotionPressable>
      </View>

      <View
        style={[
          styles.productDiscoveryLayout,
          homeLayout.isDesktop ? styles.productDiscoveryLayoutDesktop : null,
          { gap: layoutGap },
        ]}
      >
        {homeLayout.isDesktop ? (
          <ProductDiscoverySidebar
            activeCategory={selectedCategory}
            categoryIconImages={directoryCategoryIconImages}
            categoryIconKeys={directoryCategoryIconKeys}
            onSelectCategory={updateCategory}
            width={sidebarWidth}
          />
        ) : null}

        <View style={[styles.productDiscoveryMain, { width: gridContentWidth }]}>
          {!homeLayout.isDesktop ? (
            <ProductDiscoveryMobileFilters
              activeCashbackMin={selectedCashbackMin}
              activeCategory={selectedCategory}
              onSelectCashback={updateCashbackMin}
              onSelectCategory={updateCategory}
            />
          ) : null}

          <View style={styles.productDiscoveryFilterPanel}>
            <View style={styles.productDiscoverySearchBox}>
              <SearchIcon color={colors.muted} size={18} strokeWidth={typography.iconStrokeWidth} />
              <TextInput
                accessibilityLabel={tc(webProductDiscovery.searchLabel)}
                autoCapitalize="none"
                autoCorrect={false}
                inputMode="search"
                onChangeText={updateSearchQuery}
                placeholder={tc(webProductDiscovery.searchPlaceholder)}
                placeholderTextColor={colors.placeholder}
                returnKeyType="search"
                style={[styles.productDiscoverySearchInput, webSearchInputFocusReset]}
                value={searchQuery}
              />
            </View>

            <View style={styles.productDiscoverySortRow}>
              <Text
                numberOfLines={1}
                style={styles.productDiscoverySortLabel}
              >
                {tc(webProductDiscovery.sortLabel)}
              </Text>
              {webProductDiscovery.sortPills.map((pill) => (
                <MotionPressable
                  accessibilityRole="button"
                  key={pill.value}
                  onPress={() => {
                    // Only a real change ticks: the sort already on changes nothing.
                    if (sortBy !== pill.value) playHaptic("segmentChange");
                    setSortBy(pill.value as WebProductDiscoverySort);
                  }}
                  pressScale={motion.scale.subtlePress}
                  style={[
                    styles.productDiscoveryPill,
                    sortBy === pill.value ? styles.productDiscoveryPillActive : null,
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.directorySortPillText,
                      sortBy === pill.value ? styles.directorySortPillTextActive : null,
                    ]}
                  >
                    {tc(pill.label)}
                  </Text>
                </MotionPressable>
              ))}
              <Text style={styles.productDiscoveryResultsCount}>{resultsLabel}</Text>
            </View>
          </View>

          {visibleProducts.length > 0 ? (
            <DirectoryVirtualizedGrid
              cardWidth={gridMetrics.cardWidth}
              columns={gridMetrics.columns}
              estimatedRowHeight={productDiscoveryRowHeight}
              gap={gridMetrics.gap}
              gridStyle={styles.productDiscoveryGrid}
              items={visibleProducts}
              renderItemContent={renderProductDiscoveryCard}
            />
          ) : (
            <View style={styles.productDiscoveryEmptyState}>
              <Text style={styles.productDiscoveryEmptyTitle}>
                {tc(webProductDiscovery.emptyTitle)}
              </Text>
            </View>
          )}

          <ShopDirectoryPagination
            activePage={activePage}
            onChangePage={setCurrentPage}
            totalPages={totalPages}
          />
        </View>
      </View>
    </>
  );

  const guideCategory = selectedCategory || "All";
  const guideProducts = useMemo(
    () =>
      discoverResults({
        category: guideCategory,
        products: withLiveShops(DISCOVER_SAMPLES, liveShops.stores ?? []),
        query: searchQuery,
        sort: sortBy,
      }),
    [guideCategory, liveShops.stores, searchQuery, sortBy],
  );

  if (discoverGuide) {
    return (
      <DiscoverGuide
        banner={
          specificPageBanner.promo ? (
            <SpecificPageBannerCarousel
              contentWidth={homeLayout.contentWidth}
              isDesktop={false}
              pageTarget={specificPageBanner.target}
              promo={specificPageBanner.promo}
            />
          ) : null
        }
        categories={resolveCategoryList(categoryResource.source, categoryResource.data, webShopDirectory.categories)}
        category={guideCategory}
        count={`${guideProducts.length} ${tc("products")} ${tc("(sample)")}`}
        onBack={() => goBackOr(router, "/")}
        onCategory={(value) => updateCategory(value === "All" ? "" : value)}
        onQuery={updateSearchQuery}
        onRefresh={onRefresh}
        onRetry={liveShops.retry}
        onSort={(value) => setSortBy(value as WebProductDiscoverySort)}
        products={guideProducts}
        query={searchQuery}
        refreshing={refreshing}
        sheetState={sortSheet}
        sort={sortBy}
        status={liveShops.status === "idle" ? "loading" : liveShops.status}
        words={DISCOVER_GUIDE_WORDS}
      />
    );
  }

  const termsDialog = (
    <ProductDiscoveryTermsDialog
      closing={termsClosing}
      onClose={closeTerms}
      visible={termsVisible}
    />
  );

  if (homeLayout.isDesktop) {
    return (
      <View style={styles.viewport}>
        <View style={styles.desktopShellFrame}>
          <ScrollView
            contentContainerStyle={[
              styles.productDiscoveryPage,
              styles.pageDesktopFullBleed,
              { paddingBottom: homeLayout.pageBottomPadding },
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
              {productContent}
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
          {termsDialog}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      <View style={[styles.phoneFrame, { maxWidth: homeLayout.contentMaxWidth }]}>
        <ScrollView
          {...bottomNavScrollProps}
          contentContainerStyle={[
            styles.productDiscoveryPage,
            {
              paddingBottom: homeLayout.pageBottomPadding,
              paddingHorizontal: homeLayout.contentHorizontalPadding,
              // Was the removed decorative sticky-search pill's top inset; the
              // scroll content now owns the status-bar->content gap (same form
              // as the category directory screens). Keep the additive
              // `insets.top + 8` shape — see search-header-top-inset.test.ts.
              paddingTop: Math.max(8, insets.top + 8),
            },
          ]}
          refreshControl={
            <RefreshControl onRefresh={onRefresh} refreshing={refreshing} tintColor={colors.primaryDark} />
          }
          showsVerticalScrollIndicator={false}
        >
          {productContent}
          <CustomerDesktopFooterSlot
            horizontalPadding={homeLayout.contentHorizontalPadding}
            style={styles.desktopFooter}
          />
        </ScrollView>

        {termsDialog}
        {homeLayout.isDesktop || bottomNavHosted ? null : <CustomerMobileBottomNav bottomInset={insets.bottom} />}
      </View>
    </View>
  );
}
