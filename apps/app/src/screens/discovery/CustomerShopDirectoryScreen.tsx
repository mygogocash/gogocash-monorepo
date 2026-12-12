import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import { designMixPageTitle } from "@mobile/design/designMixType";
import {
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Search as SearchIcon } from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  type ExploreShopsPayload,
  mapExploreShopsToDirectoryStores,
} from "@mobile/account/exploreShopsResource";
import { useSpecificPageBanner } from "@mobile/account/specificPageBannerResource";
import { useDirectoryOfferSearch } from "@mobile/account/useDirectoryOfferSearch";
import { trackXtraShopView } from "@mobile/analytics/events";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  filterShopDirectoryStores,
  getFixtureShopDirectoryResults,
  resolveCategoryIconImages,
  resolveCategoryIconKeys,
  resolveCategoryList,
  resolveLiveDirectoryStores,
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
import { useXtraShopsPage } from "@mobile/account/useXtraShopsPage";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { isInvolveXtraShopsEnabled, isWebMcpEnabled } from "@mobile/config/featureFlags";
import { directoryStoreToCatalogShop } from "@mobile/webmcp/catalog";
import { getWebMcpSession, useWebMcpSnapshot } from "@mobile/webmcp/session";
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
  getResponsiveHomeLayoutMetrics,
  getShopDirectoryGridMetrics,
  webBrandDirectory,
  webShopDirectory,
  type WebShopDirectorySort,
  type WebShopType,
} from "@mobile/design/webDesignParity";

import { BrandCard } from "@mobile/components/BrandCard";
import {
  getBrandCardLargeHeight,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { DirectoryVirtualizedGrid } from "./directoryVirtualizedGrid";
import { type ShopDirectoryStore } from "./discoveryTypes";
import { ShopDirectoryCategoryAside } from "./ShopDirectoryCategoryAside";
import { ShopDirectoryPagination } from "./ShopDirectoryPagination";
import { SpecificPageBannerCarousel } from "./SpecificPageBannerCarousel";

export function CustomerShopDirectoryScreen() {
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
  // Local design mix: all shops, design C (owner, 2026-10-10). Opened from Home's
  // "See all", it has a back arrow, so the hosted bar stands down while it is in front.
  const shopsGuide = !homeLayout.isDesktop && isDesignMixOn("guideShops");
  const screenFocused = useScreenFocused();
  useSuppressHostedBottomNav(shopsGuide && screenFocused);
  // The guide's open sheet sits above the layout switch: the guide draws only below the
  // desktop line (1024), so a crossing unmounts it, and a sheet left open is open again on return.
  const sortSheet = useGuideDirectorySheet();
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const webmcp = useWebMcpSnapshot();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [selectedShopType, setSelectedShopType] = useState<WebShopType>("all");
  const [sortBy, setSortBy] =
    useState<WebShopDirectorySort>("highest_cashback");
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = webShopDirectory.pagination.pageSize;
  const sidebarWidth = homeLayout.isDesktop ? 280 : homeLayout.contentWidth;
  const layoutGap = homeLayout.isDesktop ? 32 : 20;
  const gridContentWidth = homeLayout.isDesktop
    ? Math.max(0, homeLayout.contentWidth - sidebarWidth - layoutGap)
    : homeLayout.contentWidth;
  const gridMetrics = getShopDirectoryGridMetrics({
    contentWidth: gridContentWidth,
    viewportWidth: width,
  });
  const catalogResource = useCustomerAccountResource<
    OfferListResponse,
    OfferListResponse
  >({
    fixtureData: { data: [], limit: 80, page: 1, total: 0, totalPages: 0 },
    resourceId: "brandCatalog",
  });
  const categoryResource = useCustomerAccountResource({
    fixtureData: webShopDirectory.categories,
    resourceId: "categoryList",
  });
  // #586 — Involve Commission Xtra shops, merged + badged into this directory
  // (OPEN-1 default). Flag-gated: when off (beta default), `enabled:false` skips
  // the fetch entirely and no Xtra stores are produced.
  const session = useMobileSessionSnapshot();
  const xtraShopsEnabled = isInvolveXtraShopsEnabled();
  // Local design mix: the shop page lists shops only — every Xtra shop, a page at
  // a time from the server, searched and sorted there (owner, 2026-10-11: "brand >
  // brand page, shop > shop page"). Shops carry no category yet, so a chip other
  // than All finds none.
  const shopsPage = useXtraShopsPage({
    enabled: shopsGuide && xtraShopsEnabled && selectedCategory === "All",
    page: currentPage,
    query: searchQuery,
    sort: sortBy,
  });
  const xtraResource = useCustomerAccountResource<
    ExploreShopsPayload,
    ExploreShopsPayload
  >({
    enabled: xtraShopsEnabled,
    fixtureData: { data: [] },
    resourceId: "exploreXtraShops",
  });
  // #711 REQ-ATTR-2 — thread the logged-in user's id so orphan Xtra shops exit
  // with `aff_sub=user_id:<id>` on their pre-minted trackingLink.
  const sessionUserId =
    typeof session?._id === "string" ? session._id : undefined;
  const xtraStores = useMemo(
    () =>
      xtraShopsEnabled
        ? mapExploreShopsToDirectoryStores(xtraResource.data, sessionUserId)
        : [],
    [xtraShopsEnabled, xtraResource.data, sessionUserId],
  );
  // #586 REQ-OBS-1 — one shop_view impression when the Xtra set renders (again
  // only when its size changes). Coarse props (count + region), no PII.
  // On the shops-only page the Xtra shops in view are the page from the server.
  const shownXtraCount = shopsGuide ? shopsPage.stores.length : xtraStores.length;
  useEffect(() => {
    if (shownXtraCount > 0) {
      trackXtraShopView(null, {
        count: shownXtraCount,
        source: "shop_directory",
        country: region,
      });
    }
  }, [region, shownXtraCount]);
  // Another region's shops have their own pages; start again from the first.
  useEffect(() => {
    setCurrentPage(1);
  }, [region]);
  // prettier-ignore -- single-line call pinned by specific-page-banner-screen.source.test
  const specificPageBanner = useSpecificPageBanner("shops", webShopDirectory.promo);
  const directoryCategories = resolveCategoryList(
    categoryResource.source,
    categoryResource.data,
    webShopDirectory.categories,
  );
  const directoryCategoryIconKeys = resolveCategoryIconKeys(
    categoryResource.source,
    categoryResource.data,
  );
  const directoryCategoryIconImages = resolveCategoryIconImages(
    categoryResource.source,
    categoryResource.data,
  );
  const liveStores = resolveLiveDirectoryStores(
    catalogResource.source,
    catalogResource.data,
    webShopDirectory.stores,
    region,
  );
  const directorySearch = useDirectoryOfferSearch(
    searchQuery,
    catalogResource.source === "backend",
  );
  const shopResults = useMemo(() => {
    if (catalogResource.source === "backend" && searchQuery.trim()) {
      if (directorySearch.status !== "ready" || !directorySearch.stores) {
        return [];
      }

      return filterShopDirectoryStores({
        category: selectedCategory,
        query: "",
        shopType: selectedShopType,
        sortBy,
        stores: [...xtraStores, ...directorySearch.stores],
      });
    }

    if (catalogResource.source === "backend") {
      return filterShopDirectoryStores({
        category: selectedCategory,
        query: searchQuery,
        shopType: selectedShopType,
        sortBy,
        stores: [...xtraStores, ...liveStores],
      });
    }

    return getFixtureShopDirectoryResults({
      category: selectedCategory,
      query: searchQuery,
      regionCode: region,
      shopType: selectedShopType,
      sortBy,
    });
  }, [
    catalogResource.source,
    directorySearch.status,
    directorySearch.stores,
    liveStores,
    region,
    searchQuery,
    selectedCategory,
    selectedShopType,
    sortBy,
    xtraStores,
  ]);
  const totalPages = Math.max(1, Math.ceil(shopResults.length / pageSize));
  const activePage = Math.min(currentPage, totalPages);
  const visibleStores = shopResults.slice(
    (activePage - 1) * pageSize,
    activePage * pageSize,
  );
  const resultsLabel = `${shopResults.length} ${tc(webShopDirectory.resultsUnit)}`;

  const updateSearchQuery = (value: string) => {
    setSearchQuery(value);
    setCurrentPage(1);
  };

  useEffect(() => {
    if (!isWebMcpEnabled()) return;
    getWebMcpSession().setLocalShops(
      shopResults.map(directoryStoreToCatalogShop),
    );
  }, [shopResults]);

  useEffect(() => {
    if (!isWebMcpEnabled() || webmcp.filterEpoch === 0) return;
    updateSearchQuery(webmcp.filter.query ?? "");
    if (webmcp.filter.category) {
      setSelectedCategory(webmcp.filter.category);
    }
    if (
      webmcp.filter.sort === "highest_cashback" ||
      webmcp.filter.sort === "lowest_cashback"
    ) {
      setSortBy(webmcp.filter.sort);
    }
    setCurrentPage(1);
  }, [webmcp.filter, webmcp.filterEpoch]);

  const updateCategory = (value: string) => {
    if (value !== selectedCategory) playHaptic("segmentChange");
    setSelectedCategory(value);
    setCurrentPage(1);
  };
  const updateShopType = (value: WebShopType) => {
    setSelectedShopType(value);
    setCurrentPage(1);
  };
  // Pull to refresh: back to the first page, every list this page draws read again
  // (the shops page too, on the picked page), and the spinner up until they are in.
  const { onRefresh, refreshing } = usePullToRefresh(() => {
    setCurrentPage(1);
    return Promise.all([
      catalogResource.retry(),
      categoryResource.retry(),
      specificPageBanner.retry(),
      shopsGuide ? shopsPage.refresh() : undefined,
    ]);
  });
  // Owner call 2026-08-06 — phones scale the whole card from its width; the
  // directory grid reaches 193pt at 430 and 234pt at 600, well past the 176pt
  // canonical, so the frozen type left a big logo over small text. Tablet and
  // desktop keep today's capped numbers. The row height MUST use the same flag
  // as the card it reserves space for.
  const cardScaleOptions = homeLayout.designVersion === "mobile"
    ? PHONE_CARD_SCALE
    : undefined;
  const shopDirectoryRowHeight = getBrandCardLargeHeight(
    gridMetrics.cardWidth,
    cardScaleOptions,
  );
  const renderShopDirectoryCard = useCallback(
    // The shared BrandCard (size "L") is the one big-card design — same as the
    // brand directory, home rails and Top Brands. The bespoke
    // ShopDirectoryStoreCard it replaces had drifted into a third design
    // (extra "category · shop type" meta line, different padding and logo tile).
    (store: ShopDirectoryStore) => {
      const card = (
        <BrandCard
          accessibilityLabel={`${store.brand} ${store.cashback} cashback`}
          brand={store.brand}
          brandDetailSourceSection={store.isXtra ? "xtra" : "explore"}
          cardHeight={shopDirectoryRowHeight}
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
          testID={`shop-directory-card-${store.id}`}
          tint={store.tint}
        />
      );
      // #586 REQ-APP-3 — "Xtra" boosted-cashback badge on Involve Xtra shops.
      // Screen-local overlay (does not touch the shared BrandCard). pointerEvents
      // lives in the style (RN-web deprecates the prop form) so the whole card
      // stays tappable.
      if (!store.isXtra) return card;
      return (
        <View style={styles.shopCardBadgeWrap}>
          {card}
          <View
            style={styles.shopXtraBadge}
            testID={`shop-directory-xtra-badge-${store.id}`}
          >
            <Text style={styles.shopXtraBadgeText}>Xtra</Text>
          </View>
        </View>
      );
    },
    [gridMetrics.cardWidth, shopDirectoryRowHeight, styles],
  );

  const shopContent = (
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
            testID="shop-directory-title"
          >
            {tc(webShopDirectory.title)}
          </Text>
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no"
            style={[styles.shopDirectoryTitleIcon, designMixPageTitle()]}
          >
            {webShopDirectory.titleIcon}
          </Text>
        </View>
        <Text style={styles.shopDirectorySubtitle}>
          {tc(webShopDirectory.subtitle)}
        </Text>
      </View>

      <View
        style={[
          styles.shopDirectoryLayout,
          homeLayout.isDesktop ? styles.shopDirectoryLayoutDesktop : null,
          { gap: layoutGap },
        ]}
      >
        <ShopDirectoryCategoryAside
          activeCategory={selectedCategory}
          categories={directoryCategories}
          categoryIconImages={directoryCategoryIconImages}
          categoryIconKeys={directoryCategoryIconKeys}
          isDesktop={homeLayout.isDesktop}
          onSelectCategory={updateCategory}
          width={sidebarWidth}
        />

        <View style={[styles.shopDirectoryMain, { width: gridContentWidth }]}>
          <View style={styles.shopDirectoryFilterPanel}>
            <View style={styles.shopDirectorySearchBox}>
              <SearchIcon
                color={colors.muted}
                size={18}
                strokeWidth={typography.iconStrokeWidth}
              />
              <TextInput
                accessibilityLabel={tc(webShopDirectory.searchLabel)}
                autoCapitalize="none"
                autoCorrect={false}
                inputMode="search"
                onChangeText={updateSearchQuery}
                placeholder={tc(webShopDirectory.searchPlaceholder)}
                placeholderTextColor={colors.placeholder}
                returnKeyType="search"
                style={[
                  styles.shopDirectorySearchInput,
                  webSearchInputFocusReset,
                ]}
                value={searchQuery}
              />
            </View>

            <ScrollView
              contentContainerStyle={styles.shopDirectoryPillRow}
              horizontal
              showsHorizontalScrollIndicator={false}
            >
              {webShopDirectory.shopTypePills.map((pill) => (
                <MotionPressable
                  accessibilityRole="button"
                  key={pill.value}
                  onPress={() => updateShopType(pill.value as WebShopType)}
                  pressScale={motion.scale.subtlePress}
                  style={[
                    styles.shopDirectoryPill,
                    selectedShopType === pill.value
                      ? styles.shopDirectoryPillActive
                      : null,
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.shopDirectoryPillText,
                      selectedShopType === pill.value
                        ? styles.shopDirectoryPillTextActive
                        : null,
                    ]}
                  >
                    {tc(pill.label)}
                  </Text>
                </MotionPressable>
              ))}
            </ScrollView>

            <View style={styles.shopDirectorySortBlock}>
              <Text
                numberOfLines={1}
                style={styles.shopDirectorySortLabel}
              >
                {tc(webShopDirectory.sortLabel)}
              </Text>
              <View style={styles.shopDirectorySortRow}>
                {webShopDirectory.sortPills.map((pill) => (
                  <MotionPressable
                    accessibilityRole="button"
                    key={pill.value}
                    onPress={() => {
                      // Only a real change ticks: the sort already on changes nothing.
                      if (sortBy !== pill.value) playHaptic("segmentChange");
                      setSortBy(pill.value as WebShopDirectorySort);
                    }}
                    pressScale={motion.scale.subtlePress}
                    style={[
                      styles.shopDirectoryPill,
                      sortBy === pill.value
                        ? styles.shopDirectoryPillActive
                        : null,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.directorySortPillText,
                        sortBy === pill.value
                          ? styles.directorySortPillTextActive
                          : null,
                      ]}
                    >
                      {tc(pill.label)}
                    </Text>
                  </MotionPressable>
                ))}
                <Text style={styles.shopDirectoryResultsCount}>
                  {resultsLabel}
                </Text>
              </View>
            </View>
          </View>

          {visibleStores.length > 0 ? (
            <DirectoryVirtualizedGrid
              cardWidth={gridMetrics.cardWidth}
              columns={gridMetrics.columns}
              estimatedRowHeight={shopDirectoryRowHeight}
              gap={gridMetrics.gap}
              gridStyle={styles.shopDirectoryGrid}
              items={visibleStores}
              renderItemContent={renderShopDirectoryCard}
            />
          ) : (
            <View style={styles.shopDirectoryEmptyState}>
              <Text style={styles.shopDirectoryEmptyTitle}>
                {tc(webShopDirectory.emptyTitle)}
              </Text>
              <Text style={styles.shopDirectoryEmptyBody}>
                {tc(webShopDirectory.emptyBody)}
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

  if (shopsGuide) {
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
        // No count until the server has answered (not "0 shops" beside "Loading…").
        count={
          shopsPage.status === "loading" || shopsPage.status === "error"
            ? ""
            : `${shopsPage.total.toLocaleString("en-US")} ${tc(webShopDirectory.resultsUnit)}`
        }
        onBack={() => goBackOr(router, "/")}
        onCategory={updateCategory}
        onPage={setCurrentPage}
        onQuery={updateSearchQuery}
        onRefresh={onRefresh}
        onRetry={shopsPage.retry}
        onSort={(value) => {
          setSortBy(value as WebShopDirectorySort);
          setCurrentPage(1);
        }}
        page={currentPage}
        query={searchQuery}
        refreshing={refreshing}
        sheetState={sortSheet}
        sort={sortBy}
        status={shopsPage.status === "idle" ? "ready" : shopsPage.status}
        stores={shopsPage.stores}
        totalPages={Math.max(1, shopsPage.totalPages)}
        // No shop type any more, so the nothing-found line is the brand page's.
        words={{ ...webShopDirectory, emptyBody: webBrandDirectory.emptyBody }}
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
              {shopContent}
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
      <View
        style={[styles.phoneFrame, { maxWidth: homeLayout.contentMaxWidth }]}
      >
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
            <RefreshControl
              onRefresh={onRefresh}
              refreshing={refreshing}
              tintColor={colors.primaryDark}
            />
          }
          showsVerticalScrollIndicator={false}
        >
          {shopContent}
          <CustomerDesktopFooterSlot
            horizontalPadding={homeLayout.contentHorizontalPadding}
            style={styles.desktopFooter}
          />
        </ScrollView>
        {homeLayout.isDesktop || bottomNavHosted ? null : (
          <CustomerMobileBottomNav bottomInset={insets.bottom} />
        )}
      </View>
    </View>
  );
}
