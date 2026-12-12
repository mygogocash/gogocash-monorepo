import { useCallback, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import { designMixPageTitle } from "@mobile/design/designMixType";
import {
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { useSpecificPageBanner } from "@mobile/account/specificPageBannerResource";
import { useDirectoryOfferBrowse } from "@mobile/account/useDirectoryOfferBrowse";
import { useDirectoryOfferSearch } from "@mobile/account/useDirectoryOfferSearch";
import {
  filterDirectoryStores,
  getFixtureBrandDirectoryResults,
  resolveCategoryIconImages,
  resolveCategoryIconKeys,
  resolveCategoryList,
} from "@mobile/account/directoryCatalogResource";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { useBottomNavHosted, useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { isDesignMixOn } from "@mobile/design/designMix";
import { ShopsGuide } from "@mobile/screens/guide/shops/ShopsGuide";
import { useGuideDirectorySheet } from "@mobile/screens/guide/shops/guideDirectorySheet";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createDiscoveryScreenStyles } from "./customerDiscoveryStyles";

import {
  getBrandDirectoryGridMetrics,
  getDesktopShellOffset,
  getResponsiveHomeLayoutMetrics,
  webBrandDirectory,
  type WebBrandDirectorySort,
} from "@mobile/design/webDesignParity";

import { BrandCard } from "@mobile/components/BrandCard";
import {
  getBrandCardLargeHeight,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { BrandDirectoryCategoryAside } from "./BrandDirectoryCategoryAside";
import { DirectorySearchPanel } from "./DirectorySearchPanel";
import { DirectoryVirtualizedGrid } from "./directoryVirtualizedGrid";
import { type BrandDirectoryStore } from "./discoveryTypes";
import { ShopDirectoryPagination } from "./ShopDirectoryPagination";
import { SpecificPageBannerCarousel } from "./SpecificPageBannerCarousel";

export function CustomerBrandDirectoryScreen() {
  const styles = useThemedStyles(createDiscoveryScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const region = useCatalogCountry();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  // The (tabs) layout renders one dock outside the scene; only the stack
  // routes that reach this screen still render their own.
  const bottomNavHosted = useBottomNavHosted();
  const router = useRouter();
  // Local design mix: Explore Brands as the All shops page (owner, 2026-10-10). It
  // has a back arrow, so the hosted bar stands down while it is in front.
  const brandsGuide = !homeLayout.isDesktop && isDesignMixOn("guideBrands");
  const screenFocused = useScreenFocused();
  useSuppressHostedBottomNav(brandsGuide && screenFocused);
  // The guide's open sheet sits above the layout switch: the guide draws only below the
  // desktop line (1024), so a crossing unmounts it, and a sheet left open is open again on return.
  const sortSheet = useGuideDirectorySheet();
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [sortBy, setSortBy] = useState<WebBrandDirectorySort>("all");
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = webBrandDirectory.pagination.pageSize;
  const sidebarWidth = homeLayout.isDesktop ? 280 : homeLayout.contentWidth;
  const layoutGap = homeLayout.isDesktop ? 32 : 20;
  const gridContentWidth = homeLayout.isDesktop
    ? Math.max(0, homeLayout.contentWidth - sidebarWidth - layoutGap)
    : homeLayout.contentWidth;
  const gridMetrics = getBrandDirectoryGridMetrics({
    contentWidth: gridContentWidth,
    viewportWidth: width,
  });
  // Probe backend vs fixture; home brandCatalog page-1 is not used for the grid (#462).
  const catalogResource = useCustomerAccountResource<OfferListResponse, OfferListResponse>({
    fixtureData: { data: [], limit: 80, page: 1, total: 0, totalPages: 0 },
    resourceId: "brandCatalog",
  });
  const categoryResource = useCustomerAccountResource({
    fixtureData: webBrandDirectory.categories,
    resourceId: "categoryList",
  });
  const specificPageBanner = useSpecificPageBanner("brand", webBrandDirectory.promo);
  const directoryCategories = resolveCategoryList(
    categoryResource.source,
    categoryResource.data,
    webBrandDirectory.categories
  );
  const directoryCategoryIconKeys = resolveCategoryIconKeys(
    categoryResource.source,
    categoryResource.data,
  );
  const directoryCategoryIconImages = resolveCategoryIconImages(
    categoryResource.source,
    categoryResource.data,
  );
  const liveBackend = catalogResource.source === "backend";
  const directoryBrowse = useDirectoryOfferBrowse(liveBackend && !searchQuery.trim());
  const directorySearch = useDirectoryOfferSearch(searchQuery, liveBackend);
  const brandResults = useMemo(() => {
    if (liveBackend && searchQuery.trim()) {
      if (directorySearch.status !== "ready" || !directorySearch.stores) {
        return [];
      }

      return filterDirectoryStores({
        category: selectedCategory,
        query: "",
        sortBy,
        stores: directorySearch.stores,
      });
    }

    if (liveBackend) {
      if (directoryBrowse.status !== "ready" || !directoryBrowse.stores) {
        return [];
      }

      return filterDirectoryStores({
        category: selectedCategory,
        query: "",
        sortBy,
        stores: directoryBrowse.stores,
      });
    }

    return getFixtureBrandDirectoryResults({
      category: selectedCategory,
      query: searchQuery,
      regionCode: region,
      sortBy,
    });
  }, [
    directoryBrowse.status,
    directoryBrowse.stores,
    directorySearch.status,
    directorySearch.stores,
    liveBackend,
    region,
    searchQuery,
    selectedCategory,
    sortBy,
  ]);
  const totalPages = Math.max(1, Math.ceil(brandResults.length / pageSize));
  const activePage = Math.min(currentPage, totalPages);
  const visibleBrands = brandResults.slice((activePage - 1) * pageSize, activePage * pageSize);
  const resultsLabel = `${brandResults.length} ${tc(webBrandDirectory.resultsUnit)}`;

  const updateSearchQuery = (value: string) => {
    setSearchQuery(value);
    setCurrentPage(1);
  };
  const updateCategory = (value: string) => {
    if (value !== selectedCategory) playHaptic("segmentChange");
    setSelectedCategory(value);
    setCurrentPage(1);
  };
  // Pull to refresh: back to the first page, every list this page draws read again,
  // and the spinner up until they are in.
  const { onRefresh, refreshing } = usePullToRefresh(() => {
    setCurrentPage(1);
    return Promise.all([catalogResource.retry(), categoryResource.retry(), specificPageBanner.retry()]);
  });
  // Sized for the shared BrandCard this grid renders. The retired bespoke card
  // reserved a two-line name, which left ~40px dead under every card.
  // Owner call 2026-08-06 — phones scale the whole card from its width; the
  // directory grid reaches 193pt at 430 and 234pt at 600, well past the 176pt
  // canonical, so the frozen type left a big logo over small text. Tablet and
  // desktop keep today's capped numbers. The row height MUST use the same flag
  // as the card it reserves space for.
  const cardScaleOptions = homeLayout.designVersion === "mobile"
    ? PHONE_CARD_SCALE
    : undefined;
  const brandDirectoryRowHeight = getBrandCardLargeHeight(
    gridMetrics.cardWidth,
    cardScaleOptions,
  );
  const renderBrandDirectoryCard = useCallback(
    (store: BrandDirectoryStore) => (
      // Unified with the shared BrandCard (size "L") used by the home rails, Top Brands,
      // category + shop-detail surfaces — so every brand card renders identically (logo
      // tile, favorite heart pinned bottom-right, single-line name, cashback row) instead
      // of the bespoke BrandDirectoryStoreCard that drifted from that component.
      <BrandCard
        accessibilityLabel={`${store.brand} ${store.cashback} cashback`}
        brand={store.brand}
        brandDetailSourceSection="explore"
        cardHeight={brandDirectoryRowHeight}
        cardWidth={gridMetrics.cardWidth}
        cashback={store.cashback}
        href={store.href}
        id={store.id}
        label={store.label}
        logoUri={store.logoUri}
        showGrabCoupon={store.showGrabCoupon}
        expireInDays={store.expireInDays}
        isPlatform={store.isPlatform}
        isTopBrand={store.isTopBrand}
        scaleWithWidth={Boolean(cardScaleOptions)}
        size="L"
        testID={`brand-directory-card-${store.id}`}
        tint={store.tint}
      />
    ),
    [brandDirectoryRowHeight, gridMetrics.cardWidth]
  );

  const brandContent = (
    <>
      {specificPageBanner.promo ? (
        <SpecificPageBannerCarousel
          contentWidth={homeLayout.contentWidth}
          isDesktop={homeLayout.isDesktop}
          pageTarget={specificPageBanner.target}
          promo={specificPageBanner.promo}
        />
      ) : null}

      <View style={styles.shopDirectoryHeader}>
        <View style={styles.shopDirectoryTitleRow}>
          <Text
            style={[
              styles.shopDirectoryTitle,
              homeLayout.isDesktop ? styles.shopDirectoryTitleDesktop : null,
              // Local design mix: page titles at 16 Bold (owner, 2026-10-07).
              designMixPageTitle(),
            ]}
          >
            {tc(webBrandDirectory.title)}
          </Text>
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no"
            style={[styles.shopDirectoryTitleIcon, designMixPageTitle()]}
          >
            {webBrandDirectory.titleIcon}
          </Text>
        </View>
        <Text style={styles.shopDirectorySubtitle}>{tc(webBrandDirectory.subtitle)}</Text>
      </View>

      <View
        style={[
          styles.shopDirectoryLayout,
          homeLayout.isDesktop ? styles.shopDirectoryLayoutDesktop : null,
          { gap: layoutGap },
        ]}
      >
        <BrandDirectoryCategoryAside
          activeCategory={selectedCategory}
          categories={directoryCategories}
          categoryIconImages={directoryCategoryIconImages}
          categoryIconKeys={directoryCategoryIconKeys}
          isDesktop={homeLayout.isDesktop}
          onSelectCategory={updateCategory}
          width={sidebarWidth}
        />

        <View style={[styles.shopDirectoryMain, { width: gridContentWidth }]}>
          <DirectorySearchPanel
            activeSort={sortBy}
            onSearchChange={updateSearchQuery}
            onSelectSort={(value) => {
              // Only a real change ticks: the sort already on changes nothing.
              if (value !== sortBy) playHaptic("segmentChange");
              setSortBy(value as WebBrandDirectorySort);
            }}
            resultsLabel={resultsLabel}
            searchLabel={tc(webBrandDirectory.searchLabel)}
            searchPlaceholder={tc(webBrandDirectory.searchPlaceholder)}
            searchValue={searchQuery}
            sortLabel={webBrandDirectory.sortLabel}
            sortPills={webBrandDirectory.sortPills}
          />

          {visibleBrands.length > 0 ? (
            <DirectoryVirtualizedGrid
              cardWidth={gridMetrics.cardWidth}
              columns={gridMetrics.columns}
              estimatedRowHeight={brandDirectoryRowHeight}
              gap={gridMetrics.gap}
              gridStyle={styles.brandDirectoryGrid}
              items={visibleBrands}
              renderItemContent={renderBrandDirectoryCard}
            />
          ) : (
            <View style={styles.shopDirectoryEmptyState}>
              <Text style={styles.shopDirectoryEmptyTitle}>{tc(webBrandDirectory.emptyTitle)}</Text>
              <Text style={styles.shopDirectoryEmptyBody}>{tc(webBrandDirectory.emptyBody)}</Text>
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

  if (brandsGuide) {
    return (
      <ShopsGuide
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
        categories={directoryCategories}
        category={selectedCategory}
        count={resultsLabel}
        onBack={() => goBackOr(router, "/")}
        onCategory={updateCategory}
        onPage={setCurrentPage}
        onQuery={updateSearchQuery}
        onRefresh={onRefresh}
        onSort={(value) => setSortBy(value as WebBrandDirectorySort)}
        page={activePage}
        query={searchQuery}
        refreshing={refreshing}
        sheetState={sortSheet}
        sort={sortBy}
        stores={visibleBrands}
        totalPages={totalPages}
        words={webBrandDirectory}
      />
    );
  }

  if (homeLayout.isDesktop) {
    return (
      <View style={styles.viewport}>
        <View style={styles.desktopShellFrame}>
          <ScrollView
            contentContainerStyle={[
              styles.shopDirectoryPage,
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
              {brandContent}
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

  return (
    <View style={styles.viewport}>
      <View style={[styles.phoneFrame, { maxWidth: homeLayout.contentMaxWidth }]}>
        <ScrollView
          {...bottomNavScrollProps}
          contentContainerStyle={[
            styles.shopDirectoryPage,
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
          {brandContent}
          <CustomerDesktopFooterSlot
            horizontalPadding={homeLayout.contentHorizontalPadding}
            style={styles.desktopFooter}
          />
        </ScrollView>
        {homeLayout.isDesktop || bottomNavHosted ? null : <CustomerMobileBottomNav bottomInset={insets.bottom} />}
      </View>
    </View>
  );
}
